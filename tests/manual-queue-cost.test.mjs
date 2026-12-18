// The Manual queue is read often while you send forms by hand, so it must read only the forms it lists (Cloudflare counts
// every row a query reads). Runs the app's real SQL on the local D1 stand-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { d1 } from './helpers/d1.mjs';
import { listItems, extSent } from '../src/outreach.js';

const T = 1_700_000_000_000;
function setup() {
  const { db, env } = d1();
  db.exec("DELETE FROM campaigns; DELETE FROM senders; UPDATE meta SET v = '1000' WHERE k = 'seq';");
  db.prepare("INSERT INTO campaigns (id, name, status, mode, created_at, updated_at) VALUES (1, 'Live', 'active', 'manual', ?, ?)").run(T, T);
  db.prepare("INSERT INTO campaigns (id, name, status, mode, created_at, updated_at) VALUES (2, 'Paused', 'paused', 'auto', ?, ?)").run(T, T);
  db.prepare("INSERT INTO campaigns (id, name, status, mode, created_at, updated_at) VALUES (3, 'Robot', 'active', 'auto', ?, ?)").run(T, T);
  let id = 0;
  const add = (cid, status, at) => {
    id++;
    db.prepare("INSERT INTO leads (id, seq, place_id, name, website, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)").run(id, id, 'p' + id, 'Biz ' + id, `https://b${id}.example`, T, T);
    db.prepare("INSERT INTO outreach (id, campaign_id, lead_id, status, reason, created_at, updated_at) VALUES (?, ?, ?, ?, 'captcha', ?, ?)").run(id, cid, id, status, T, at);
    return id;
  };
  return { db, env, add };
}
const list = async (env, qs) => (await listItems(env, new URL('https://x/api/outreach/items?' + qs))).json();
const QUEUE = 'status=manual&order=recent&limit=500&tokens=1';

test('the queue lists waiting forms of launched campaigns, newest first, each with its extension code', async () => {
  const { env, add } = setup();
  const a = add(1, 'manual', T + 1), b = add(3, 'manual', T + 3), c = add(1, 'manual', T + 2);
  add(2, 'manual', T + 9);   // paused campaign: waits
  add(1, 'sent_manual', T + 8); add(3, 'queued', T + 7);
  const r = await list(env, QUEUE);
  assert.deepEqual(r.items.map(x => x.id), [b, c, a]);
  assert.ok(r.items.every(x => /^\d+\./.test(x.fill_token)));
  assert.equal(r.more, false);
  assert.equal(typeof r.at, 'number');
  assert.equal(r.items[0].campaign, 'Robot');
  assert.equal(r.items[0].name, 'Biz ' + b);
});

test('a page of the queue stops early instead of reading every waiting form', async () => {
  const { env, add } = setup();
  for (let i = 0; i < 30; i++) add(1, 'manual', T + i);
  const r = await list(env, 'status=manual&order=recent&limit=10');
  assert.equal(r.items.length, 10); assert.equal(r.more, true);
  assert.equal(r.items[0].updated_at, T + 29);
});

test('the queue reads through its own index, in order, with no sort over every waiting form', () => {
  const { db } = setup();
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT o.id FROM outreach o INDEXED BY outreach_manual_recent CROSS JOIN campaigns c ON c.id = o.campaign_id CROSS JOIN leads l ON l.id = o.lead_id
    WHERE o.status = 'manual' AND c.status = 'active' AND o.updated_at >= ? ORDER BY o.updated_at DESC, o.id DESC LIMIT 501 OFFSET 0`).all(0).map(r => r.detail).join(' | ');
  assert.match(plan, /outreach_manual_recent/);
  assert.doesNotMatch(plan, /TEMP B-TREE/);
});

test('since: only forms that came into the queue from then on', async () => {
  const { env, add } = setup();
  add(1, 'manual', T + 1); add(1, 'manual', T + 2);
  const n = add(3, 'manual', T + 50);
  const r = await list(env, QUEUE + '&since=' + (T + 10));
  assert.deepEqual(r.items.map(x => x.id), [n]);
});

test('a form the extension marks sent leaves the queue', async () => {
  const { env, add } = setup();
  const a = add(1, 'manual', T + 1), b = add(1, 'manual', T + 2);
  const it = (await list(env, QUEUE)).items.find(x => x.id === a);
  const res = await (await extSent(env, { oid: a, token: it.fill_token, evidence: 'Thanks' })).json();
  assert.equal(res.ok, true);
  assert.deepEqual((await list(env, QUEUE)).items.map(x => x.id), [b]);
  assert.deepEqual((await list(env, 'ids=' + a)).items, [{ id: a, status: 'sent_manual' }]);
});
