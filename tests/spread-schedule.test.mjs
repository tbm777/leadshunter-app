// The scheduler on the app's real SQL (Node's SQLite): irregular spread runs, the lock, late starts, pauses and fast mode.
import test from 'node:test';
import assert from 'node:assert/strict';
import { d1 } from './helpers/d1.mjs';
import { addLeads, tickCampaign, setCampaignStatus, getCampaign, cleanPendingNames, runnerItems, checkRun, healthAlerts, listItems, saveCampaign, campaignToday, nextFastRun, runCampaign, duplicateCampaign } from '../src/outreach.js';
import { ptMidnight } from '../src/worker.js';

const DAY = ptMidnight();
const at = h => DAY + Math.round(h * 36e5);
function setup({ leads = 600, pace = 'spread', limit = 2400, senders = 4, start = 7, end = 22 } = {}) {
  const { db, env } = d1();
  const t = Date.now();
  db.exec("DELETE FROM senders; DELETE FROM campaigns; DELETE FROM outreach; DELETE FROM leads; DELETE FROM campaign_steps; DELETE FROM campaign_variants; INSERT OR REPLACE INTO meta (k, v) VALUES ('seq', '1000');");
  for (let i = 1; i <= senders; i++) db.prepare("INSERT INTO senders (id, label, first_name, last_name, email, phone, daily_max, created_at) VALUES (?, ?, 'Dana', 'Lee', ?, '5551234567', 1000, ?)").run(i, `P${i}`, `p${i}@example.com`, t);
  db.prepare(`INSERT INTO campaigns (id, name, sender_id, extra_senders, subject, message, mode, pace, daily_limit, window_start, window_end, weekdays, status, created_at, updated_at)
    VALUES (1, 'Law firms', 1, ?, 'Hello', 'Hi there, a quick idea for your website and calls.', 'auto', ?, ?, ?, ?, '0123456', 'draft', ?, ?)`).run(Array.from({ length: senders - 1 }, (_, i) => i + 2).join(',') || null, pace, limit, start, end, t, t);
  db.exec('BEGIN');
  for (let i = 1; i <= leads; i++) db.prepare("INSERT INTO leads (id, seq, place_id, name, website, form_status, status, region, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0, 'CA', ?, ?)").run(i, i, `p${i}`, `Firm ${i}`, `https://firm${i}.example.com`, t, t);
  db.exec('COMMIT');
  return { db, env };
}
const ids = n => Array.from({ length: n }, (_, i) => i + 1);
const one = (db, sql, ...a) => db.prepare(sql).get(...a);
const camp = db => one(db, 'SELECT * FROM campaigns WHERE id = 1');
/** What the robot does: every form it was given is sent at that time, and the run ends. */
function finishRuns(db, t) {
  db.prepare("UPDATE outreach SET status = 'sent', sent_at = ?, job_id = NULL WHERE status = 'sending'").run(t);
  db.prepare("UPDATE searches SET status = 'done', finished_at = ? WHERE kind = 'outreach' AND status IN ('queued','running')").run(t);
}
function runs(db) { return db.prepare("SELECT id, to_check AS n, params FROM searches WHERE kind = 'outreach' ORDER BY id").all(); }
async function activate(db, env) {
  db.prepare("UPDATE campaigns SET status = 'active' WHERE id = 1").run();
}

