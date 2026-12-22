// Fewer rows written (Cloudflare's free plan allows 100,000 a day): a hand send writes its row once, and a lead a search
// finds again is only rewritten when something about it changed. Runs the app's real SQL on the local D1 stand-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { d1 } from './helpers/d1.mjs';
import { itemAction } from '../src/outreach.js';
import { ingestCell } from '../src/worker.js';

const T = 1_700_000_000_000;

test('a hand send stamps its message version and schedules the next step in the same write', async () => {
  const { db, env } = d1();
  db.exec("DELETE FROM campaigns; UPDATE meta SET v = '100' WHERE k = 'seq';");
  db.prepare("INSERT INTO campaigns (id, name, status, mode, subject, message, msg_version, created_at, updated_at) VALUES (1, 'C', 'active', 'manual', 'Hi', 'Hello there, a quick idea.', 3, ?, ?)").run(T, T);
  db.prepare("INSERT INTO campaign_steps (campaign_id, step, channel, delay_days, subject, message) VALUES (1, 2, 'form', 2, 'Again', 'A follow-up message here.')").run();
  for (const id of [1, 2]) {
    db.prepare("INSERT INTO leads (id, seq, place_id, name, status, created_at, updated_at) VALUES (?, ?, ?, 'Biz', ?, ?, ?)").run(id, id, 'p' + id, id === 2 ? 4 : 1, T, T);
    db.prepare("INSERT INTO outreach (id, campaign_id, lead_id, status, reason, created_at, updated_at) VALUES (?, 1, ?, 'manual', 'manual', ?, ?)").run(id, id, T, T);
  }
  const at = Date.now() - 3600e3;
  await itemAction(env, 1, { action: 'sent', at });
  const o = db.prepare('SELECT status, step, undo_step, msg_version, sent_at, next_at, prev_status, reason FROM outreach WHERE id = 1').get();
  assert.equal(o.status, 'sent_manual'); assert.equal(o.step, 2); assert.equal(o.undo_step, 1); assert.equal(o.msg_version, 3);
  assert.equal(o.sent_at, at); assert.ok(o.next_at > at); assert.equal(o.prev_status, null); assert.equal(o.reason, null);
  assert.deepEqual({ ...db.prepare('SELECT step, kind, at FROM outreach_events WHERE outreach_id = 1').get() }, { step: 1, kind: 'sent_manual', at });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM campaign_messages WHERE campaign_id = 1 AND version = 3').get().n, 1);
  assert.equal(db.prepare('SELECT status FROM leads WHERE id = 1').get().status, 2);
  // A lead that already replied gets no next step.
  await itemAction(env, 2, { action: 'call', outcome: 'voicemail' });
  const r = db.prepare('SELECT step, next_at, evidence FROM outreach WHERE id = 2').get();
  assert.deepEqual([r.step, r.next_at, r.evidence], [1, null, 'Call: Left a voicemail']);
});

test('a lead found again is rewritten only when something changed', async () => {
  const { db, env } = d1();
  db.prepare("INSERT INTO searches (id, name, params, cells, created_at, status) VALUES (9, 's', '{}', '[[0,0,1,1,0],[0,0,1,1,0],[0,0,1,1,0]]', ?, 'running')").run(T);
  const place = { place_id: 'pid1', name: 'Biz One', address: '1 Main St, Austin, TX', phone: '(512) 555-0100', website: 'https://one.example', rating: 4.5, reviews: 10, hours: 'Mon-Fri' };
  const s = () => db.prepare('SELECT * FROM searches WHERE id = 9').get();
  await ingestCell(env, s(), { nCells: 3 }, { cell: 0, places: [place] });
  const seq1 = db.prepare('SELECT seq FROM leads WHERE place_id = ?').get('pid1').seq;
  await ingestCell(env, s(), { nCells: 3 }, { cell: 1, places: [place] });
  assert.equal(db.prepare('SELECT seq FROM leads WHERE place_id = ?').get('pid1').seq, seq1, 'nothing changed: not rewritten');
  await ingestCell(env, s(), { nCells: 3 }, { cell: 1, places: [{ ...place, reviews: 12, rating: 4.4 }] });
  assert.equal(db.prepare('SELECT seq FROM leads WHERE place_id = ?').get('pid1').seq, seq1, 'two more reviews: not worth the rows written');
  await ingestCell(env, s(), { nCells: 3 }, { cell: 2, places: [{ ...place, reviews: 40 }] });
  const l = db.prepare('SELECT seq, reviews FROM leads WHERE place_id = ?').get('pid1');
  assert.ok(l.seq > seq1); assert.equal(l.reviews, 40);
});
