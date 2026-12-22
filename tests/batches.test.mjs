// Batches, capped adds and campaign copies, run against the real migrations and SQL (Node's SQLite, the same engine as D1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { d1 } from './helpers/d1.mjs';
import { addLeads, runCampaign, listBatches, saveBatch, removeBatch, duplicateCampaign, claimPlan, batchStart, saveSteps, saveVariants, getCampaign, deleteCampaign, removeItems, runnerResult } from '../src/outreach.js';

const body = async r => (r instanceof Response ? r.json() : r);
function setup({ leads = 10, mode = 'auto' } = {}) {
  const { db, env } = d1();
  const t = Date.now();
  db.exec('DELETE FROM senders; DELETE FROM campaigns; DELETE FROM outreach; DELETE FROM leads; DELETE FROM campaign_steps; DELETE FROM campaign_variants; INSERT OR REPLACE INTO meta (k, v) VALUES (\'seq\', \'1000\');');   // the migrations seed a test sender
  db.prepare("INSERT INTO senders (id, label, first_name, last_name, email, phone, created_at) VALUES (99, 'Me', 'Dana', 'Lee', 'dana@example.com', '5551234567', ?)").run(t);
  db.prepare(`INSERT INTO campaigns (id, name, sender_id, subject, message, mode, daily_limit, status, created_at, updated_at) VALUES (1, 'Roofers', 99, 'Hello', 'Hi there, a quick idea for your website and calls.', ?, 500, 'draft', ?, ?)`).run(mode, t, t);
  // Leads 1..n: odd ids have an open contact form (form_status 0), even ids not checked yet (3).
  for (let i = 1; i <= leads; i++) db.prepare("INSERT INTO leads (id, seq, place_id, name, website, form_status, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)").run(i, i, `p${i}`, `Biz ${i}`, `https://biz${i}.example.com`, i % 2 ? 0 : 3, t, t);
  return { db, env };
}
const ids = n => Array.from({ length: n }, (_, i) => i + 1);
const rows = (db, sql, ...a) => db.prepare(sql).all(...a);

test('adding leads makes a batch that knows its id range', async () => {
  const { db, env } = setup();
  const r = await body(await addLeads(env, 1, { ids: ids(10), batch: { name: 'Dallas roofers' } }));
  assert.equal(r.add, 10);
  const [bt] = rows(db, 'SELECT * FROM campaign_batches');
  assert.equal(bt.name, 'Dallas roofers'); assert.equal(bt.added, 10); assert.equal(bt.held, 0);
  const o = rows(db, 'SELECT id, batch_id FROM outreach ORDER BY id');
  assert.ok(o.every(x => x.batch_id === bt.id));
  assert.equal(bt.first_id, o[0].id); assert.equal(bt.last_id, o.at(-1).id);
});

test('a dry run adds nothing and makes no batch', async () => {
  const { db, env } = setup();
  const r = await body(await addLeads(env, 1, { ids: ids(10), dry: true, limit: 4 }));
  assert.deepEqual([r.add, r.available, r.limited], [4, 10, 6]);
  assert.equal(rows(db, 'SELECT COUNT(*) n FROM outreach')[0].n, 0);
  assert.equal(rows(db, 'SELECT COUNT(*) n FROM campaign_batches')[0].n, 0);
});

test('"only the first N" takes leads with an open contact form first', async () => {
  const { db, env } = setup();
  await addLeads(env, 1, { ids: ids(10), limit: 4 });
  const got = rows(db, 'SELECT lead_id FROM outreach ORDER BY lead_id').map(r => r.lead_id);
  assert.deepEqual(got, [1, 3, 5, 7]);
  assert.equal(rows(db, "SELECT status FROM leads WHERE id = 2")[0].status, 0, 'leads left out stay New');
});

test('adding only leads already in the campaign leaves no empty batch', async () => {
  const { db, env } = setup();
  await addLeads(env, 1, { ids: ids(3) });
  const r = await body(await addLeads(env, 1, { ids: ids(3) }));
  assert.equal(r.skipped.already, 3);
  assert.equal(rows(db, 'SELECT COUNT(*) n FROM campaign_batches')[0].n, 1);
});