test('a whole day on the real scheduler: 600 leads, every 10-minute check, irregular runs that finish by 10 PM', async () => {
  const { db, env } = setup({ leads: 600 });
  await addLeads(env, 1, { ids: ids(600) });
  await activate(db, env);
  const starts = [];
  for (let m = 6 * 60; m < 23 * 60; m += 10) {
    const t = at(m / 60);
    const before = runs(db).length;
    await tickCampaign(env, camp(db), t);
    if (runs(db).length > before) starts.push({ h: m / 60, n: runs(db).at(-1).n });
    finishRuns(db, t + 9 * 6e4);
  }
  const sent = one(db, "SELECT COUNT(*) n FROM outreach WHERE status = 'sent'").n;
  assert.equal(sent, 600, 'every ready lead went out today');
  assert.ok(starts.every(s => s.h >= 7 && s.h < 22), 'only inside the window');
  const gaps = starts.slice(1).map((s, i) => Math.round((s.h - starts[i].h) * 60));
  assert.ok(gaps.every(g => g >= 20), `gaps ${gaps}`);
  assert.ok(new Set(gaps).size >= 2, `irregular gaps ${gaps}`);
  assert.ok(Math.max(...starts.map(s => s.n)) <= 45, `run sizes ${starts.map(s => s.n)}`);
  const p = JSON.parse(runs(db)[0].params);
  assert.ok(p.spread_ms >= 60e3 && p.spread_ms <= 60 * 60e3, `each run spreads its forms (${p.spread_ms} ms)`);
});

test('starting at 7:13 PM with 550 ready: a share now, the rest over the evening, never all at once', async () => {
  const { db, env } = setup({ leads: 550 });
  await addLeads(env, 1, { ids: ids(550) });
  await activate(db, env);
  await tickCampaign(env, camp(db), at(19 + 13 / 60));
  const first = runs(db)[0].n;
  assert.ok(first >= 20 && first <= 110, `first run ${first}`);
  finishRuns(db, at(19.4));
  for (let m = 19 * 60 + 20; m < 22 * 60; m += 10) { await tickCampaign(env, camp(db), at(m / 60)); finishRuns(db, at(m / 60) + 9 * 6e4); }
  assert.equal(one(db, "SELECT COUNT(*) n FROM outreach WHERE status = 'sent'").n, 550);
  assert.ok(runs(db).length >= 6, `${runs(db).length} runs`);
});

test('the lock: three callers at the same moment start one run', async () => {
  const { db, env } = setup({ leads: 300 });
  await addLeads(env, 1, { ids: ids(300) });
  await activate(db, env);
  const c = camp(db), t = at(10);
  await Promise.all([tickCampaign(env, c, t), tickCampaign(env, c, t), tickCampaign(env, c, t)]);
  assert.equal(runs(db).length, 1);
  // And the next check before the run's time comes does nothing, even once the run has finished.
  finishRuns(db, t + 6e4);
  await tickCampaign(env, camp(db), t + 10 * 6e4);
  assert.equal(runs(db).length, 1);
});

test('a run still in progress (from before this change too) blocks the next one: no double send', async () => {
  const { db, env } = setup({ leads: 100 });
  await addLeads(env, 1, { ids: ids(100) });
  await activate(db, env);
  db.prepare("INSERT INTO searches (kind, name, params, status, to_check, created_at, campaign_id) VALUES ('outreach', 'Send: old', '{\"mode\":\"send\",\"campaign_id\":1}', 'running', 50, ?, 1)").run(Date.now());
  db.prepare("UPDATE outreach SET status = 'sending', job_id = (SELECT MAX(id) FROM searches) WHERE id IN (SELECT id FROM outreach ORDER BY id LIMIT 50)").run();
  await tickCampaign(env, camp(db), at(12));
  assert.equal(runs(db).length, 1, 'no new run while the old one works');
  assert.equal(camp(db).next_send_at, null, 'and the slot is not taken');
});

test('the first run of the day starts at a random time in the first 25 minutes', async () => {
  const { db, env } = setup({ leads: 100 });
  await addLeads(env, 1, { ids: ids(100) });
  await activate(db, env);
  await tickCampaign(env, camp(db), at(7));
  const first = camp(db).next_send_at;
  assert.ok(first >= at(7) && first <= at(7 + 25 / 60), 'set for later in the first 25 minutes');
  if (first > at(7)) assert.equal(runs(db).length, 0);
  await tickCampaign(env, camp(db), at(7.5));
  assert.equal(runs(db).length, 1);
});

