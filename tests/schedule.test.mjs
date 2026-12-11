// The scheduler on a fake clock, against the real migrations and SQL: shared profiles, deleted profiles, and batches with
// their own sending hours, days and forms per day.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fairShares } from '../src/pacing.js';

let NOW = Date.UTC(2026, 11, 14, 8, 0);   // Monday 00:00 Los Angeles time
const RealDate = Date;
globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [NOW])); } static now() { return NOW; } };
const { d1 } = await import('./helpers/d1.mjs');
const S = await import('../src/outreach.js');

const q = (db, s, ...a) => db.prepare(s).all(...a).map(r => ({ ...r }));
const ok = async r => { const j = await r.json(); if (r.status >= 400) throw new Error(j.error || JSON.stringify(j)); return j; };
function setup(leads = 600) {
  NOW = Date.UTC(2026, 11, 14, 8, 0);
  const { db, env } = d1();
  db.exec("DELETE FROM senders; DELETE FROM campaigns; DELETE FROM outreach; DELETE FROM leads; DELETE FROM campaign_variants; INSERT OR REPLACE INTO meta (k, v) VALUES ('seq', '1000');");
  for (const id of [11, 12, 13]) db.prepare("INSERT INTO senders (id, label, first_name, last_name, email, phone, created_at) VALUES (?, ?, 'Dana', 'Lee', ?, '5551234567', ?)").run(id, 'P' + id, `p${id}@example.com`, NOW);
  for (let i = 1; i <= leads; i++) db.prepare("INSERT INTO leads (id, seq, place_id, name, website, form_status, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)").run(i, i, 'p' + i, 'Biz ' + i, `https://b${i}.example.com`, NOW, NOW);
  return { db, env };
}
const mk = async (env, name, b) => (await ok(await S.saveCampaign(env, { name, subject: 'Hi', message: 'Hello there, a quick idea for your calls.', window_start: 8, window_end: 17, weekdays: '12345', ...b }))).campaign;
const range = (a, n) => Array.from({ length: n }, (_, i) => a + i);
/** Run the 10-minute scheduler for some hours; every run's forms count as sent at once. */
async function run(db, env, hours) {
  for (let i = 0; i < hours * 6; i++) {
    await S.runSchedules(env);
    db.prepare("UPDATE outreach SET status = 'sent', sent_at = ? WHERE status = 'sending'").run(NOW);
    db.prepare("UPDATE searches SET status = 'done', finished_at = ? WHERE kind = 'outreach' AND status IN ('queued','running')").run(NOW);
    NOW += 600e3;
  }
}
const hm = t => new RealDate(t - 8 * 3600e3).toISOString().slice(11, 16);   // PT, December

test('fairShares: a campaign that wants less gets it, the rest share what is left', () => {
  assert.deepEqual(fairShares(100, [{ id: 1, d: 300 }, { id: 2, d: 150 }]), { 1: 50, 2: 50 });
  assert.deepEqual(fairShares(100, [{ id: 1, d: 30 }, { id: 2, d: 150 }]), { 1: 30, 2: 70 });
  assert.deepEqual(fairShares(101, [{ id: 1, d: 300 }, { id: 2, d: 300 }]), { 1: 51, 2: 50 });
});

test('a profile two campaigns share is split fairly and lasts all day', async () => {
  const { db, env } = setup();
  const a = await mk(env, 'A', { senders: [11], daily_limit: 300 }), b = await mk(env, 'B', { senders: [11, 12], daily_limit: 300 });
  await S.addLeads(env, a.id, { ids: range(1, 300) }); await S.addLeads(env, b.id, { ids: range(301, 300) });
  for (const c of [a, b]) await S.setCampaignStatus(env, c.id, { status: 'active' });
  await run(db, env, 24);
  const by = Object.fromEntries(q(db, "SELECT campaign_id || ':' || sender_id k, COUNT(*) n FROM outreach WHERE status = 'sent' GROUP BY 1").map(r => [r.k, r.n]));
  assert.deepEqual(by, { [`${a.id}:11`]: 50, [`${b.id}:11`]: 50, [`${b.id}:12`]: 100 }, 'profile 11 stays within its 100 a day, half each');
  assert.ok(hm(q(db, "SELECT MAX(sent_at) t FROM outreach WHERE sender_id = 11")[0].t) >= '16:00', 'still sending in the afternoon');
});

test('deleting a profile moves paused campaigns and variants off it, and a campaign left without one asks for one', async () => {
  const { db, env } = setup(20);
  const a = await mk(env, 'A', { senders: [11] }), b = await mk(env, 'B', { senders: [11, 12] });
  await S.saveVariants(env, b.id, { variants: [{ subject: '', message: 'Second version of the message, sent by profile 11.', sender_id: 11 }] });
  await S.addLeads(env, b.id, { ids: range(1, 10) });
  await S.archiveSender(env, 11);
  assert.deepEqual(q(db, 'SELECT id, sender_id, extra_senders FROM campaigns ORDER BY id'), [{ id: a.id, sender_id: null, extra_senders: null }, { id: b.id, sender_id: 12, extra_senders: null }]);
  assert.deepEqual(q(db, 'SELECT sender_id FROM campaign_variants'), [{ sender_id: null }]);
  assert.deepEqual(q(db, "SELECT DISTINCT sender_id FROM outreach WHERE status = 'queued'"), [{ sender_id: 12 }], 'unsent leads move to the profile that is left');
  await assert.rejects(S.setCampaignStatus(env, a.id, { status: 'active' }), /Pick a sender profile/);
});