test('claimPlan leaves out held and future batches', () => {
  const t = 1e12;
  const plan = claimPlan([
    { id: 1, first_id: 10, last_id: 19, held: 0, start_at: null },
    { id: 2, first_id: 20, last_id: 29, held: 1, start_at: null },
    { id: 3, first_id: 30, last_id: 39, held: 0, start_at: t + 1000 },
    { id: 4, first_id: 40, last_id: 49, held: 0, start_at: t - 1000 },
  ], t);
  assert.deepEqual(plan, [{ batch: null, lo: 0, hi: 9 }, { batch: 1, lo: 10, hi: 19 }, { batch: 4, lo: 40, hi: 49 }]);
  assert.deepEqual(claimPlan([], t), [{ batch: null, lo: 0, hi: Number.MAX_SAFE_INTEGER }], 'no batches: everything queued, as before');
});

test('batchStart reads now, later and hold, and refuses a past time', () => {
  assert.deepEqual(batchStart(), { start_at: null, held: 0 });
  assert.deepEqual(batchStart({ when: 'hold' }), { start_at: null, held: 1 });
  const at = Date.now() + 864e5;
  assert.deepEqual(batchStart({ when: 'later', start_at: at }), { start_at: at, held: 0 });
  assert.throws(() => batchStart({ when: 'later', start_at: Date.now() - 864e5 }));
});

test('a run sends open batches and never claims a held or scheduled one', async () => {
  const { db, env } = setup({ leads: 12 });
  await addLeads(env, 1, { ids: [1, 2, 3, 4], batch: { when: 'hold' } });
  await addLeads(env, 1, { ids: [5, 6, 7, 8], batch: { when: 'later', start_at: Date.now() + 864e5 } });
  await addLeads(env, 1, { ids: [9, 10, 11, 12] });
  await runCampaign(env, 1, { mode: 'send', count: 50 });
  const sending = rows(db, "SELECT lead_id FROM outreach WHERE status = 'sending' ORDER BY lead_id").map(r => r.lead_id);
  assert.deepEqual(sending, [9, 10, 11, 12]);
});

test('starting a held batch now lets the next run take it; one row written', async () => {
  const { db, env } = setup({ leads: 4 });
  await addLeads(env, 1, { ids: ids(4), batch: { when: 'hold' } });
  await assert.rejects(runCampaign(env, 1, { mode: 'send', count: 10 }), /on hold or scheduled/);
  const bid = rows(db, 'SELECT id FROM campaign_batches')[0].id;
  const before = db.prepare('SELECT total_changes() n').get().n;
  const res = await (await saveBatch(env, 1, bid, { when: 'now' })).json();
  assert.equal(db.prepare('SELECT total_changes() n').get().n - before, 1, 'releasing a batch writes the batch row only');
  assert.deepEqual([res.batch.id, res.batch.held, res.batch.start_at], [bid, false, null]);
  await runCampaign(env, 1, { mode: 'send', count: 10 });
  assert.equal(rows(db, "SELECT COUNT(*) n FROM outreach WHERE status = 'sending'")[0].n, 4);
});

test('leads added before batches still send first, as before', async () => {
  const { db, env } = setup({ leads: 6 });
  const t = Date.now();
  for (const l of [1, 2]) db.prepare("INSERT INTO outreach (campaign_id, lead_id, status, sender_id, created_at, updated_at) VALUES (1, ?, 'queued', 99, ?, ?)").run(l, t, t);
  await addLeads(env, 1, { ids: [3, 4, 5, 6] });
  await runCampaign(env, 1, { mode: 'send', count: 3 });
  assert.deepEqual(rows(db, "SELECT lead_id FROM outreach WHERE status = 'sending' ORDER BY lead_id").map(r => r.lead_id), [1, 2, 3]);
});

test('the claim query reads only the open batch range through the index', () => {
  const { db } = setup();
  const plan = db.prepare("EXPLAIN QUERY PLAN SELECT id FROM outreach WHERE campaign_id = 1 AND status = 'queued' AND id BETWEEN 5 AND 9 AND batch_id = 2 AND COALESCE(variant, 'A') = 'A' ORDER BY id LIMIT 5").all().map(r => r.detail).join(' | ');
  assert.match(plan, /USING INDEX outreach_campaign\w* \(campaign_id=\? AND status=\? AND rowid>\? AND rowid<\?\)/);
});