test('pause and resume: the resume plans the rest of the day, no burst', async () => {
  const { db, env } = setup({ leads: 400 });
  await addLeads(env, 1, { ids: ids(400) });
  await activate(db, env);
  await tickCampaign(env, camp(db), at(9)); finishRuns(db, at(9.1));
  await setCampaignStatus(env, 1, { status: 'paused' });
  db.prepare('UPDATE campaigns SET next_send_at = NULL WHERE id = 1').run();   // a long pause: the next run is due
  db.prepare("UPDATE campaigns SET status = 'active' WHERE id = 1").run();
  await tickCampaign(env, camp(db), at(15));
  const r = runs(db);
  assert.ok(r.at(-1).n <= 60, `first run after the pause: ${r.at(-1).n}`);
});

test('sender profiles take turns: a run uses all of them, a few each, never one back to back when others wait', async () => {
  const { db, env } = setup({ leads: 300, senders: 4 });
  await addLeads(env, 1, { ids: ids(300) });
  await activate(db, env);
  await tickCampaign(env, camp(db), at(10));
  const job = one(db, "SELECT * FROM searches WHERE kind = 'outreach'");
  const by = db.prepare("SELECT sender_id, COUNT(*) n FROM outreach WHERE status = 'sending' GROUP BY sender_id").all();
  assert.equal(by.length, 4, JSON.stringify(by));
  assert.ok(Math.max(...by.map(x => x.n)) - Math.min(...by.map(x => x.n)) <= 2, JSON.stringify(by));
  const res = await (await runnerItems(env, job, JSON.parse(job.params))).json();
  const order = res.items.map(x => x.sender_id);
  assert.ok(order.every((s, i) => i === 0 || s !== order[i - 1]), order.join(','));
  assert.equal(res.spread_ms, JSON.parse(job.params).spread_ms);
});

test('fast: one run at the campaign\'s own speed, then the next as soon as it ends', async () => {
  const { db, env } = setup({ leads: 250, pace: 'fast', senders: 40 });
  await addLeads(env, 1, { ids: ids(250) });
  await activate(db, env);
  await tickCampaign(env, camp(db), at(10));
  assert.deepEqual(runs(db).map(r => r.n), [100], 'one robot, not a burst');
  let job = runs(db)[0], p = JSON.parse(job.params);
  assert.equal(p.gap_ms, 12000, '5 a minute unless changed');
  const res = await (await runnerItems(env, job, p)).json();
  assert.equal(res.spread_ms, 100 * 12000); assert.equal(res.gap_ms, 12000);
  const by = {}; for (const x of res.items) by[x.sender_id] = (by[x.sender_id] || 0) + 1;
  assert.ok(Math.max(...Object.values(by)) <= 4, 'in 20 minutes a profile sends 4 at most');
  // The run ends: the next one starts at once, at the new speed.
  db.exec("UPDATE outreach SET status = 'sent', sent_at = " + at(10) + " WHERE status = 'sending'; UPDATE searches SET status = 'done'; UPDATE campaigns SET window_start = 0, window_end = 24, weekdays = '0123456'");
  await saveCampaign(env, { per_minute: 20 }, 1);
  await nextFastRun(env, 1);
  const more = runs(db).slice(1); assert.equal(more.length, 1); assert.equal(JSON.parse(more[0].params).gap_ms, 7500, '40 profiles: 8 a minute is what they can do');
  await nextFastRun(env, 1); assert.equal(runs(db).length, 2, 'never two at once');
  db.exec("UPDATE outreach SET status = 'sent', sent_at = " + at(10) + " WHERE status = 'sending'; UPDATE searches SET status = 'done'; UPDATE campaigns SET status = 'paused'");
  await nextFastRun(env, 1); assert.equal(runs(db).length, 2, 'paused: nothing starts');
});

test('the speed is saved with the campaign, copied with it, and kept between 1 and 20', async () => {
  const { db, env } = setup({ leads: 5, pace: 'fast' });
  const get = async () => (await (await getCampaign(env, 1)).json()).campaign.per_minute;
  assert.equal(await get(), 5);
  for (const [v, want] of [[8, 8], [500, 20], [0, 5], ['x', 5], [3, 3]]) { await saveCampaign(env, { per_minute: v }, 1); assert.equal(await get(), want); }
  await saveCampaign(env, { name: 'Renamed' }, 1); assert.equal(await get(), 3);
  assert.equal((await (await duplicateCampaign(env, 1, {})).json()).campaign.per_minute, 3);
});

