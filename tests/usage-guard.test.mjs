// Campaigns don't start a sending run once today's Cloudflare rows (read or written) reach the limit set on the Usage page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { d1 } from './helpers/d1.mjs';
import { addLeads, tickCampaign, setCampaignStatus, runCampaign, healthAlerts, campaignToday, saveOutreachSettings, outreachSettings } from '../src/outreach.js';
import { usageGuard, usageHold, resetLabel } from '../src/usage-guard.js';
import { usage } from '../src/worker.js';

const MIN = 6e4, NOON = Date.parse(new Date().toISOString().slice(0, 10)) + 12 * 36e5;
const real = { fetch: globalThis.fetch, now: Date.now };
/** Cloudflare's analytics, faked: n = { read, written, fail }, and how often it was asked. */
function cloudflare(n) {
  const c = { asked: 0, n };
  globalThis.fetch = async (url) => {
    assert.match(String(url), /cloudflare\.com\/client\/v4\/graphql/); c.asked++;
    if (c.n.fail) return new Response('no', { status: 500 });
    return Response.json({ data: { viewer: { accounts: [{ rows: [{ sum: { rowsRead: c.n.read, rowsWritten: c.n.written } }] }] } } });
  };
  return c;
}
const clock = t => { Date.now = () => t; };
test.afterEach(() => { globalThis.fetch = real.fetch; Date.now = real.now; });

async function setup({ leads = 40, pace = 'fast', connected = true } = {}) {
  const { db, env } = d1(), t = Date.now();
  db.exec("DELETE FROM senders; DELETE FROM campaigns; DELETE FROM outreach; DELETE FROM leads; DELETE FROM campaign_steps; DELETE FROM campaign_variants; INSERT OR REPLACE INTO meta (k, v) VALUES ('seq', '1000');");
  db.prepare("INSERT INTO senders (id, label, first_name, last_name, email, phone, daily_max, created_at) VALUES (1, 'P1', 'Dana', 'Lee', 'p1@example.com', '5551234567', 1000, ?)").run(t);
  db.prepare(`INSERT INTO campaigns (id, name, sender_id, subject, message, mode, pace, daily_limit, window_start, window_end, weekdays, status, created_at, updated_at)
    VALUES (1, 'Law firms', 1, 'Hello', 'Hi there, a quick idea for your website and calls.', 'auto', ?, 500, 0, 24, '0123456', 'draft', ?, ?)`).run(pace, t, t);
  for (let i = 1; i <= leads; i++) db.prepare("INSERT INTO leads (id, seq, place_id, name, website, form_status, status, region, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0, 'CA', ?, ?)").run(i, i, `p${i}`, `Firm ${i}`, `https://firm${i}.example.com`, t, t);
  await addLeads(env, 1, { ids: Array.from({ length: leads }, (_, i) => i + 1) });
  if (connected) Object.assign(env, { CF_ANALYTICS_TOKEN: 'x', CF_ACCOUNT_ID: 'y' });
  const camp = () => db.prepare('SELECT * FROM campaigns WHERE id = 1').get();
  const runs = () => db.prepare("SELECT COUNT(*) n FROM searches WHERE kind = 'outreach' AND status != 'failed'").get().n;
  return { db, env, camp, runs };
}
const hold = db => JSON.parse(db.prepare("SELECT v FROM meta WHERE k = 'usage_hold'").get()?.v || 'null');

test('rows written or rows read at 90%: no run starts; just under it, sending starts', async () => {
  clock(NOON);
  for (const [n, starts] of [[{ read: 0, written: 90000 }, false], [{ read: 4500000, written: 10 }, false], [{ read: 4490000, written: 89900 }, true]]) {
    const { env, db, runs } = await setup(); cloudflare(n);
    const r = await (await setCampaignStatus(env, 1, { status: 'active' })).json();
    assert.equal(r.campaign.status, 'active', 'it is started either way, and waits if it has to');
    assert.equal(!!r.hold, !starts); assert.equal(runs() > 0, starts, JSON.stringify(n));
    assert.equal(db.prepare("SELECT COUNT(*) n FROM outreach WHERE status = 'sending'").get().n > 0, starts, 'no lead was taken while it waits');
  }
});

test('while it waits, nothing is asked or written again; after midnight UTC it goes on by itself', async () => {
  clock(NOON);
  const { env, db, camp, runs } = await setup(); const cf = cloudflare({ read: 0, written: 93456 });
  await setCampaignStatus(env, 1, { status: 'active' });
  assert.equal(cf.asked, 1); assert.deepEqual(hold(db), { day: new Date(NOON).toISOString().slice(0, 10), pct: 93 });
  const before = db.prepare('SELECT total_changes() n').get().n;
  for (let i = 1; i <= 60; i++) { clock(NOON + i * 10 * MIN); await tickCampaign(env, camp()); }
  assert.equal(cf.asked, 1); assert.equal(runs(), 0);
  assert.equal(db.prepare('SELECT total_changes() n').get().n, before, 'not one row written while it waits');
  cf.n = { read: 5, written: 5 }; clock(NOON + 12 * 60 * MIN + 5 * MIN);
  await tickCampaign(env, camp());
  assert.equal(cf.asked, 2); assert.ok(runs() > 0, 'a new day: sending again');
});

