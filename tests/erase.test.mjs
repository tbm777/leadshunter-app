// Deleting leads: never-contacted leads are erased for good, reached businesses keep a small record, browsers drop both on
// sync, and a business found again comes in with fresh data. Runs the app's real SQL on the local D1 stand-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { d1 } from './helpers/d1.mjs';
import { deleteLeads, getChanges, ingestCell, LEAD_COLS } from '../src/worker.js';

const T = 1_700_000_000_000;
function lead(db, id, o = {}) {
  db.prepare(`INSERT INTO leads (id, seq, place_id, name, address, phone, phone_e164, website, domain, rating, reviews, hours, maps_url, closed, status, notes, created_at, updated_at, deleted)
    VALUES (?, ?, ?, ?, '1 Old St, Austin, TX', '(512) 555-0100', '+15125550100', 'https://old.example', 'old.example', 4.9, 300, 'old hours', ?, 0, ?, ?, ?, ?, ?)`)
    .run(id, id, 'pid' + id, o.name || 'Biz ' + id, 'https://maps.example/' + id, o.status ?? 0, o.notes ?? null, T, T, o.deleted ?? 0);
  db.prepare("UPDATE meta SET v = ? WHERE k = 'seq'").run(String(Math.max(id, +db.prepare("SELECT v FROM meta WHERE k = 'seq'").get().v)));
}
const changes = async (env, since) => (await (await getChanges(env, new URL('https://x/api/changes?since=' + since))).json());
const byCol = (cols, row) => Object.fromEntries(cols.map((c, i) => [c, row[i]]));

test('a never-contacted lead is erased with its campaign rows; a reached one keeps only name, mark and Maps link', async () => {
  const { db, env } = d1();
  lead(db, 1); lead(db, 2, { status: 2, notes: 'called' }); lead(db, 3, { status: 3 }); lead(db, 4);
  db.prepare("INSERT OR IGNORE INTO campaigns (id, name, status, created_at, updated_at) VALUES (1, 'C', 'active', ?, ?)").run(T, T);
  db.prepare("INSERT INTO outreach (campaign_id, lead_id, status, created_at, updated_at) VALUES (1, 1, 'queued', ?, ?)").run(T, T);
  db.prepare("INSERT INTO outreach (campaign_id, lead_id, status, sent_at, created_at, updated_at) VALUES (1, 4, 'sent', ?, ?, ?)").run(T, T, T);
  const r = await (await deleteLeads(env, { ids: [1, 2, 3, 4] })).json();
  assert.deepEqual([r.deleted, r.erased, r.kept], [4, 1, 3]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM leads WHERE id = 1').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM outreach WHERE lead_id = 1').get().n, 0);
  const kept = db.prepare('SELECT * FROM leads WHERE id = 2').get();
  assert.equal(kept.deleted, 1); assert.equal(kept.status, 2); assert.equal(kept.name, 'Biz 2'); assert.equal(kept.place_id, 'pid2');
  assert.equal(kept.maps_url, 'https://maps.example/2'); assert.equal(kept.domain, 'old.example');
  for (const c of ['rating', 'hours', 'website', 'address', 'phone', 'notes']) assert.equal(kept[c], null, c);
  assert.equal(kept.reviews, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM outreach WHERE lead_id = 4 AND sent_at IS NOT NULL').get().n, 1, 'sent history stays');
});

test('other browsers drop erased and kept leads on their next sync', async () => {
  const { db, env } = d1();
  lead(db, 1); lead(db, 2, { status: 2 }); lead(db, 3);
  const before = +db.prepare("SELECT v FROM meta WHERE k = 'seq'").get().v;
  await deleteLeads(env, { ids: [1, 2] });
  const r = await changes(env, before);
  const rows = r.rows.map(x => byCol(r.cols, x));
  assert.deepEqual(rows.map(x => [x.id, x.deleted]).sort(), [[1, 1], [2, 1]]);
  assert.equal(rows.find(x => x.id === 1).name, null);
  assert.ok(r.seq > before);
  assert.deepEqual(r.cols, LEAD_COLS);
});

