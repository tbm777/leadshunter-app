// Sending on when LeadsHunter is over its daily Cloudflare allowance: the extension keeps sent marks in the browser and
// sends them when it answers again; LeadsHunter records the time the form really went out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { d1 } from './helpers/d1.mjs';
import { post, add, flush, after, addSent } from '../extension/outbox.js';
import { listItems, extSent, itemAction, bulkItems, sentAt } from '../src/outreach.js';

const T = Date.now(), future = `${T + 864e5}.sig`;
const mark = (oid, o = {}) => ({ api: 'https://app', oid, token: future, evidence: '', at: T - 1000, ...o });
const reply = (status, body = {}) => async () => ({ ok: status < 300, status, json: async () => body });

test('a mark LeadsHunter can’t take now is kept; one it refuses is not', async () => {
  assert.deepEqual(await post(reply(200, { ok: true }), mark(1)), { ok: true });
  for (const s of [500, 503, 429]) assert.equal((await post(reply(s), mark(1))).keep, true, String(s));
  assert.equal((await post(async () => { throw new TypeError('Failed to fetch'); }, mark(1))).keep, true);
  for (const s of [401, 404]) assert.equal((await post(reply(s, { error: 'x' }), mark(1))).keep, false, String(s));
});

test('one kept mark per form, newest kept', () => {
  const b = add(add([mark(1), mark(2)], mark(1, { at: 5 })), mark(3));
  assert.deepEqual(b.map(m => [m.oid, m.at]), [[2, T - 1000], [1, 5], [3, T - 1000]]);
});

test('flush sends in order, stops at the first it still can’t send, and moves that one last', async () => {
  const sent = [];
  const f = async (_u, o) => { const oid = JSON.parse(o.body).oid; sent.push(oid); return oid === 2 ? { ok: false, status: 503, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({}) }; };
  const box = [mark(1), mark(2), mark(3)];
  const r = await flush(f, box);
  assert.deepEqual(sent, [1, 2]);
  const added = mark(4);
  assert.deepEqual(after([...box, added], r).map(m => m.oid), [3, 4, 2]);   // a mark added during the flush stays
});

test('a mark whose code ran out is dropped without asking', async () => {
  let called = 0;
  const r = await flush(async () => { called++; return { ok: true, status: 200, json: async () => ({}) }; }, [mark(1, { token: `${T - 1}.sig` })], T);
  assert.equal(called, 0); assert.deepEqual(after([mark(1)], r), []);
});

test('the time a form went out is kept, within the 14 days a code lasts', () => {
  assert.equal(sentAt({ at: T - 3600e3 }), T - 3600e3);
  for (const at of [T + 60e3, T - 15 * 864e5, 'x', undefined]) assert.ok(Math.abs(sentAt({ at }) - Date.now()) < 1000, String(at));
});

test('a mark sent hours later counts at the time it was sent, and a second one changes nothing', async () => {
  const { db, env } = d1();
  db.exec("DELETE FROM campaigns; UPDATE meta SET v = '100' WHERE k = 'seq';");
  db.prepare("INSERT INTO campaigns (id, name, status, mode, created_at, updated_at) VALUES (1, 'Live', 'active', 'manual', ?, ?)").run(T, T);
  for (const id of [1, 2]) {
    db.prepare("INSERT INTO leads (id, seq, place_id, name, status, created_at, updated_at) VALUES (?, ?, ?, 'Biz', 1, ?, ?)").run(id, id, 'p' + id, T, T);
    db.prepare("INSERT INTO outreach (id, campaign_id, lead_id, status, reason, created_at, updated_at) VALUES (?, 1, ?, 'manual', 'manual', ?, ?)").run(id, id, T, T);
  }
  const it = (await (await listItems(env, new URL('https://x/api/outreach/items?status=manual&order=recent&limit=500&tokens=1'))).json()).items.find(x => x.id === 1);
  const at = T - 5 * 3600e3;
  await extSent(env, { oid: 1, token: it.fill_token, evidence: 'Thanks', at });
  await extSent(env, { oid: 1, token: it.fill_token, evidence: 'Again', at: T });
  const o = db.prepare('SELECT status, sent_at, evidence FROM outreach WHERE id = 1').get();
  assert.deepEqual({ ...o }, { status: 'sent_manual', sent_at: at, evidence: 'Thanks' });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM outreach_events WHERE outreach_id = 1").get().n, 1);
  assert.equal(db.prepare("SELECT at FROM outreach_events WHERE outreach_id = 1").get().at, at);
  await itemAction(env, 2, { action: 'sent', at });
  assert.equal(db.prepare('SELECT sent_at FROM outreach WHERE id = 2').get().sent_at, at);
});

test('the extension notes what went through, so the queue page can drop it without asking LeadsHunter', async () => {
  const f = async (_u, o) => { const oid = JSON.parse(o.body).oid; return oid === 2 ? { ok: false, status: 404, json: async () => ({}) } : oid === 3 ? { ok: false, status: 503, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({}) }; };
  const r = await flush(f, [mark(1), mark(2), mark(3), mark(4)]);
  assert.deepEqual([r.sent.map(m => m.oid), r.done.map(m => m.oid), r.stuck.oid], [[1], [1, 2], 3]);   // a refused mark isn't a sent one
  const l = addSent(addSent([{ api: 'https://app', oid: 9, at: T - 15 * 864e5 }], [mark(1)], T - 5), [mark(1), mark(4)], T);
  assert.deepEqual(l, [{ api: 'https://app', oid: 1, at: T }, { api: 'https://app', oid: 4, at: T }]);   // no codes kept, old ones dropped
});

test('a bulk action while the database can’t answer is an error, never “0 done”, so the browser keeps it', async () => {
  const { env } = d1();
  await assert.rejects(bulkItems({ ...env, DB: { prepare() { throw new Error('D1_ERROR: exceeded maximum daily limit'); } } }, { ids: [1], action: 'skip' }), /D1_ERROR/);
  assert.deepEqual(await (await bulkItems(env, { ids: [999999], action: 'skip' })).json(), { ok: true, done: 0, failed: 1 });
});
