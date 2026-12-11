// Businesses: sender profiles and Playbook notes belong to one, a campaign sends for one, on the real migrations and SQL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { d1 } from './helpers/d1.mjs';
import { noteMoves } from '../public/shared/order.js';
import { render as plainRender } from '../public/shared/templates/plain.js';
import { saveBusiness, deleteBusiness, listBusinesses, saveSender, saveCampaign, saveVariants, saveNote, listNotes, orderNotes, runnerItems, outreachOverview } from '../src/outreach.js';

const out = async r => (await r).json();
const changes = db => db.prepare('SELECT total_changes() n').get().n;
function setup() {
  const { db, env } = d1();
  const t = Date.now();
  db.exec('DELETE FROM senders; DELETE FROM campaigns; DELETE FROM notes; DELETE FROM campaign_variants;');
  for (const id of [11, 12]) db.prepare("INSERT INTO senders (id, label, first_name, last_name, email, phone, created_at) VALUES (?, ?, 'Dana', 'Lee', ?, '5551234567', ?)").run(id, `Bat ${id}`, `p${id}@example.com`, t);
  return { db, env };
}
const sender = (b = {}) => ({ first_name: 'Sam', last_name: 'Roe', email: 'sam@roofco.com', phone: '5559876543', ...b });

test('the migration puts existing profiles and notes under The Bat Marketing without rewriting them', () => {
  const db = new DatabaseSync(':memory:');
  const files = readdirSync(new URL('../migrations', import.meta.url)).filter(f => f.endsWith('.sql')).sort();
  const at = files.indexOf('0036_businesses.sql');
  for (const f of files.slice(0, at)) db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  db.exec("DELETE FROM senders; INSERT INTO senders (label, first_name, last_name, email, created_at) VALUES ('A', 'A', 'B', 'a@x.com', 1), ('C', 'C', 'D', 'c@x.com', 1); INSERT INTO notes (title, created_at, updated_at) VALUES ('n1', 1, 1), ('n2', 1, 1), ('n3', 1, 1);");
  const before = changes(db);
  db.exec(readFileSync(new URL(`../migrations/${files[at]}`, import.meta.url), 'utf8'));
  assert.equal(changes(db) - before, 1, 'only the new business row is written');
  assert.deepEqual(db.prepare('SELECT DISTINCT business_id b FROM senders UNION SELECT DISTINCT business_id FROM notes').all().map(r => r.b), [1]);
  assert.deepEqual({ ...db.prepare('SELECT id, name, file_template FROM businesses').get() }, { id: 1, name: 'The Bat Marketing', file_template: 'bat-marketing' });
});

test('add, rename and delete businesses; names are unique and a business with profiles or notes stays', async () => {
  const { env } = setup();
  const z = (await out(saveBusiness(env, { name: 'Roof Co' }))).business;
  assert.deepEqual(z, { id: z.id, name: 'Roof Co', branded: false });
  await assert.rejects(saveBusiness(env, { name: 'roof co' }), /already exists/);
  await assert.rejects(saveBusiness(env, { name: '  ' }), /name/);
  assert.equal((await out(saveBusiness(env, { name: 'Roof Co Inc' }, z.id))).business.name, 'Roof Co Inc');
  await saveNote(env, { title: 'Angle', business_id: z.id });
  await assert.rejects(deleteBusiness(env, z.id), /1 note/);
  await assert.rejects(deleteBusiness(env, 1), /2 sender profiles/);
  const { notes } = await out(listNotes(env)); await (await import('../src/outreach.js')).deleteNote(env, notes[0].id);
  await deleteBusiness(env, z.id);
  assert.deepEqual((await out(listBusinesses(env))).businesses.map(x => x.name), ['The Bat Marketing']);
  // The last business can't go, even when empty.
  const { db: db2, env: env2 } = setup(); db2.exec('DELETE FROM senders');
  await assert.rejects(deleteBusiness(env2, 1), /at least one/);
});

test('profiles go into the business asked for, or the first one; a profile in a campaign stays put', async () => {
  const { env } = setup();
  const z = (await out(saveBusiness(env, { name: 'Roof Co' }))).business;
  assert.equal((await out(saveSender(env, sender()))).sender.business_id, 1);
  const s = (await out(saveSender(env, sender({ email: 'b@roofco.com', business_id: z.id })))).sender;
  assert.equal(s.business_id, z.id);
  await assert.rejects(saveSender(env, sender({ business_id: 999 })), /no longer exists/);
  // An edit without business_id keeps it.
  assert.equal((await out(saveSender(env, sender({ email: 'b@roofco.com', label: 'Renamed' }), s.id))).sender.business_id, z.id);
  // Moving an unused profile works; one that a campaign sends as doesn't.
  assert.equal((await out(saveSender(env, sender({ business_id: 1 }), s.id))).sender.business_id, 1);
  await saveCampaign(env, { name: 'Roofers', senders: [11] });
  await assert.rejects(saveSender(env, sender({ business_id: z.id }), 11), /in 1 campaign/);
  const ov = await out(outreachOverview(env));
  assert.deepEqual(ov.businesses.map(x => x.name), ['The Bat Marketing', 'Roof Co']);
  assert.ok(ov.senders.every(x => typeof x.business_id === 'number'));
});