test('a browser that synced before a fresh start starts over', async () => {
  const { db, env } = d1();
  lead(db, 1); lead(db, 2); lead(db, 3);
  await deleteLeads(env, { ids: [1] });
  db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('purge_floor', (SELECT MAX(seq) FROM lead_purges))").run();
  assert.equal((await changes(env, 2)).reset, true);
  const full = await changes(env, 0);
  assert.deepEqual(full.rows.map(x => byCol(full.cols, x)).filter(x => !x.deleted).map(x => x.id), [2, 3]);
  assert.equal((await changes(env, full.seq)).reset, undefined);
});

test('a business found again comes in with fresh data, keeping only your mark', async () => {
  const { db, env } = d1();
  lead(db, 5, { status: 2 });
  await deleteLeads(env, { ids: [5] });
  db.prepare("INSERT INTO searches (id, name, params, cells, created_at, status) VALUES (9, 's', '{}', '[[0,0,1,1,0]]', ?, 'running')").run(T);
  const s = db.prepare('SELECT * FROM searches WHERE id = 9').get();
  await ingestCell(env, s, { nCells: 1 }, { cell: 0, places: [{ place_id: 'pid5', name: 'Biz Five New', address: '9 New Rd, Austin, TX 78701', phone: '512-555-0199', website: 'https://new.example', rating: 3.8, reviews: 120, hours: 'new hours', closed: true, maps_url: 'https://www.google.com/maps/place/new' }] });
  const l = db.prepare('SELECT * FROM leads WHERE place_id = ?').get('pid5');
  assert.equal(l.deleted, 0); assert.equal(l.status, 2);
  assert.equal(l.name, 'Biz Five New'); assert.equal(l.reviews, 120); assert.equal(l.rating, 3.8); assert.equal(l.closed, 1);
  assert.equal(l.hours, 'new hours'); assert.equal(l.website, 'https://new.example/'); assert.equal(l.maps_url, 'https://www.google.com/maps/place/new');
});

test('an erased business found again is added as a brand new lead', async () => {
  const { db, env } = d1();
  lead(db, 6);
  await deleteLeads(env, { ids: [6] });
  db.prepare("INSERT INTO searches (id, name, params, cells, created_at, status) VALUES (9, 's', '{}', '[[0,0,1,1,0]]', ?, 'running')").run(T);
  const s = db.prepare('SELECT * FROM searches WHERE id = 9').get();
  const r = await (await ingestCell(env, s, { nCells: 1 }, { cell: 0, places: [{ place_id: 'pid6', name: 'Biz Six', address: '1 Old St, Austin, TX', phone: '(512) 555-0100', website: 'https://old.example', reviews: 12 }] })).json();
  assert.equal(r.new, 1);
  const l = db.prepare('SELECT * FROM leads WHERE place_id = ?').get('pid6');
  assert.equal(l.status, 0); assert.equal(l.reviews, 12); assert.equal(l.notes, null);
});

test('a lead this search already checked and hid is not counted or checked again when a later map search finds it', async () => {
  const { db, env } = d1();
  db.prepare(`INSERT INTO searches (id, name, params, cells, created_at, status) VALUES (9, 's', '{"form":"form","depth":2}', '[[0,0,1,1,0],[0,0,1,1,0]]', ?, 'running')`).run(T);
  let s = db.prepare('SELECT * FROM searches WHERE id = 9').get();
  const place = { place_id: 'pid7', name: 'Biz Seven', address: '1 Old St, Austin, TX', website: 'https://seven.example', reviews: 5 };
  const first = await (await ingestCell(env, s, { nCells: 2, form: 'form', depth: 2 }, { cell: 0, places: [place] })).json();
  assert.equal(first.new, 1);
  // The website check found no form, so the search hid it.
  db.prepare('UPDATE leads SET deleted = 1, checked_at = ?, form_status = 2 WHERE place_id = ?').run(T, 'pid7');
  s = db.prepare('SELECT * FROM searches WHERE id = 9').get();
  const again = await (await ingestCell(env, s, { nCells: 2, form: 'form', depth: 2 }, { cell: 1, places: [place] })).json();
  assert.equal(again.new, 0); assert.equal(again.new_leads.length, 0);
  const row = db.prepare('SELECT new_count, to_check, dup FROM searches WHERE id = 9').get();
  assert.deepEqual([row.new_count, row.to_check, row.dup], [1, 1, 1]);
  const l = db.prepare('SELECT deleted, checked_at, form_status FROM leads WHERE place_id = ?').get('pid7');
  assert.deepEqual([l.deleted, l.checked_at, l.form_status], [1, T, 2]);
});
