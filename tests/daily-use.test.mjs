// Daily use, start to finish, on the app's real code and SQL: several campaigns over several days, a robot that behaves like
// the real one (slow, sometimes turned away, sometimes dying mid-run) and a person who pauses, resumes, edits, adds leads,
// removes them and deletes campaigns in the middle of it all. After every step the promises the app makes must still hold.
import test from 'node:test';
import assert from 'node:assert/strict';
import { d1 } from './helpers/d1.mjs';
import worker, { ptMidnight } from '../src/worker.js';
import { addLeads, saveCampaign, setCampaignStatus, saveSteps, deleteCampaign, duplicateCampaign, getCampaign, removeItems } from '../src/outreach.js';

const RealNow = Date.now, MIN = 6e4, H = 36e5;
const START = Date.UTC(2027, 0, 4, 8);   // Monday, midnight in Los Angeles
const rng = seed => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };

async function world(seed, { leads = 900, profiles = 6, daily = 40 } = {}) {
  const { db, env } = d1(), R = rng(seed); let clock = START;
  Date.now = () => clock; const rnd = Math.random; Math.random = R;
  Object.assign(env, { RUNNER_SECRET: 's', KV: { get: async () => null, put: async () => {} } });
  db.exec("DELETE FROM senders; DELETE FROM campaigns; DELETE FROM outreach; DELETE FROM leads; DELETE FROM campaign_steps; DELETE FROM campaign_variants; INSERT OR REPLACE INTO meta (k, v) VALUES ('seq', '50000');");
  // Two businesses, half the profiles each.
  for (let i = 1; i <= profiles; i++) db.prepare("INSERT INTO senders (id, label, first_name, last_name, email, phone, company, website, business_id, daily_max, created_at) VALUES (?, ?, 'Dana', 'Lee', ?, '5125550142', ?, ?, ?, ?, ?)")
    .run(i, `P${i}`, `p${i}@example.com`, i <= profiles / 2 ? 'North' : 'South', i <= profiles / 2 ? 'north.example' : 'south.example', i <= profiles / 2 ? 1 : 2, daily, clock);
  db.exec('BEGIN'); for (let i = 1; i <= leads; i++) db.prepare("INSERT INTO leads (id, seq, place_id, name, website, form_status, status, region, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)")
    .run(i, i, `p${i}`, `Firm ${i}`, `https://firm${i}.example.com`, i % 12 === 0 ? 1 : 0, ['CA', 'TX', 'FL', 'NY'][i % 4], clock, clock); db.exec('COMMIT');
  const waits = [], ctx = { waitUntil: p => waits.push(p) }; env.CTX = ctx;
  const flush = async () => { while (waits.length) await waits.shift(); };
  const call = async (m, p, b) => (await worker.fetch(new Request('https://x' + p, { method: m, headers: { authorization: 'Bearer s', 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }), env, ctx)).json();
  const sends = [], robots = new Map(), biz = Object.fromEntries(db.prepare('SELECT id, company FROM senders').all().map(s => [s.id, s.company]));
  const problems = [], say = m => { if (problems.length < 40) problems.push(`${new Date(clock - 8 * H).toISOString().slice(5, 16)} ${m}`); };
  const outcome = () => { const x = R(); return x < 0.5 ? ['confirmed'] : x < 0.6 ? ['submitted', 'sent-no-confirmation'] : x < 0.72 ? ['manual', 'captcha'] : x < 0.82 ? ['failed', 'blocked-by-spam-check'] : x < 0.88 ? ['failed', 'site-blocked'] : x < 0.93 ? ['failed', 'no-form'] : x < 0.97 ? ['failed', 'gave-up-after-retries'] : ['failed', 'site-too-slow']; };
  // One robot per job, moved forward a minute at a time: starts its forms over the planned spread, each taking 1-2 minutes.
  async function robotStep(j) {
    let r = robots.get(j.id);
    if (!r) robots.set(j.id, r = { boot: clock + MIN, dies: R() < 0.06 ? 3 + Math.floor(R() * 5) : 0, left: null, busy: [], n: 0 });
    if (r.done || clock < r.boot) return;
    if (!r.left) {
      const s = await call('POST', `/api/runner/jobs/${j.id}/start`, {}); if (!s.proceed) { r.done = true; return; }
      const d = await call('GET', `/api/runner/jobs/${j.id}/outreach`); if (!d.items) { say(`run ${j.id}: no items (${d.error})`); r.done = true; return; }
      r.left = d.items; r.gap = d.spread_ms / Math.max(1, d.items.length); r.next = clock; r.beat = clock;
    }
    if (r.dies && r.n >= r.dies) { r.done = true; for (const b of r.busy) for (const x of sends) if (x.oid === b.i.oid) x.dead = true; return; }   // the machine went away: no goodbye
    if (clock - r.beat >= MIN) { r.beat = clock; if ((await call('POST', `/api/runner/jobs/${j.id}/heartbeat`)).status === 'cancelled') r.stop = true; }
    for (const b of r.busy.filter(b => b.at <= clock)) {
      const [status, reason] = b.out;
      const res = await call('POST', `/api/runner/jobs/${j.id}/outreach-result`, { oid: b.i.oid, status, reason }); if (res.stop) r.stop = true;
    }
    r.busy = r.busy.filter(b => b.at > clock);
    while (!r.stop && r.left.length && r.busy.length < 8 && r.next <= clock) {
      const i = r.left[0], st = await call('POST', `/api/runner/jobs/${j.id}/outreach-start`, { oid: i.oid });
      if (st.stop) { r.stop = true; break; }
      r.left.shift(); r.next += r.gap; r.n++;
      if (st.skip) continue;
      const out = outcome(); r.busy.push({ i, out, at: clock + MIN * (1 + Math.floor(R() * 2)) });
      if (['confirmed', 'submitted'].includes(out[0])) {
        const o = db.prepare('SELECT campaign_id, sender_id, lead_id, status, step, batch_id FROM outreach WHERE id = ?').get(i.oid); if (!o) { say('sent a form whose row is gone'); continue; }
        const c = db.prepare('SELECT * FROM campaigns WHERE id = ?').get(o.campaign_id), lead = db.prepare('SELECT status FROM leads WHERE id = ?').get(o.lead_id);
        const x = { t: clock, day: ptMidnight(new Date(clock)), cid: o.campaign_id, sender: o.sender_id, lead: o.lead_id, biz: biz[o.sender_id], oid: i.oid, step: o.step };
        const before = sends.find(s => s.lead === x.lead && s.biz === x.biz && (s.oid === x.oid ? s.step >= x.step : x.step === 1) && x.t - s.t < 7 * 864e5);
        if (before) { const o = db.prepare('SELECT status, reason FROM outreach WHERE id = ? AND lead_id = ? AND created_at < ?').get(before.oid, before.lead, before.t); say(`${x.biz} wrote twice to lead ${x.lead}: campaign ${before.cid} ${((x.t - before.t) / H).toFixed(1)} h before (now ${o ? `${o.status}/${o.reason}` : 'removed'}), then campaign ${x.cid}`); }
        if (lead.status === 3) say(`wrote to a do-not-contact lead ${x.lead}`);
        const h = (clock - x.day) / H; if (h < c.window_start || h > c.window_end) say(`campaign ${c.id} sent at ${h.toFixed(2)}, hours ${c.window_start}-${c.window_end}`);
        if (!c.weekdays.includes(String(new Date(clock - 8 * H).getUTCDay()))) say(`campaign ${c.id} sent on day ${new Date(clock - 8 * H).getUTCDay()}, days ${c.weekdays}`);
        const bt = db.prepare('SELECT held, start_at FROM campaign_batches WHERE id = ?').get(o.batch_id); if (bt && (bt.held || bt.start_at > clock)) say('sent a lead of a held batch');
        sends.push(x);
      }
    }
    if (!r.busy.length && (r.stop || !r.left.length)) { await call('POST', `/api/runner/jobs/${j.id}/finish`, { requeue: r.left.map(i => i.oid) }); r.done = true; }
  }
  async function run(minutes, each) {
    for (let m = 0; m < minutes; m++) {
      clock += MIN; const into = (clock - START) / MIN;
      if (into % 10 === 0) { await worker.scheduled({}, env, ctx); await flush(); }
      for (const j of db.prepare("SELECT id FROM searches WHERE kind = 'outreach' AND (status IN ('queued','running') OR (status = 'cancelled' AND finished_at > ?))").all(clock - 10 * MIN)) await robotStep(j);
      if (each) await each(into); await flush();
    }
  }
  const act = async f => { try { return await f(); } catch (e) { if (!e.status || e.status >= 500) say(`error: ${e.message}`); return null; } };
  const make = async (name, sids, extra = {}) => { const r = await (await saveCampaign(env, { name, senders: sids, subject: 'Hello', message: 'Hi there, a quick idea for your website and calls.', mode: 'auto', pace: 'spread', daily_limit: 60, window_start: 7, window_end: 19, weekdays: '0123456', ...extra })).json(); return r.campaign.id; };
  const check = () => {
    const per = {}; for (const s of sends) { per[`c${s.cid} ${s.day}`] = (per[`c${s.cid} ${s.day}`] || 0) + 1; per[`p${s.sender} ${s.day}`] = (per[`p${s.sender} ${s.day}`] || 0) + 1; }
    for (const [k, n] of Object.entries(per)) if (k[0] === 'p' && n > daily) say(`profile ${k} sent ${n} of ${daily}`);
    // Whatever the robot really sent must be on record as sent, never as "needs you".
    for (const s of sends.filter(s => clock - s.t > 30 * MIN)) { const o = db.prepare('SELECT status, reason, step FROM outreach WHERE id = ? AND lead_id = ? AND created_at < ?').get(s.oid, s.lead, s.t); if (o && !['sent', 'submitted'].includes(o.status) && !s.dead && o.step === s.step) say(`a sent form shows as ${o.status}/${o.reason}`); }
    const real = db.prepare('SELECT campaign_id c, status s, COUNT(*) n FROM outreach GROUP BY 1, 2').all(), saved = Object.fromEntries(db.prepare('SELECT * FROM outreach_counts').all().map(r => [`${r.campaign_id}/${r.k}`, r.n]));
    for (const r of real) if ((saved[`${r.c}/${r.s}`] || 0) !== r.n) say(`count of ${r.s} in campaign ${r.c}: shows ${saved[`${r.c}/${r.s}`]}, really ${r.n}`);
    const stuck = db.prepare("SELECT COUNT(*) n FROM outreach WHERE status = 'sending' AND updated_at < ?").get(clock - 100 * MIN).n; if (stuck) say(`${stuck} leads stuck in "sending"`);
  };
  return { db, env, R, sends, run, act, make, check, problems, per: () => { const o = {}; for (const s of sends) { const k = `${s.cid}/${Math.round((s.day - START) / 864e5)}`; o[k] = (o[k] || 0) + 1; } return o; }, clock: () => clock, end: () => { Date.now = RealNow; Math.random = rnd; } };
}
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

test('three campaigns, three calm days: each sends its daily limit, inside its hours, and nobody is written to twice', async () => {
  const w = await world(1);
  try {
    const a = await w.make('A', [1, 2, 3]), b = await w.make('B', [1, 2, 3], { daily_limit: 40 }), c = await w.make('C', [4, 5, 6], { daily_limit: 60, window_start: 9, window_end: 17 });
    await addLeads(w.env, a, { ids: range(1, 400) }); await addLeads(w.env, b, { ids: range(300, 700) }); await addLeads(w.env, c, { ids: range(1, 500) });
    for (const id of [a, b, c]) await setCampaignStatus(w.env, id, { status: 'active' });
    await w.run(3 * 1440); w.check();
    assert.deepEqual(w.problems, []); console.log('calm', JSON.stringify(w.per()));
    for (const [id, lim] of [[a, 60], [b, 40], [c, 60]]) for (const d of [0, 1, 2]) { const n = w.per()[`${id}/${d}`] || 0; assert.ok(n >= lim * 0.85 && n <= lim, `campaign ${id}, day ${d}: ${n} of ${lim}`); }
  } finally { w.end(); }
});

test('a big day: 1,700 and 600 a day at once, spread out, both reach their limit with a robot that fails half the time', async () => {
  const w = await world(5, { leads: 6000, profiles: 90 });
  try {
    const a = await w.make('Big', range(1, 45), { daily_limit: 1700 }), b = await w.make('Second', range(46, 90), { daily_limit: 600 });
    await (await import('../src/outreach.js')).saveOutreachSettings(w.env, { daily_cap: 5000 });
    await addLeads(w.env, a, { ids: range(1, 5000) }); await addLeads(w.env, b, { ids: range(1000, 5000) });
    for (const id of [a, b]) await setCampaignStatus(w.env, id, { status: 'active' });
    await w.run(1440); w.check(); console.log('big', JSON.stringify(w.per()), 'runs', w.db.prepare("SELECT COUNT(*) n, MAX(to_check) m FROM searches WHERE kind = 'outreach'").get());
    assert.deepEqual(w.problems, []);
    assert.ok(w.per()[`${a}/0`] >= 1530, `first: ${w.per()[`${a}/0`]} of 1700`); assert.ok(w.per()[`${b}/0`] >= 540, `second: ${w.per()[`${b}/0`]} of 600`);
  } finally { w.end(); }
});

for (const seed of (process.env.SEEDS || '11,12,13').split(',').map(Number)) test(`a messy week with a person in it (${seed})`, async () => {
  const w = await world(seed);
  try {
    const live = []; let nextLead = 1;
    const fresh = async () => { const biz = w.R() < 0.5 ? [1, 2, 3] : [4, 5, 6]; const from = 6 + Math.floor(w.R() * 6), id = await w.make(`C${live.length}`, biz, { pace: w.R() < 0.7 ? 'spread' : 'fast', daily_limit: 20 + Math.floor(w.R() * 60), window_start: from, window_end: from + 4 + Math.floor(w.R() * 9), weekdays: w.R() < 0.5 ? '0123456' : '1245' }); live.push(id);
      if (w.R() < 0.5) await w.act(() => saveSteps(w.env, id, { steps: [{ channel: 'form', delay_days: 1, subject: 'Again', message: 'Hi again, just following up on my note from the other day.' }] }));
      if (w.R() < 0.3) await w.act(() => addLeads(w.env, id, { ids: range(701, 760), batch: { held: true } })); await w.act(() => addLeads(w.env, id, { ids: range(nextLead, nextLead + 199) })); nextLead = (nextLead + 100) % 700; await w.act(() => setCampaignStatus(w.env, id, { status: 'active' })); };
    await fresh(); await fresh();
    await w.run(4 * 1440, async m => {
      if (w.R() > 1 / 90) return;   // about once every hour and a half, something changes
      const id = live[Math.floor(w.R() * live.length)], x = w.R(); if (!id) return fresh();
      if (x < 0.25) await w.act(() => setCampaignStatus(w.env, id, { status: 'paused' }));
      else if (x < 0.6) await w.act(() => setCampaignStatus(w.env, id, { status: 'active' }));
      else if (x < 0.75) await w.act(() => saveCampaign(w.env, { pace: w.R() < 0.5 ? 'fast' : 'spread', daily_limit: 20 + Math.floor(w.R() * 60) }, id));
      else if (x < 0.85) await w.act(() => removeItems(w.env, id, { ids: w.db.prepare("SELECT id FROM outreach WHERE campaign_id = ? AND status = 'manual' LIMIT 20").all(id).map(r => r.id) }));
      else if (x < 0.92 && live.length < 5) await fresh();
      else { const r = await w.act(() => deleteCampaign(w.env, id, { confirm: 'DELETE' })); if (r) live.splice(live.indexOf(id), 1); }
      for (const c of w.db.prepare("SELECT id, daily_limit FROM campaigns WHERE status = 'active'").all()) await w.act(() => getCampaign(w.env, c.id));
      if (m % 7 === 0) { const l = 1 + Math.floor(w.R() * 800); await w.act(async () => { w.db.prepare('UPDATE leads SET status = 3 WHERE id = ? AND status IN (0, 1)').run(l); }); }
    });
    w.check(); console.log(seed, JSON.stringify(w.per()));
    assert.deepEqual(w.problems, []);
  } finally { w.end(); }
});