test('a campaign sends for one business: mixing profiles or variant senders is refused', async () => {
  const { env } = setup();
  const z = (await out(saveBusiness(env, { name: 'Roof Co' }))).business;
  const r = (await out(saveSender(env, sender({ business_id: z.id })))).sender;
  await assert.rejects(saveCampaign(env, { name: 'Mixed', senders: [11, r.id] }), /different businesses/);
  const c = (await out(saveCampaign(env, { name: 'Bat', senders: [11, 12], subject: 'Hi', message: 'A message that is long enough.' }))).campaign;
  await assert.rejects(saveVariants(env, c.id, { variants: [{ subject: '', message: 'Another long enough message.', sender_id: r.id }] }), /different businesses/);
  await saveVariants(env, c.id, { variants: [{ subject: '', message: 'Another long enough message.', sender_id: 12 }] });
  // Switching the campaign to the other business while a variant still sends as a Bat profile is refused too.
  await assert.rejects(saveCampaign(env, { senders: [r.id] }, c.id), /different businesses/);
  // A campaign of the other business alone is fine.
  assert.deepEqual((await out(saveCampaign(env, { name: 'Roof', senders: [r.id] }))).campaign.senders, [r.id]);
});

test('notes belong to a business and can move; listing comes with the businesses', async () => {
  const { env } = setup();
  const z = (await out(saveBusiness(env, { name: 'Roof Co' }))).business;
  const a = (await out(saveNote(env, { title: 'Bat note' }))).note, b = (await out(saveNote(env, { title: 'Roof note', business_id: z.id }))).note;
  assert.deepEqual([a.business_id, b.business_id], [1, z.id]);
  assert.equal((await out(saveNote(env, { body: 'edited' }, b.id))).note.business_id, z.id, 'an edit keeps the business');
  assert.equal((await out(saveNote(env, { business_id: 1 }, b.id))).note.business_id, 1);
  const l = await out(listNotes(env));
  assert.equal(l.notes.length, 2); assert.equal(l.businesses.length, 2);
});

test('reordering notes writes only the notes that moved', async () => {
  const { db, env } = setup();
  const ids = [];
  for (let i = 0; i < 6; i++) ids.push((await out(saveNote(env, { title: `n${i}` }))).note.id);
  db.exec('UPDATE notes SET position = id');
  let before = changes(db);
  await orderNotes(env, { items: [[ids[0], ids[1]], [ids[1], ids[0]]] });
  assert.equal(changes(db) - before, 2);
  // The older full-order form: notes already at their position aren't written.
  const full = db.prepare('SELECT id FROM notes ORDER BY position').all().map(r => r.id);
  const moved = full.filter((id, i) => db.prepare('SELECT position p FROM notes WHERE id = ?').get(id).p !== i).length;
  before = changes(db);
  await orderNotes(env, { ids: full });
  assert.equal(changes(db) - before, moved);
  const pos = Object.fromEntries(db.prepare('SELECT id, position FROM notes').all().map(r => [r.id, r.position]));
  assert.deepEqual(full.map(id => pos[id]), full.map((_, i) => i));
  before = changes(db);
  await orderNotes(env, { ids: full });
  assert.equal(changes(db) - before, 0, 'the same order again writes nothing');
});

test('drag maths: the notes shown reuse their own positions, other businesses are untouched', () => {
  const notes = [
    { id: 1, position: 0, pinned: 0, business_id: 1 }, { id: 2, position: 1, pinned: 0, business_id: 2 },
    { id: 3, position: 2, pinned: 0, business_id: 1 }, { id: 4, position: 3, pinned: 0, business_id: 1 }, { id: 5, position: 4, pinned: 0, business_id: 2 },
  ];
  // Business 1 shows 1, 3, 4; drag 4 to the front.
  assert.deepEqual(noteMoves(notes, [4, 1, 3]), [[4, 0], [1, 2], [3, 3]]);
  assert.deepEqual(noteMoves(notes, [1, 3, 4]), [], 'nothing moved, nothing written');
  // Two shown notes share a position: the board is numbered once, still only writing what changed.
  const dup = [{ id: 1, position: 0, pinned: 0 }, { id: 2, position: 0, pinned: 0 }, { id: 3, position: 2, pinned: 0 }];
  const m = noteMoves(dup, [1, 2, 3]);
  const after = Object.fromEntries(dup.map(n => [n.id, n.position])); for (const [id, p] of m) after[id] = p;
  assert.equal(new Set(Object.values(after)).size, 3);
  assert.ok(after[1] < after[2] && after[2] < after[3]);
});

test('the robot gets The Bat Marketing file for Bat profiles and a plain file for other businesses', async () => {
  const { env } = setup();
  const z = (await out(saveBusiness(env, { name: 'Roof Co' }))).business;
  const r = (await out(saveSender(env, sender({ business_id: z.id })))).sender;
  const bat = (await out(saveCampaign(env, { name: 'Bat', senders: [11] }))).campaign;
  const roof = (await out(saveCampaign(env, { name: 'Roof', senders: [r.id] }))).campaign;
  const tpl = async c => (await out(runnerItems(env, { id: 999 }, { campaign_id: c.id, mode: 'test' }))).campaign.file_template;
  assert.equal(await tpl(bat), 'bat-marketing');
  assert.equal(await tpl(roof), 'plain');
  const html = plainRender({ subject: 'Hello <there>', message: 'Hi team,\n\nA note.\n\nBest,\nSam\nRoof Co', brand: 'Roof Co', website: 'roofco.com' }, { r: 'r', m: 'm', b: 'b' });
  assert.match(html, /Hello &lt;there&gt;/); assert.match(html, /roofco\.com/); assert.match(html, /class="page p1"/);
  assert.doesNotMatch(html, /BAT MARKETING|\$297/i);
});
