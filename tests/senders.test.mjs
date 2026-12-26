// A campaign that sends as several sender profiles, on the real migrations and SQL (Node's built-in SQLite).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { d1 } from './helpers/d1.mjs';
import { addLeads, runCampaign, saveCampaign, saveVariants, duplicateCampaign, archiveSender, getCampaign } from '../src/outreach.js';

const rows = (db, q, ...a) => db.prepare(q).all(...a).map(r => ({ ...r }));
function setup(leads = 12) {
  const { db, env } = d1();
  const t = Date.now();
  db.exec("DELETE FROM senders; DELETE FROM campaigns; DELETE FROM outreach; DELETE FROM leads; DELETE FROM campaign_steps; DELETE FROM campaign_variants; INSERT OR REPLACE INTO meta (k, v) VALUES ('seq', '1000');");
  for (const id of [11, 12, 13]) db.prepare("INSERT INTO senders (id, label, first_name, last_name, email, phone, created_at) VALUES (?, ?, 'Dana', 'Lee', ?, '5551234567', ?)").run(id, `P${id}`, `p${id}@example.com`, t);
  for (let i = 1; i <= leads; i++) db.prepare("INSERT INTO leads (id, seq, place_id, name, website, form_status, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)").run(i, i, `p${i}`, `Biz ${i}`, `https://biz${i}.example.com`, t, t);
  return { db, env };
}
const create = async (env, b) => (await (await saveCampaign(env, { name: 'Roofers', subject: 'Hello', message: 'Hi there, a quick idea for your website and calls.', ...b })).json()).campaign;

test('a new campaign can send as several profiles, and says so', async () => {
  const { env } = setup();
  const c = await create(env, { senders: [12, 11], daily_limit: 60, window_start: 9, window_end: 16, weekdays: '135' });
  assert.deepEqual([c.sender_id, c.senders, c.daily_limit, c.window_start, c.window_end, c.weekdays], [12, [12, 11], 60, 9, 16, '135']);
});

test('a run shares leads evenly between the profiles', async () => {
  const { db, env } = setup();
  const c = await create(env, { senders: [11, 12, 13] });
  await addLeads(env, c.id, { ids: [1, 2, 3, 4, 5, 6, 7, 8, 9] });
  await runCampaign(env, c.id, { mode: 'send', count: 9 });
  assert.deepEqual(rows(db, "SELECT sender_id, COUNT(*) n FROM outreach WHERE status = 'sending' GROUP BY sender_id ORDER BY sender_id"), [{ sender_id: 11, n: 3 }, { sender_id: 12, n: 3 }, { sender_id: 13, n: 3 }]);
});

test('adding a profile rewrites no leads; removing one moves only its leads', async () => {
  const { db, env } = setup();
  const c = await create(env, { senders: [11] });
  await addLeads(env, c.id, { ids: [1, 2, 3, 4, 5, 6] });
  let before = db.prepare('SELECT total_changes() n').get().n;
  await saveCampaign(env, { senders: [11, 12] }, c.id);
  assert.equal(db.prepare('SELECT total_changes() n').get().n - before, 1, 'only the campaign row');
  // Manual-queue rows keep one profile each; give two of them the second profile, then take it away again.
  db.exec(`UPDATE outreach SET sender_id = 12 WHERE lead_id IN (1, 2)`);
  before = db.prepare('SELECT total_changes() n').get().n;
  await saveCampaign(env, { senders: [11] }, c.id);
  assert.equal(db.prepare('SELECT total_changes() n').get().n - before, 1 + 2, 'the campaign row and the two leads that went out as the removed profile');
  assert.deepEqual(rows(db, 'SELECT DISTINCT sender_id FROM outreach'), [{ sender_id: 11 }]);
});

test('a variant with its own profile keeps it; the others share the campaign profiles', async () => {
  const { db, env } = setup();
  const c = await create(env, { senders: [11, 12] });
  await saveVariants(env, c.id, { variants: [{ subject: '', message: 'A second version of the message, sent by profile 13.', sender_id: 13 }] });
  await addLeads(env, c.id, { ids: [1, 2, 3, 4, 5, 6, 7, 8] });
  await runCampaign(env, c.id, { mode: 'send', count: 8 });
  const got = rows(db, "SELECT COALESCE(variant, 'A') v, sender_id, COUNT(*) n FROM outreach WHERE status = 'sending' GROUP BY 1, 2 ORDER BY 1, 2");
  assert.deepEqual(got.filter(r => r.v === 'B'), [{ v: 'B', sender_id: 13, n: 3 }], 'the one profile of B sends 3 in these 14 minutes, 5 minutes apart');
  assert.deepEqual(got.filter(r => r.v === 'A').map(r => r.sender_id), [11, 12]);
});

test('duplicate keeps the profiles; archiving one takes it off draft campaigns', async () => {
  const { env } = setup();
  const c = await create(env, { senders: [11, 12, 13] });
  const d = (await (await duplicateCampaign(env, c.id, {})).json()).campaign;
  assert.deepEqual(d.senders, [11, 12, 13]);
  await archiveSender(env, 12);
  assert.deepEqual((await (await getCampaign(env, c.id)).json()).campaign.senders, [11, 13]);
  await assert.rejects(saveCampaign(env, { senders: [11, 12] }, c.id), /no longer exists/);
});

test('leads added to a manual campaign are shared between its profiles', async () => {
  const { db, env } = setup();
  const c = await create(env, { senders: [11, 12], mode: 'manual' });
  await addLeads(env, c.id, { ids: [1, 2, 3, 4, 5, 6] });
  assert.deepEqual(rows(db, 'SELECT sender_id, COUNT(*) n FROM outreach GROUP BY sender_id ORDER BY sender_id'), [{ sender_id: 11, n: 3 }, { sender_id: 12, n: 3 }]);
});