test('Send now goes out at the same speed, also in a spread campaign', async () => {
  const { db, env } = setup({ leads: 600, senders: 100 });
  await addLeads(env, 1, { ids: ids(600) });
  await runCampaign(env, 1, { mode: 'send', count: 600 });
  assert.deepEqual(runs(db).map(r => r.n), [200, 200, 200]);
  for (const r of runs(db)) assert.equal(JSON.parse(r.params).gap_ms, 36000, '3 robots, 5 a minute together');
});

test('fewer ready than the limit: held batches wait and are not counted', async () => {
  const { db, env } = setup({ leads: 200 });
  await addLeads(env, 1, { ids: ids(100) });
  await addLeads(env, 1, { ids: ids(200).slice(100), batch: { when: 'hold' } });
  await activate(db, env);
  for (let m = 7 * 60; m < 22 * 60; m += 10) { await tickCampaign(env, camp(db), at(m / 60)); finishRuns(db, at(m / 60) + 9 * 6e4); }
  assert.equal(one(db, "SELECT COUNT(*) n FROM outreach WHERE status = 'sent'").n, 100);
  assert.equal(one(db, "SELECT COUNT(*) n FROM outreach WHERE status = 'queued'").n, 100, 'the held batch is untouched');
  assert.ok(runs(db).length >= 10, `the 100 were spread over the day (${runs(db).length} runs)`);
});

test('a daily limit spreads over several days: each day sends its limit', async () => {
  const { db, env } = setup({ leads: 300, limit: 100 });
  await addLeads(env, 1, { ids: ids(300) });
  await activate(db, env);
  for (let m = 7 * 60; m < 22 * 60; m += 10) { await tickCampaign(env, camp(db), at(m / 60)); finishRuns(db, at(m / 60) + 9 * 6e4); }
  assert.equal(one(db, "SELECT COUNT(*) n FROM outreach WHERE status = 'sent'").n, 100);
});

test('follow-up forms due today count as ready and go out in the spread runs', async () => {
  const { db, env } = setup({ leads: 40 });
  await addLeads(env, 1, { ids: ids(40) });
  db.prepare("INSERT INTO campaign_steps (campaign_id, step, channel, delay_days, subject, message) VALUES (1, 2, 'form', 3, 'Re: Hello', 'Just following up on my note from last week.')").run();
  // 20 leads were sent days ago and their follow-up is due this morning.
  db.prepare("UPDATE outreach SET status = 'sent', step = 2, sent_at = ?, next_at = ? WHERE id IN (SELECT id FROM outreach ORDER BY id LIMIT 20)").run(at(-72), at(-6));   // due since last night, whatever time the tests run
  await activate(db, env);
  for (let m = 7 * 60; m < 22 * 60; m += 10) { await tickCampaign(env, camp(db), at(m / 60)); finishRuns(db, at(m / 60) + 9 * 6e4); }
  assert.equal(one(db, "SELECT COUNT(*) n FROM outreach WHERE status = 'queued'").n, 0, 'the 20 new leads went out');
  assert.equal(one(db, "SELECT COUNT(*) n FROM outreach WHERE step = 2 AND next_at IS NOT NULL").n, 0, 'and the 20 due follow-ups');
});