test('a campaign still pointing at a deleted profile (older data) will not start', async () => {
  const { db, env } = setup(5);
  const a = await mk(env, 'A', { senders: [11, 12] });
  db.exec('UPDATE senders SET archived = 1 WHERE id = 12');   // as before this change: archived without cleaning up
  await assert.rejects(S.setCampaignStatus(env, a.id, { status: 'active' }), /“P12” was deleted/);
  await assert.rejects(S.runCampaign(env, a.id, { mode: 'send', count: 1 }), /“P12” was deleted/);
});

test('the migration moves existing campaigns and variants off deleted profiles', async () => {
  const { db } = setup(0);
  const { readFileSync } = await import('node:fs');
  db.exec(`INSERT INTO campaigns (id, name, sender_id, extra_senders, subject, message, status, created_at, updated_at) VALUES
    (1, 'X', 11, '12,13', 's', 'm', 'paused', 0, 0), (2, 'Y', 11, NULL, 's', 'm', 'paused', 0, 0), (3, 'Z', 12, NULL, 's', 'm', 'paused', 0, 0);
    INSERT INTO campaign_variants (campaign_id, variant, subject, message, sender_id, msg_version) VALUES (3, 'B', '', 'm', 11, 1);
    UPDATE senders SET archived = 1 WHERE id = 11;`);
  const sql = readFileSync(new URL('../migrations/0035_batch_pace.sql', import.meta.url), 'utf8');
  db.exec(sql.split('\n').filter(l => !/ALTER TABLE/.test(l)).join('\n'));   // the columns are already there from the test setup
  assert.deepEqual(q(db, 'SELECT id, sender_id, extra_senders FROM campaigns ORDER BY id'), [{ id: 1, sender_id: 12, extra_senders: '13' }, { id: 2, sender_id: null, extra_senders: null }, { id: 3, sender_id: 12, extra_senders: null }]);
  assert.deepEqual(q(db, 'SELECT sender_id FROM campaign_variants'), [{ sender_id: null }]);
});

test('batches with their own hours, days and forms per day', async () => {
  const { db, env } = setup(500);
  const c = await mk(env, 'C', { senders: [11, 12], daily_limit: 200 });
  await ok(await S.addLeads(env, c.id, { ids: range(1, 300), batch: { name: 'Main' } }));
  await ok(await S.addLeads(env, c.id, { ids: range(301, 100), batch: { name: 'Evening', window_start: 18, window_end: 21, daily_limit: 30 } }));
  await ok(await S.addLeads(env, c.id, { ids: range(401, 100), batch: { name: 'Weekend', weekdays: '06', window_start: 10, window_end: 14 } }));
  const bl = (await ok(await S.listBatches(env, c.id))).batches;
  assert.deepEqual(bl.find(b => b.name === 'Evening') && ['window_start', 'window_end', 'weekdays', 'daily_limit'].map(k => bl.find(b => b.name === 'Evening')[k]), [18, 21, null, 30]);
  await S.setCampaignStatus(env, c.id, { status: 'active' });
  await run(db, env, 24);   // Monday
  const mon = Object.fromEntries(q(db, "SELECT b.name, COUNT(*) n, MIN(o.sent_at) a, MAX(o.sent_at) z FROM outreach o JOIN campaign_batches b ON b.id = o.batch_id WHERE o.status = 'sent' GROUP BY 1").map(r => [r.name, r]));
  assert.equal(mon.Evening.n, 30, 'the evening batch sends its 30');
  assert.ok(hm(mon.Evening.a) >= '18:00' && hm(mon.Evening.z) < '21:00', 'only in its own hours');
  assert.equal(mon.Main.n, 170, 'the rest of the campaign’s 200 a day goes to the others');
  assert.ok(hm(mon.Main.z) < '17:00');
  assert.equal(mon.Weekend, undefined, 'the weekend batch waits for Saturday');
  await run(db, env, 24 * 5);   // to Saturday night
  const sat = q(db, "SELECT COUNT(*) n, MIN(o.sent_at) a FROM outreach o JOIN campaign_batches b ON b.id = o.batch_id WHERE o.status = 'sent' AND b.name = 'Weekend'")[0];
  assert.equal(sat.n, 100);
  assert.equal(new RealDate(sat.a - 8 * 3600e3).getUTCDay(), 6);
});

test('a batch can change or drop its own hours; bad hours are refused', async () => {
  const { env } = setup(10);
  const c = await mk(env, 'C', { senders: [11] });
  await S.addLeads(env, c.id, { ids: range(1, 10) });
  const bt = (await ok(await S.listBatches(env, c.id))).batches[0];
  let r = (await ok(await S.saveBatch(env, c.id, bt.id, { window_start: 9, window_end: 12, weekdays: '135', daily_limit: 25 }))).batch;
  assert.deepEqual([r.window_start, r.window_end, r.weekdays, r.daily_limit], [9, 12, '135', 25]);
  r = (await ok(await S.saveBatch(env, c.id, bt.id, { name: 'Renamed' }))).batch;
  assert.deepEqual([r.name, r.window_start, r.daily_limit], ['Renamed', 9, 25], 'a rename keeps the pace');
  r = (await ok(await S.saveBatch(env, c.id, bt.id, { window_start: null, window_end: null, weekdays: null, daily_limit: null }))).batch;
  assert.deepEqual([r.window_start, r.weekdays, r.daily_limit], [null, null, null]);
  await assert.rejects(S.saveBatch(env, c.id, bt.id, { window_start: 15, window_end: 9 }), /end before they start/);
});