test('batch progress and removing a batch\'s unsent leads', async () => {
  const { db, env } = setup({ leads: 4 });
  await addLeads(env, 1, { ids: ids(4), batch: { name: 'First' } });
  db.prepare("UPDATE outreach SET status = 'sent', sent_at = ? WHERE lead_id = 1").run(Date.now());
  const { batches: [bt] } = await body(await listBatches(env, 1));
  assert.deepEqual(bt.counts, { queued: 3, sent: 1 });
  const r = await body(await removeBatch(env, 1, bt.id));
  assert.equal(r.removed, 3);
  assert.deepEqual(rows(db, 'SELECT lead_id FROM outreach').map(x => x.lead_id), [1], 'the sent lead stays');
  assert.equal(rows(db, 'SELECT status FROM leads WHERE id = 2')[0].status, 0, 'removed leads go back to New');
  assert.equal(rows(db, 'SELECT COUNT(*) n FROM campaign_batches')[0].n, 1, 'the batch stays while it has a sent lead');
});

test('duplicating copies message, follow-ups, variants and schedule, with no leads', async () => {
  const { db, env } = setup({ leads: 3 });
  db.prepare("UPDATE campaigns SET daily_limit = 80, window_start = 9, window_end = 15, weekdays = '135' WHERE id = 1").run();
  await saveSteps(env, 1, { steps: [{ channel: 'form', delay_days: 4, subject: 'Following up', message: 'Just checking in on my note from last week.' }] });
  await saveVariants(env, 1, { variants: [{ subject: 'Other subject', message: 'A second version of the first message, for a test.', sender_id: 99 }] });
  await addLeads(env, 1, { ids: ids(3) });
  const { campaign: c } = await body(await duplicateCampaign(env, 1, { name: 'Roofers, round 2' }));
  assert.equal(c.name, 'Roofers, round 2'); assert.equal(c.status, 'draft');
  assert.deepEqual([c.subject, c.message, c.sender_id, c.daily_limit, c.window_start, c.window_end, c.weekdays], ['Hello', 'Hi there, a quick idea for your website and calls.', 99, 80, 9, 15, '135']);
  assert.equal(c.steps.length, 1); assert.equal(c.steps[0].delay_days, 4);
  assert.equal(c.variants.length, 1); assert.equal(c.variants[0].message, 'A second version of the first message, for a test.');
  assert.equal(c.counts.total, 0);
  const { campaign: def } = await body(await duplicateCampaign(env, 1, {}));
  assert.equal(def.name, 'Roofers (copy)');
});

test('deleting a campaign removes its batches', async () => {
  const { db, env } = setup({ leads: 2 });
  await addLeads(env, 1, { ids: ids(2) });
  await deleteCampaign(env, 1, { confirm: 'DELETE' });
  assert.equal(rows(db, 'SELECT COUNT(*) n FROM campaign_batches')[0].n, 0);
  void getCampaign;
});

// A campaign's failures used to go back to New when it was deleted, so the next campaign opened with nothing but failures.
const fail = (db, lead, reason, status = 'manual') => db.prepare('UPDATE outreach SET status = ?, reason = ?, attempt_at = 1000 WHERE lead_id = ? AND campaign_id = 1').run(status, reason, lead);
const second = db => db.prepare("INSERT INTO campaigns (id, name, sender_id, subject, message, mode, daily_limit, status, created_at, updated_at) VALUES (2, 'Again', 99, 'Hello', 'Hi there, a quick idea for your website and calls.', 'auto', 500, 'draft', 1, 1)").run();
const took = async (db, env) => { const r = await body(await addLeads(env, 2, { ids: ids(10) })); return { r, rows: Object.fromEntries(rows(db, 'SELECT lead_id, status, reason FROM outreach WHERE campaign_id = 2').map(o => [o.lead_id, o.reason || o.status])) }; };
function firstRun(db) {
  fail(db, 1, 'gave-up-after-retries'); fail(db, 2, 'blocked-by-spam-check');
  fail(db, 3, 'site-too-slow');   // passing trouble: worth a fresh try
  fail(db, 4, 'interrupted');     // may have gone out: the same business never risks writing twice
  db.prepare("UPDATE outreach SET status = 'sent', attempt_at = 1000, sent_at = 1001 WHERE lead_id = 5").run(); db.prepare('UPDATE leads SET status = 2 WHERE id = 5').run();
}
const expected = { 1: 'gave-up-after-retries', 2: 'blocked-by-spam-check', 3: 'queued', 6: 'queued', 7: 'queued', 8: 'queued', 9: 'queued', 10: 'queued' };