test('several campaigns checked together ask Cloudflare once', async () => {
  clock(NOON); const { env } = await setup(); const cf = cloudflare({ read: 1, written: 1 });
  for (let i = 0; i < 6; i++) assert.equal(await usageGuard({ ...env }), null);
  assert.equal(cf.asked, 1);
});

test('no numbers from Cloudflare (not connected, or an error): sending goes on as usual', async () => {
  clock(NOON);
  const a = await setup({ connected: false }), cf = cloudflare({ read: 9e9, written: 9e9 });
  await setCampaignStatus(a.env, 1, { status: 'active' }); assert.equal(cf.asked, 0); assert.ok(a.runs() > 0);
  const b = await setup(); cloudflare({ fail: true });
  const err = console.error; console.error = () => {};
  try { await setCampaignStatus(b.env, 1, { status: 'active' }); } finally { console.error = err; }
  assert.ok(b.runs() > 0);
});

test('the limit is a setting: kept with the daily cap, within 10 to 100, and raising it lets campaigns go', async () => {
  clock(NOON); const { env, db, camp, runs } = await setup(); cloudflare({ read: 0, written: 92000 });
  assert.equal((await outreachSettings(env)).usage_stop, 90, '90 unless changed');
  await setCampaignStatus(env, 1, { status: 'active' }); assert.equal(runs(), 0);
  assert.deepEqual((await (await saveOutreachSettings(env, { usage_stop: 95 })).json()).settings, { daily_cap: (await outreachSettings(env)).daily_cap, usage_stop: 95 });
  assert.equal((await usageHold(env)).hold, null);
  await tickCampaign(env, camp()); assert.ok(runs() > 0);
  await saveOutreachSettings(env, { daily_cap: 1234 });
  assert.deepEqual(await outreachSettings(env), { daily_cap: 1234, usage_stop: 95 });
  for (const [v, want] of [[5, 10], [250, 100], ['', 90], ['x', 90], [72.4, 72]]) { await saveOutreachSettings(env, { usage_stop: v }); assert.equal((await outreachSettings(env)).usage_stop, want); }
  assert.equal(JSON.parse(db.prepare("SELECT v FROM meta WHERE k = 'outreach_settings'").get().v).daily_cap, 1234);
  assert.equal((await (await usage(env)).json()).stop, 72);
});

test('Send now is refused with the reason, a test run is not', async () => {
  clock(NOON); const { env, runs } = await setup(); cloudflare({ read: 4750000, written: 0 });
  await assert.rejects(runCampaign(env, 1, { mode: 'send', count: 5 }), e => e.status === 409 && /usage is at 95%.*wait until [45] PM PT.*Usage page/.test(e.message));
  assert.equal(runs(), 0);
  await runCampaign(env, 1, { mode: 'test', count: 3 }); assert.equal(runs(), 1);
});

test('the app says it is waiting on purpose: one notice, no "not sending" alarm, none left the next day', async () => {
  clock(NOON); const { env, db } = await setup(); const cf = cloudflare({ read: 0, written: 91000 });
  await setCampaignStatus(env, 1, { status: 'active' });
  clock(NOON + 5 * 60 * MIN);
  let al = await healthAlerts(env, 0); assert.deepEqual(al.map(a => a.kind), ['usage']); assert.match(al[0].text, /91%.*[45] PM PT/);
  assert.deepEqual((await (await campaignToday(env, 1)).json()).hold, { pct: 91, until: NOON + 12 * 60 * MIN });
  clock(NOON + 12 * 60 * MIN + 8 * MIN); assert.deepEqual(await healthAlerts(env, 0), [], 'right after the reset it gets an hour to start');
  assert.equal((await (await campaignToday(env, 1)).json()).hold, null);
  clock(NOON + 14 * 60 * MIN); assert.deepEqual((await healthAlerts(env, 0)).map(a => a.kind), ['stall'], 'a real stall is still reported');
  assert.equal(cf.asked, 1); assert.equal(db.prepare("SELECT status FROM campaigns WHERE id = 1").get().status, 'active');
});

test('the reset reads as Los Angeles time, summer and winter', () => {
  assert.equal(resetLabel(Date.parse('2026-12-25T00:00:00Z')).replace(/\s/g, ' '), '4 PM PT');
  assert.equal(resetLabel(Date.parse('2026-07-02T00:00:00Z')).replace(/\s/g, ' '), '5 PM PT');
});