test('mixed states: everyone is written to in their own working day, East first', async () => {
  const { db, env } = setup({ leads: 60, start: 6, end: 18 });
  db.exec("UPDATE leads SET region = CASE id % 3 WHEN 0 THEN 'NY' WHEN 1 THEN 'TX' ELSE 'CA' END");
  await addLeads(env, 1, { ids: ids(60) }); await activate(db, env);
  let late = 0, all = 0;
  for (let m = 360; m < 1080; m += 10) {
    await tickCampaign(env, camp(db), at(m / 60));
    for (const r of db.prepare("SELECT l.region FROM outreach o JOIN leads l ON l.id = o.lead_id WHERE o.status = 'sending'").all()) { const h = m / 60 + { NY: 3, TX: 2, CA: 0 }[r.region]; all++; if (h < 8 || h >= 18) late++; }
    finishRuns(db, at(m / 60));
  }
  assert.equal(all, 60); assert.ok(late <= 3, `${late} outside 8 AM to 6 PM local`);
});
test('two campaigns of one business never write to a lead in the same week', async () => {
  const { db, env } = setup({ leads: 30 });
  db.exec("INSERT INTO campaigns (id, name, sender_id, subject, message, mode, pace, daily_limit, window_start, window_end, weekdays, status, created_at, updated_at) SELECT 2, 'Second', sender_id, subject, message, mode, pace, daily_limit, window_start, window_end, weekdays, status, created_at, updated_at FROM campaigns WHERE id = 1");
  await addLeads(env, 1, { ids: ids(30) }); await addLeads(env, 2, { ids: ids(30) });
  db.exec("UPDATE campaigns SET status = 'active'");
  const c = id => one(db, 'SELECT * FROM campaigns WHERE id = ?', id);
  for (let m = 420; m < 1320; m += 10) for (const id of [1, 2]) { await tickCampaign(env, c(id), at(m / 60)); finishRuns(db, at(m / 60)); }
  assert.equal(one(db, "SELECT COUNT(*) n FROM outreach WHERE status = 'sent'").n, 30, 'each business once');
  // Eight days on, the held ones go out.
  db.exec(`UPDATE outreach SET sent_at = sent_at - ${8 * 864e5}; UPDATE campaigns SET next_send_at = 0`);
  await tickCampaign(env, c(1), at(10)); await tickCampaign(env, c(2), at(10));
  assert.ok(one(db, "SELECT COUNT(*) n FROM outreach WHERE status = 'sending'").n > 0);
});
test('small runs are judged together: refusals across several runs pause the campaign, good runs do not', async () => {
  const run = async (env, outcome, reason) => checkRun(env, { params: '{"mode":"send"}', campaign_id: 1 }, { metrics: { counts: { outcome, reason } } });
  const good = setup({ leads: 1 }); await activate(good.db, good.env);
  for (let i = 0; i < 10; i++) await run(good.env, { confirmed: 3, failed: 1 }, { 'blocked-by-spam-check': 1 });
  assert.equal(camp(good.db).status, 'active');
  const spam = setup({ leads: 1 }); await activate(spam.db, spam.env);
  for (let i = 0; i < 4; i++) await run(spam.env, { confirmed: 1, failed: 4 }, { 'blocked-by-spam-check': 4 });
  assert.equal(camp(spam.db).status, 'paused');
  const bad = setup({ leads: 1 }); await activate(bad.db, bad.env);
  for (let i = 0; i < 9; i++) await run(bad.env, { confirmed: 1, failed: 3 }, { 'validation-error': 3 });
  assert.equal(camp(bad.db).status, 'active', '36 forms: not sure yet');
  await run(bad.env, { confirmed: 1, failed: 3 }, { 'validation-error': 3 });
  assert.equal(camp(bad.db).status, 'paused');
  const none = setup({ leads: 1 }); await activate(none.db, none.env);
  for (let i = 0; i < 3; i++) await run(none.env, { confirmed: 0, failed: 4 }, { 'no-response': 4 });
  assert.equal(camp(none.db).status, 'paused', 'nothing goes through: 12 forms are enough');
});
test('one small bad run never pauses a campaign that is doing well', async () => {
  const { db, env } = setup({ leads: 1 }); await activate(db, env);
  const run = (ok, bad) => checkRun(env, { params: '{"mode":"send"}', campaign_id: 1 }, { metrics: { counts: { outcome: { confirmed: ok, failed: bad }, reason: { 'no-response': bad } } } });
  // The real day this comes from: 73 of 116 went through, then a run of 6 of 18.
  for (const [ok, bad] of [[27, 20], [21, 10], [25, 13], [6, 12]]) await run(ok, bad);
  assert.equal(camp(db).status, 'active');
  await run(4, 42);
  assert.equal(camp(db).status, 'paused', 'a big run where almost nothing goes through still stops it');
  const a = (await healthAlerts(env, 0)).find(x => x.kind === 'pause');
  assert.equal(a.note, 'Only 4 of its last 46 filled forms went through.');
  assert.match(a.key, /^autopause-1-\d+$/);
});

