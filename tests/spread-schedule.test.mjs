// The scheduler on the app's real SQL (Node's SQLite): irregular spread runs, the lock, late starts, pauses and fast mode.
import test from 'node:test';
import assert from 'node:assert/strict';
import { d1 } from './helpers/d1.mjs';
import { addLeads, tickCampaign, setCampaignStatus, runnerItems } from '../src/outreach.js';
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

test('fast: everything today\'s limits allow, right away, as before', async () => {
  const { db, env } = setup({ leads: 250, pace: 'fast' });
  await addLeads(env, 1, { ids: ids(250) });
  await activate(db, env);
  await tickCampaign(env, camp(db), at(19.3));
  assert.equal(runs(db).reduce((a, r) => a + r.n, 0), 250);
  assert.equal(runs(db).length, 3, 'split across parallel robots');
  const res = await (await runnerItems(env, runs(db)[0], { mode: 'send', campaign_id: 1 })).json();
  assert.equal(res.spread_ms, 0);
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