for (const [how, leave] of Object.entries({
  'its campaign was deleted': async env => { await env.DB.prepare("INSERT INTO meta (k, v) VALUES ('recent:1', '[]')").run(); await deleteCampaign(env, 1, { confirm: 'DELETE' }); },
  'its batch was removed': async env => removeBatch(env, 1, 1),
  'it was removed by hand': async env => removeItems(env, 1, { ids: ids(10) }),
  'its campaign is still there': async () => {},
})) test(`a form the robot couldn't send isn't tried again by the next campaign: ${how}`, async () => {
  const { db, env } = setup();
  await addLeads(env, 1, { ids: ids(10) });
  firstRun(db); await leave(env); second(db);
  const { r, rows: got } = await took(db, env);
  assert.deepEqual(got, expected);
  assert.equal(r.why.tried, 2); assert.equal(r.add, 6); assert.equal(r.manual, 2); assert.equal(r.skipped.contacted, 2);
  if (how.includes('deleted')) assert.equal(rows(db, "SELECT COUNT(*) n FROM meta WHERE k = 'recent:1'")[0].n, 0);
});
test('a lead that never failed costs no extra write when its campaign is deleted, and a form that works again is trusted again', async () => {
  const { db, env } = setup();
  await addLeads(env, 1, { ids: ids(10) });
  await deleteCampaign(env, 1, { confirm: 'DELETE' });
  assert.equal(rows(db, 'SELECT COUNT(*) n FROM leads WHERE robot_fail IS NOT NULL')[0].n, 0);
  db.exec("UPDATE leads SET robot_fail = 'no-response' WHERE id = 1"); second(db);
  await addLeads(env, 2, { ids: [1] });
  db.exec("INSERT INTO searches (id, name, params, kind, campaign_id, status, created_at) VALUES (900, 'x', '{}', 'outreach', 2, 'running', 1); UPDATE outreach SET status = 'sending', reason = NULL, job_id = 900, attempt_at = 1 WHERE lead_id = 1");
  await runnerResult(env, { id: 900 }, { mode: 'send', campaign_id: 2 }, { oid: rows(db, 'SELECT id FROM outreach')[0].id, status: 'confirmed' });
  assert.equal(rows(db, 'SELECT robot_fail FROM leads WHERE id = 1')[0].robot_fail, null);
});

test('a form the robot never reached gets one more visit in a later run, then goes to Manual', async () => {
  const { db, env } = setup();
  await addLeads(env, 1, { ids: [1, 2, 3] });   // 1 and 3 have a known form, 2 was never checked
  const send = async (lead, reason, job) => {
    db.prepare("INSERT INTO searches (id, name, params, kind, campaign_id, status, created_at) VALUES (?, 'x', '{}', 'outreach', 1, 'running', 1)").run(job);
    db.prepare("UPDATE outreach SET status = 'sending', job_id = ?, attempt_at = 1 WHERE lead_id = ?").run(job, lead);
    await runnerResult(env, { id: job }, { mode: 'send', campaign_id: 1 }, { oid: rows(db, 'SELECT id FROM outreach WHERE lead_id = ?', lead)[0].id, status: 'failed', reason });
    const o = rows(db, 'SELECT status, reason FROM outreach WHERE lead_id = ?', lead)[0]; return `${o.status}/${o.reason}`;
  };
  assert.equal(await send(1, 'site-blocked', 801), 'queued/second-try');
  assert.equal(await send(1, 'no-form', 802), 'manual/no-form');            // second visit: believe it
  assert.equal(await send(2, 'no-form', 803), 'manual/no-form');            // no form was ever seen there
  assert.equal(await send(3, 'gave-up-after-retries', 804), 'manual/gave-up-after-retries');   // it was filled in: never repeated
  assert.equal(rows(db, 'SELECT checked FROM searches WHERE id = 801')[0].checked, 1);
});