test('two of your businesses can both write to the same lead, the same day', async () => {
  const { db, env } = setup({ leads: 12, senders: 3 });
  db.exec(`UPDATE senders SET business_id = CASE id WHEN 3 THEN 2 ELSE 1 END; UPDATE campaigns SET extra_senders = NULL;
    INSERT INTO campaigns (id, name, sender_id, subject, message, mode, pace, daily_limit, window_start, window_end, weekdays, status, created_at, updated_at) SELECT x.id, 'C' || x.id, x.id, subject, message, mode, pace, daily_limit, window_start, window_end, weekdays, status, created_at, updated_at FROM campaigns, (SELECT 2 AS id UNION SELECT 3) x WHERE campaigns.id = 1`);
  // Queued in both at once.
  await addLeads(env, 1, { ids: ids(6) }); await addLeads(env, 3, { ids: ids(6) });
  db.exec("UPDATE campaigns SET status = 'active' WHERE id IN (1, 3)");
  for (let m = 420; m < 1320; m += 10) for (const id of [1, 3]) { await tickCampaign(env, one(db, 'SELECT * FROM campaigns WHERE id = ?', id), at(m / 60)); finishRuns(db, at(m / 60)); }
  assert.equal(one(db, "SELECT COUNT(*) n FROM outreach WHERE status = 'sent'").n, 12, 'each business wrote to each lead');
  // Added later: contacted by business 1 only is fine for business 2, not for a colleague (profile 2) at business 1.
  db.exec("DELETE FROM outreach WHERE campaign_id = 3; UPDATE leads SET status = 2 WHERE id <= 6; UPDATE leads SET status = 4 WHERE id = 1; UPDATE leads SET status = 3 WHERE id = 2; UPDATE leads SET status = 2 WHERE id = 7");
  const add = async id => (await addLeads(env, id, { ids: ids(7), dry: true })).json();
  const other = await add(3), same = await add(2);
  assert.equal(other.add, 4, 'not the one that replied, asked not to be contacted, or that you marked by hand');
  assert.equal(same.add, 0);
});

test('the Manual queue loads with forms from more than 100 sender profiles', async () => {
  const { db, env } = setup({ leads: 240, senders: 240 });
  await addLeads(env, 1, { ids: ids(240) }); await activate(db, env);
  db.exec("UPDATE outreach SET status = 'manual', sender_id = lead_id; UPDATE senders SET archived = 1 WHERE id > 200");
  const r = await (await listItems(env, new URL('http://x/?status=manual&order=recent&limit=500'))).json();
  assert.equal(r.items.length, 240);
  assert.equal(r.items.filter(i => i.sender).length, 40, 'removed profiles come along');
});
test('fast with 240 profiles and a limit of 70: 70 go out at the next check', async () => {
  const { db, env } = setup({ leads: 300, senders: 240, pace: 'fast', limit: 70 });
  await addLeads(env, 1, { ids: ids(300) }); await activate(db, env);
  await tickCampaign(env, camp(db), at(10));
  assert.equal(one(db, "SELECT COUNT(*) n FROM outreach WHERE status = 'sending'").n, 70);
});
test('new sending settings drop the wait the old ones had planned; other edits and a run being started keep it', async () => {
  const { db, env } = setup({ leads: 30, limit: 1000 });
  await addLeads(env, 1, { ids: ids(30) });
  const later = Date.now() + 50 * 6e4, lock = Date.now() + 4 * 6e4, set = v => db.prepare('UPDATE campaigns SET next_send_at = ?').run(v);
  set(later); await saveCampaign(env, { name: 'Renamed' }, 1); assert.equal(camp(db).next_send_at, later);
  await saveCampaign(env, { pace: 'fast' }, 1); assert.equal(camp(db).next_send_at, null);
  set(lock); await saveCampaign(env, { daily_limit: 70 }, 1); assert.equal(camp(db).next_send_at, lock);
  await activate(db, env);
  assert.equal((await (await campaignToday(env, 1)).json()).can_today, 70);
});

test('resuming at full speed drops an old spread wait', async () => {
  const { db, env } = setup({ leads: 30, pace: 'fast', limit: 70 });
  await addLeads(env, 1, { ids: ids(30) });
  db.prepare("UPDATE campaigns SET status = 'paused', next_send_at = ?, window_start = 0, window_end = 24, weekdays = '0123456'").run(Date.now() + 50 * 6e4);
  await setCampaignStatus(env, 1, { status: 'active' });
  assert.equal(one(db, "SELECT COUNT(*) n FROM outreach WHERE status = 'sending'").n, 30);
});

test('a refresh of an A/B campaign does not read every lead again', async () => {
  const { db, env } = setup({ leads: 30, limit: 1000 });
  await addLeads(env, 1, { ids: ids(30) });
  db.exec("INSERT INTO campaign_variants (campaign_id, variant, subject, message) VALUES (1, 'B', 's', 'm')");
  const seen = [], p = env.DB.prepare; env.DB.prepare = q => { seen.push(q); return p(q); };
  const lite = (await (await getCampaign(env, 1)).json()).campaign;
  assert.equal(seen.filter(q => /AS replied FROM outreach/.test(q)).length, 0);
  assert.equal(lite.counts.queued, 30);
  const full = (await (await getCampaign(env, 1, true)).json()).campaign;
  assert.equal(Object.values(full.vstats).reduce((n, v) => n + v.leads, 0), 30);
});

test('name cleaning stops retrying for a while when the AI allowance is used up', async () => {
  const { db, env } = setup({ leads: 5 });
  db.exec('UPDATE leads SET short_name = NULL');
  let calls = 0; env.AI = { run: async () => { calls++; throw new Error('4006: you have used up your daily free allocation of 10,000 neurons'); } };
  await cleanPendingNames(env); const first = calls; assert.ok(first > 0);
  await cleanPendingNames(env); assert.equal(calls, first, 'no second try right away');
  db.prepare("UPDATE meta SET v = json_set(v, '$.wait_at', ?) WHERE k = 'names:today'").run(Date.now() - 121 * 6e4);
  await cleanPendingNames(env); assert.ok(calls > first, 'tries again after two hours');
});

test('a fast run reports it ended: the next one starts from that same request', async () => {
  const { db, env } = setup({ leads: 250, pace: 'fast', senders: 40, start: 0, end: 24 });
  Object.assign(env, { RUNNER_SECRET: 's', APP_PASSWORD: 'p' });
  await addLeads(env, 1, { ids: ids(250) });
  await setCampaignStatus(env, 1, { status: 'active' });
  const finish = async id => {
    const waits = [], w = (await import('../src/worker.js')).default;
    db.exec(`UPDATE outreach SET status = 'sent', sent_at = ${Date.now()} WHERE job_id = ${id}; UPDATE searches SET status = 'running' WHERE id = ${id}`);
    const res = await w.fetch(new Request(`https://x.test/api/runner/jobs/${id}/finish`, { method: 'POST', headers: { authorization: 'Bearer s', 'content-type': 'application/json' }, body: '{}' }), env, { waitUntil: p => waits.push(p) });
    assert.equal(res.status, 200, await res.clone().text()); await Promise.all(waits);
  };
  assert.deepEqual(runs(db).map(r => r.n), [100]);
  await finish(runs(db)[0].id); assert.deepEqual(runs(db).map(r => r.n), [100, 100]);
  await finish(runs(db)[1].id); assert.deepEqual(runs(db).map(r => r.n), [100, 100, 50]);
  await finish(runs(db)[2].id); assert.equal(runs(db).length, 3, 'nothing left: it ends');
});
