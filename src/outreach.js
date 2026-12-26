// Outreach: sender profiles, campaigns, the send queue, the manual queue and the runner endpoints for form sending.
import { isSocialHost } from '../public/shared/normalize.js';
import { SPRINT_SQL, readSprint } from './sprint.js';
import { normPhone, normEmail, senderErrors, parseEmailList } from '../public/shared/senders.js';
import { json, HttpError, reserveSeq, dispatch, ptMidnight, chunk, inList, LEAD_COLS } from './worker.js';

const now = () => Date.now();
import { cleanNames } from './names.js';
import { usageGuard, usageHold, resetLabel, stopPct } from './usage-guard.js';
import { TOOL_CAP, PROFILE_LIMIT, MAX_RUNNERS, LEASE_MS, profileCap, campaignCap, planRun, planFast, realSpeed, speedOf, commonOffset, byLocalTime, interleave, runnerSplit } from './pacing.js';
const TEST_MAX = 25;
const SENT = ['sent', 'submitted', 'sent_manual'];
const STATUSES = ['queued', 'sending', 'sent', 'submitted', 'manual', 'sent_manual', 'failed', 'skipped'];
const str = (v, n = 200) => String(v ?? '').trim().slice(0, n);
// Do not contact (3) and replied (4): sequences stop. Two small partial indexes (leads_dnc, leads_replied) list them
// without reading the whole leads table.
const STOP = '(SELECT id FROM leads WHERE status = 3 UNION ALL SELECT id FROM leads WHERE status = 4)';
const ptDay = t => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short' }).format(new Date(t)));
/** t plus n business days (Mon–Fri, Los Angeles), same time of day. */
const PT_HOUR = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23' });
const ptHour = (t) => +PT_HOUR.format(new Date(t));
/** n business days later, at the same Pacific clock time (a day is 23 or 25 hours across daylight-saving changes). */
export function addBizDays(t, n) {
  let d = t, left = Math.max(0, n); if (!left) return t;
  const h0 = ptHour(t);
  while (left > 0) {
    d += 864e5;
    const dh = ptHour(d) - h0; if (dh) d -= (dh > 12 ? dh - 24 : dh < -12 ? dh + 24 : dh) * 36e5;
    const w = ptDay(d); if (w !== 0 && w !== 6) left--;
  }
  return d;
}
/* Message variants: A is the campaign's own subject, message and sender; B to Z are extra versions of the first
   message, each with its own sender profile if you like. Unsent leads are spread evenly across the variants; a lead keeps its sender
   for its follow-ups. */
const VLETTERS = 'BCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');   // up to 26 versions of the first message
async function variantsOf(env, cid) { return (await env.DB.prepare('SELECT * FROM campaign_variants WHERE campaign_id = ? ORDER BY variant').bind(cid).all()).results; }
const variantOut = v => ({ variant: v.variant, subject: v.subject, message: v.message, sender_id: v.sender_id || null, msg_version: v.msg_version || 1 });
/** The campaign's sender profiles, first one first: its sender_id, then extra_senders. */
export function campSenders(c) {
  return [...new Set([c.sender_id, ...String(c.extra_senders || '').split(',').map(Number)].filter(x => Number.isInteger(x) && x > 0))];
}
/** Every variant of a campaign with the senders it sends as: [{ variant, senders, subject, message, version }]. A variant
 *  with its own sender profile uses that one; the others share the campaign's profiles. */
function variantList(c, vs) {
  const cs = campSenders(c), own = cs.length ? cs : [null];
  return [{ variant: 'A', senders: own, subject: c.subject, message: c.message, version: c.msg_version || 1 },
    ...vs.map(v => ({ variant: v.variant, senders: v.sender_id ? [v.sender_id] : own, subject: v.subject || c.subject, message: v.message, version: v.msg_version || 1 }))];
}
/** One group per variant and sender profile: [{ variant, sender_id, subject, message, version }]. A run gives each group an
 *  even share, so leads are split between a campaign's profiles as they're sent. */
function variantGroups(c, vs) {
  return variantList(c, vs).flatMap(({ senders, ...v }) => senders.map(sender_id => ({ ...v, sender_id })));
}
/** Every sender profile of the businesses this campaign writes as (its own profiles, and their colleagues at the same
 *  business). Your businesses are separate: one having contacted a lead never stops another. */
async function businessSenders(env, c, vs) {
  const own = [...new Set(variantGroups(c, vs).map(g => g.sender_id).filter(Boolean))];
  const rows = (await env.DB.prepare('SELECT id, business_id FROM senders').all()).results, of = r => r.business_id ?? 0;   // profiles without a business count as one
  const biz = new Set(rows.filter(r => own.includes(r.id)).map(of));
  return [...new Set([...own, ...rows.filter(r => biz.has(of(r))).map(r => r.id)])];
}
const UNSENT = "campaign_id = ? AND sent_at IS NULL AND step = 1 AND status IN ('queued','manual','failed','skipped')";
/**
 * Spread unsent leads across the variants (by row id, so it's even and stable) and set the sender each will go out as.
 * Only rows whose variant or sender actually changes are written: Cloudflare counts every row an UPDATE touches, even when
 * the value stays the same, and a manual campaign keeps all its leads unsent until you send them, so rewriting them all on
 * every save used up the daily write limit in minutes.
 */
export async function assignVariants(env, cid) {
  const c = await env.DB.prepare('SELECT * FROM campaigns WHERE id = ?').bind(cid).first(); if (!c) return;
  const g = variantList(c, await variantsOf(env, cid)), n = g.length;
  const pick = n === 1 ? 'NULL' : `CASE id % ${n} ${g.map((x, i) => `WHEN ${i} THEN '${x.variant}'`).join(' ')} END`;
  // A variant with several profiles spreads its rows between them ((id / n) counts that variant's rows one by one). Rows that
  // already go out as one of their variant's profiles are left alone, so adding a profile writes nothing: a run shares
  // waiting leads between the profiles as it sends them.
  const sid = x => (x == null ? 'NULL' : +x);
  const one = x => (x.senders.length === 1 ? sid(x.senders[0]) : `CASE (id / ${n}) % ${x.senders.length} ${x.senders.map((s2, i) => `WHEN ${i} THEN ${sid(s2)}`).join(' ')} END`);
  const ok = x => (x.senders[0] == null ? 'sender_id IS NULL' : `sender_id IN (${x.senders.map(sid).join(',')})`);
  const snd = `CASE COALESCE(variant, 'A') ${g.map(x => `WHEN '${x.variant}' THEN ${one(x)}`).join(' ')} ELSE ${one(g[0])} END`;
  const fine = `CASE COALESCE(variant, 'A') ${g.map(x => `WHEN '${x.variant}' THEN ${ok(x)}`).join(' ')} ELSE ${ok(g[0])} END`;
  await env.DB.batch([
    env.DB.prepare(`UPDATE outreach SET variant = ${pick} WHERE ${UNSENT} AND variant IS NOT ${pick}`).bind(cid),
    env.DB.prepare(`UPDATE outreach SET sender_id = ${snd} WHERE campaign_id = ? AND sent_at IS NULL AND status != 'sending' AND NOT COALESCE(${fine}, 0)`).bind(cid),
  ]);
}

async function stepsOf(env, cid) { return (await env.DB.prepare('SELECT * FROM campaign_steps WHERE campaign_id = ? ORDER BY step').bind(cid).all()).results; }
async function logEvent(env, o, kind, detail = null, at = now()) {
  await env.DB.prepare('INSERT INTO outreach_events (outreach_id, lead_id, campaign_id, step, kind, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(o.id, o.lead_id, o.campaign_id, o.step || 1, kind, detail ? String(detail).slice(0, 300) : null, at).run();
}
/** A step went out: log it, then schedule the next step (unless the lead replied or asked not to be contacted). */
async function afterSent(env, oid, kind, detail, at = now()) {
  const o = await env.DB.prepare('SELECT o.*, l.status AS lead_status FROM outreach o JOIN leads l ON l.id = o.lead_id WHERE o.id = ?').bind(oid).first();
  if (!o) return;
  await logEvent(env, o, kind, detail, at);
  const next = [3, 4].includes(o.lead_status) ? null : await env.DB.prepare('SELECT delay_days FROM campaign_steps WHERE campaign_id = ? AND step = ?').bind(o.campaign_id, (o.step || 1) + 1).first();
  if (next) await env.DB.prepare('UPDATE outreach SET step = step + 1, next_at = ?, prev_status = NULL WHERE id = ?').bind(addBizDays(at, next.delay_days), oid).run();
  else await env.DB.prepare('UPDATE outreach SET next_at = NULL, prev_status = NULL WHERE id = ?').bind(oid).run();
}
/** Stop every sequence for these leads (they replied, or asked not to be contacted). */
export async function stopSequences(env, leadIds, why) {
  for (const part of chunk(leadIds, 90)) {
    const L = inList(part.length);
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO outreach_events (outreach_id, lead_id, campaign_id, step, kind, detail, at) SELECT id, lead_id, campaign_id, step, 'stopped', ?, ? FROM outreach WHERE lead_id IN (${L}) AND (next_at IS NOT NULL OR (status = 'manual' AND step > 1))`).bind(why, now(), ...part),
      env.DB.prepare(`UPDATE outreach SET status = COALESCE(prev_status, 'sent'), reason = NULL, prev_status = NULL WHERE lead_id IN (${L}) AND status = 'manual' AND step > 1`).bind(...part),
      env.DB.prepare(`UPDATE outreach SET next_at = NULL WHERE lead_id IN (${L}) AND next_at IS NOT NULL`).bind(...part),
    ]);
  }
}

/* ------------------------------------------------------------------ overview */
export async function outreachOverview(env) {
  const today = ptMidnight();
  const [biz, snd, avs, cmp, cnt, todayQ, jobs, live, stp, sq, vr, spr] = await env.DB.batch([
    env.DB.prepare('SELECT id, name, position FROM businesses ORDER BY position, id'),
    env.DB.prepare('SELECT * FROM senders WHERE archived = 0 ORDER BY id'),
    env.DB.prepare('SELECT * FROM avatars ORDER BY business_id, position, id'),
    env.DB.prepare("SELECT * FROM campaigns WHERE status != 'archived' ORDER BY id DESC"),
    env.DB.prepare('SELECT campaign_id, k, n FROM outreach_counts WHERE n != 0'),
    // Per campaign, so each count reads only today's sends through the (campaign, sent time) index.
    env.DB.prepare(`SELECT c.id AS campaign_id, (SELECT COUNT(*) FROM outreach o WHERE o.campaign_id = c.id AND o.sent_at >= ? AND o.status IN ('sent','submitted','sent_manual')) AS n FROM campaigns c WHERE c.status != 'archived'`).bind(today),
    // The latest run of each campaign: one index lookup per campaign, not a pass over every run ever.
    env.DB.prepare("SELECT s.id, s.campaign_id, s.status, s.params, s.to_check, s.checked, s.created_at, s.started_at, s.finished_at, s.error, s.run_url FROM campaigns c JOIN searches s ON s.id = (SELECT MAX(x.id) FROM searches x WHERE x.campaign_id = c.id AND x.kind = 'outreach' AND x.to_check > 0) WHERE c.status != 'archived'"),
    env.DB.prepare(LIVE_SQL()),
    env.DB.prepare('SELECT * FROM campaign_steps ORDER BY campaign_id, step'),
    env.DB.prepare(SEQ_SQL('')),
    env.DB.prepare('SELECT * FROM campaign_variants ORDER BY campaign_id, variant'),
    env.DB.prepare(SPRINT_SQL),
  ]);
  const varBy = {}; for (const r of vr.results) (varBy[r.campaign_id] ||= []).push(r);
  const stepsBy = {}; for (const r of stp.results) (stepsBy[r.campaign_id] ||= []).push(r);
  const seqBy = Object.fromEntries(sq.results.map(r => [r.campaign_id, r]));
  const by = countsBy(cnt.results, seqBy);
  const td = Object.fromEntries(todayQ.results.map(r => [r.campaign_id, r.n]));
  const lvBy = Object.fromEntries(live.results.map(r => [r.campaign_id, r]));
  const jb = Object.fromEntries(jobs.results.map(j => [j.campaign_id, liveJob(jobOut(j), lvBy[j.campaign_id])]));
  // The Manual queue count comes from the per-status counts above (launched campaigns only), not a second pass over outreach.
  const manual = cmp.results.reduce((n, c) => n + (c.status === 'active' ? by[c.id]?.manual || 0 : 0), 0);
  return json({
    businesses: biz.results,
    senders: snd.results.map(senderOut),
    avatars: avs.results.map(avatarOut),
    // Results per variant (vstats) come with a single campaign's page, the only place they show.
    campaigns: cmp.results.map(c => campaignOut(c, by[c.id] || {}, td[c.id] || 0, jb[c.id] || null, stepsBy[c.id] || [], seqBy[c.id] || {}, varBy[c.id] || [], [])),
    manual,
    limits: await limitsSummary(env),
    sprint: readSprint(spr.results[0]),
    alerts: await healthAlerts(env, manual, { campaigns: cmp.results, counts: by }),
  });
}
/** outreach_counts rows (kept up to date by triggers) as { campaign: { status: n } }; '@next' goes to seq[campaign].sched. */
function countsBy(rows, seq = {}) {
  const by = {};
  for (const r of rows) {
    if (r.k === '@next') (seq[r.campaign_id] ||= { campaign_id: r.campaign_id }).sched = r.n;
    else (by[r.campaign_id] ||= {})[r.k] = r.n;
  }
  return by;
}
function jobOut(j) {
  let mode = 'send'; try { mode = JSON.parse(j.params).mode || 'send'; } catch { /* default */ }
  return { id: j.id, status: j.status, mode, total: j.to_check, done: j.checked, created_at: j.created_at, started_at: j.started_at, finished_at: j.finished_at, error: j.error, run_url: j.run_url };
}
// Runners sending for a campaign right now, counted from its oldest unfinished run on (so runners that finish early still count
// toward the total). Reads only unfinished runs through the status index, then that campaign's runs since.
const LIVE_SQL = (w = '') => `SELECT s.campaign_id, COUNT(*) AS runners, SUM(s.to_check) AS total, SUM(s.checked) AS done, SUM(s.status = 'running') AS running, SUM(s.status IN ('queued','running')) AS active
  FROM (SELECT campaign_id, MIN(id) AS lo FROM searches WHERE status IN ('queued','running') AND kind = 'outreach' AND NOT (status = 'queued' AND to_check = 0)${w} GROUP BY campaign_id) a
  JOIN searches s ON s.campaign_id = a.campaign_id AND s.kind = 'outreach' AND s.id >= a.lo AND NOT (s.status IN ('queued','cancelled') AND s.to_check = 0) GROUP BY s.campaign_id`;   // a job that never claimed anything isn't a runner
/** The campaign's latest run, or while several runners send together, all of them as one. */
function liveJob(j, lv) {
  if (!j || !lv || !lv.active) return j;
  return { ...j, status: lv.running ? 'running' : 'queued', total: lv.total, done: lv.done, runners: lv.runners, finished_at: null };
}
// Step types: the robot sends 'form'; the others become tasks in your Manual queue.
const CHANNELS = ['form', 'email', 'call', 'voicedrop', 'sms'];
const stepOut = s => ({ step: s.step, channel: s.channel, delay_days: s.delay_days, subject: s.subject, message: s.message });
const senderOut = s => ({ id: s.id, business_id: s.business_id || null, avatar_id: s.avatar_id || null, daily_max: profileCap(s.daily_max), label: s.label, first_name: s.first_name, last_name: s.last_name, email: s.email, phone: s.phone, company: s.company, website: s.website, address: s.address, city: s.city, state: s.state, zip: s.zip, country: s.country });
function campaignOut(c, counts = {}, today = 0, job = null, steps = [], seq = {}, variants = [], vstats = []) {
  const n = k => counts[k] || 0;
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return {
    id: c.id, name: c.name, sender_id: c.sender_id, senders: campSenders(c), subject: c.subject, message: c.message, file_template: c.file_template,
    daily_limit: c.daily_limit, window_start: c.window_start, window_end: c.window_end, weekdays: c.weekdays, status: c.status, mode: c.mode || 'auto', pace: c.pace === 'fast' ? 'fast' : 'spread', per_minute: speedOf(c.per_minute), start_at: c.start_at || null, msg_version: c.msg_version || 1,
    created_at: c.created_at, updated_at: c.updated_at, today, job,
    counts: { total, queued: n('queued'), sending: n('sending'), sent: n('sent'), submitted: n('submitted'), sent_manual: n('sent_manual'), manual: n('manual'), failed: n('failed'), skipped: n('skipped'), scheduled: seq.sched || 0, replied: seq.replied || 0, to_review: seq.to_review || 0 },
    steps: steps.map(stepOut),
    variants: variants.map(variantOut),
    // Results per variant: leads assigned, first messages sent, replies.
    vstats: Object.fromEntries(vstats.map(r => [r.v, { leads: r.leads, sent: r.sent || 0, replied: r.replied || 0 }])),
  };
}
const VSTATS = "SELECT o.campaign_id, COALESCE(o.variant, 'A') AS v, COUNT(*) AS leads, SUM(o.sent_at IS NOT NULL) AS sent, SUM(o.sent_at IS NOT NULL AND l.status = 4) AS replied FROM outreach o JOIN leads l ON l.id = o.lead_id WHERE o.campaign_id IN (SELECT campaign_id FROM campaign_variants)";
// Replies and test results to review, per campaign, each through its own small index (replied leads, unreviewed tests).
// CROSS JOIN keeps replied leads as the outer loop, so a campaign's count never walks all of its rows.
const SEQ_SQL = (w) => `SELECT campaign_id, SUM(k = 'r') AS replied, SUM(k = 'v') AS to_review FROM (
    SELECT o.campaign_id, 'r' AS k FROM leads l CROSS JOIN outreach o ON o.lead_id = l.id WHERE l.status = 4${w.replace('campaign_id', 'o.campaign_id')}
    UNION ALL SELECT campaign_id, 'v' FROM outreach WHERE shot_at IS NOT NULL AND review IS NULL${w}) GROUP BY campaign_id`;
/** full: with the results per variant, which read every lead of an A/B campaign. Only the page's first load asks for them. */
async function campaignById(env, id, full) {
  const today = ptMidnight();
  const [c, st, td, jb, stp, lv, sq, vr, vs] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM campaigns WHERE id = ?').bind(id),
    env.DB.prepare('SELECT campaign_id, k, n FROM outreach_counts WHERE campaign_id = ? AND n != 0').bind(id),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM outreach WHERE campaign_id = ? AND sent_at >= ? AND status IN ('sent','submitted','sent_manual')`).bind(id, today),
    env.DB.prepare("SELECT id, campaign_id, status, params, to_check, checked, created_at, started_at, finished_at, error, run_url FROM searches WHERE kind = 'outreach' AND campaign_id = ? AND to_check > 0 ORDER BY id DESC LIMIT 1").bind(id),
    env.DB.prepare('SELECT * FROM campaign_steps WHERE campaign_id = ? ORDER BY step').bind(id),
    env.DB.prepare(LIVE_SQL(' AND campaign_id = ?')).bind(id),
    env.DB.prepare(SEQ_SQL(' AND campaign_id = ?')).bind(id, id),
    env.DB.prepare('SELECT * FROM campaign_variants WHERE campaign_id = ? ORDER BY variant').bind(id),
    // Only A/B campaigns: without variants the subquery is NULL and no outreach row matches, so none is read.
    ...(full ? [env.DB.prepare(`${VSTATS} AND o.campaign_id = (SELECT campaign_id FROM campaign_variants WHERE campaign_id = ? LIMIT 1) GROUP BY v`).bind(id)] : []),
  ]);
  const row = c.results[0];
  if (!row) throw new HttpError(404, 'Campaign not found.');
  const seq = { [id]: sq.results[0] || {} }, counts = countsBy(st.results, seq)[id] || {};
  const out = campaignOut(row, counts, td.results[0].n, liveJob(jb.results[0] ? jobOut(jb.results[0]) : null, lv.results[0]), stp.results, seq[id], vr.results, vs?.results || []);
  return out;
}
export async function getCampaign(env, id, full = false) { return json({ campaign: await campaignById(env, id, full) }); }

/* ------------------------------------------------------------------ businesses: the brands you do outreach for */
/** A business id from a request: an existing business, or null for none. */
async function businessId(env, v) {
  const id = +v || null; if (!id) return null;
  if (!(await env.DB.prepare('SELECT 1 FROM businesses WHERE id = ?').bind(id).first())) throw new HttpError(400, 'That business no longer exists.');
  return id;
}
export async function saveBusiness(env, b, id) {
  const name = str(b.name, 60); if (!name) throw new HttpError(400, 'Give the business a name.');
  if (await env.DB.prepare('SELECT 1 FROM businesses WHERE lower(name) = lower(?) AND id != ?').bind(name, id || 0).first()) throw new HttpError(409, 'There is already a business with that name.');
  if (id) { if (!(await env.DB.prepare('UPDATE businesses SET name = ? WHERE id = ? RETURNING id').bind(name, id).first())) throw new HttpError(404, 'Business not found.'); }
  else id = (await env.DB.prepare('INSERT INTO businesses (name, position, created_at) VALUES (?, (SELECT COALESCE(MAX(position), 0) + 1 FROM businesses), ?) RETURNING id').bind(name, now()).first()).id;
  return json({ business: await env.DB.prepare('SELECT id, name, position FROM businesses WHERE id = ?').bind(id).first() });
}
/** The details profiles can share (phone, daily limit, company, website), checked: the columns and values to set. */
function sharedDetails(b) {
  const v = {};
  if (b.phone !== undefined) { const ph = normPhone(str(b.phone, 40)); if (ph.error) throw new HttpError(400, ph.error); v.phone = ph.value; }
  if (b.daily_max !== undefined) v.daily_max = +b.daily_max > 0 ? Math.min(1000, Math.floor(+b.daily_max)) : PROFILE_LIMIT;
  if (b.company !== undefined) v.company = str(b.company, 120);
  if (b.website !== undefined) v.website = str(b.website, 200);
  if (!Object.keys(v).length) throw new HttpError(400, 'Nothing to change.');
  return { v, set: Object.keys(v).map(k => `${k} = ?`).join(', '), vals: Object.values(v) };
}
/** Change the same details on every profile of a business at once. One write per profile. */
export async function editBusinessProfiles(env, id, b) {
  const d = sharedDetails(b);
  const r = await env.DB.prepare(`UPDATE senders SET ${d.set} WHERE business_id = ? AND archived = 0 RETURNING id`).bind(...d.vals, id).all();
  return json({ ok: true, updated: r.results.length });
}
/**
 * Add several people to one business at once (name, phone and email each). They take the business's shared details
 * (company, website, address, daily limit) from b.base. Every row is checked first: one bad row saves none, and the
 * message says which row, so nothing is half added.
 */
export async function addSenders(env, b) {
  const bid = await businessId(env, b.business_id);
  const base = b.base || {};
  const shared = { company: str(base.company, 120), website: str(base.website, 200), address: str(base.address, 200), city: str(base.city, 80), state: str(base.state, 40), zip: str(base.zip, 20), country: str(base.country, 60) || 'United States',
    daily_max: +base.daily_max > 0 ? Math.min(1000, Math.floor(+base.daily_max)) : PROFILE_LIMIT };
  const people = (Array.isArray(b.people) ? b.people : []).slice(0, 200).map(p => ({ first_name: str(p.first_name, 60), last_name: str(p.last_name, 60), email: str(p.email, 120), phone: str(p.phone, 40) }));
  if (!people.length) throw new HttpError(400, 'Add at least one person.');
  const seen = new Set();
  people.forEach((p, i) => {
    const e = senderErrors(p), msg = e.first_name || e.last_name || e.email || e.phone;
    if (msg) throw new HttpError(400, `Row ${i + 1}${p.first_name ? ` (${p.first_name})` : ''}: ${msg}`);
    p.email = normEmail(p.email).value; p.phone = normPhone(p.phone).value;
    const k = `${p.first_name} ${p.last_name} ${p.email}`.toLowerCase();
    if (seen.has(k)) throw new HttpError(400, `Row ${i + 1}: ${p.first_name} ${p.last_name} is in the list twice.`);
    seen.add(k);
  });
  const t = now(), cols = ['label', 'first_name', 'last_name', 'email', 'phone', ...Object.keys(shared), 'business_id', 'created_at'];
  const res = await env.DB.batch(people.map(p => env.DB.prepare(`INSERT INTO senders (${cols.join(', ')}) VALUES (${inList(cols.length)}) RETURNING *`)
    .bind(`${p.first_name} ${p.last_name}`, p.first_name, p.last_name, p.email, p.phone, ...Object.values(shared), bid, t)));
  return json({ senders: res.map(r => senderOut(r.results[0])) });
}
/** Many profiles at once: set their daily limit, change the details they share ('edit'), or remove them. Profiles an active campaign sends as are kept (and counted). */
export async function bulkSenders(env, b) {
  const ids = [...new Set((b.ids || []).map(Number).filter(x => Number.isInteger(x) && x > 0))].slice(0, 1000), list = JSON.stringify(ids);
  if (!ids.length) throw new HttpError(400, 'Select profiles first.');
  if (b.action === 'limit') {
    const n = +b.daily_max > 0 ? Math.min(1000, Math.floor(+b.daily_max)) : PROFILE_LIMIT;
    const r = await env.DB.prepare('UPDATE senders SET daily_max = ? WHERE archived = 0 AND id IN (SELECT value FROM json_each(?)) RETURNING id').bind(n, list).all();
    return json({ ok: true, updated: r.results.length });
  }
  if (b.action === 'edit') {   // only the profiles that differ are written
    const d = sharedDetails(b.set || {});
    const r = await env.DB.prepare(`UPDATE senders SET ${d.set} WHERE archived = 0 AND id IN (SELECT value FROM json_each(?)) AND (${Object.keys(d.v).map(k => `${k} IS NOT ?`).join(' OR ')}) RETURNING id`).bind(...d.vals, list, ...d.vals).all();
    return json({ ok: true, updated: r.results.length, set: d.v });
  }
  if (b.action === 'remove') {
    const r = await removeSenders(env, ids);
    return json({ ok: true, removed: r.removed.length, kept: r.kept.length });
  }
  throw new HttpError(400, 'Unknown action.');
}
/** Profiles that active campaigns send as (main profile, extra profiles or A/B variants): those can't be removed. */
async function busySenders(env) {
  const act = (await env.DB.prepare("SELECT id, name, sender_id, extra_senders FROM campaigns WHERE status = 'active'").all()).results;
  const vs = (await env.DB.prepare("SELECT campaign_id, sender_id FROM campaign_variants WHERE campaign_id IN (SELECT id FROM campaigns WHERE status = 'active')").all()).results;
  const busy = new Map();   // sender id -> names of the active campaigns using it
  const add = (sid, name) => { if (!busy.has(sid)) busy.set(sid, new Set()); busy.get(sid).add(name); };
  for (const c of act) for (const sid of campSenders(c)) add(sid, c.name);
  for (const v of vs) add(v.sender_id, act.find(c => c.id === v.campaign_id)?.name || 'a campaign');
  return busy;
}
/** Remove (archive) profiles. Ones an active campaign sends as are kept. Paused and draft campaigns stop using them as extra profiles. */
async function removeSenders(env, ids) {
  const busy = await busySenders(env);
  const go = ids.filter(id => !busy.has(id));
  if (go.length) {
    const gl = JSON.stringify(go);
    await env.DB.prepare('UPDATE senders SET archived = 1 WHERE id IN (SELECT value FROM json_each(?))').bind(gl).run();
    // Paused and draft campaigns stop sending as them too (their main profile stays for history, like a single delete).
    for (const c of (await env.DB.prepare("SELECT id, sender_id, extra_senders FROM campaigns WHERE status != 'active' AND extra_senders IS NOT NULL").all()).results) {
      const keep = (c.extra_senders || '').split(',').filter(x => x && !go.includes(+x)).join(',') || null;
      if (keep !== c.extra_senders) await env.DB.prepare('UPDATE campaigns SET extra_senders = ? WHERE id = ?').bind(keep, c.id).run();
    }
  }
  return { removed: go, kept: ids.filter(id => busy.has(id)) };
}
/** Delete a business. Its Playbook notes and folders move to General, or are deleted with opts.notes = 'delete'.
 *  Its sender profiles are removed with it only when opts.profiles = 'remove', and never while an active campaign sends as one. */
export async function deleteBusiness(env, id, opts = {}) {
  if (!(await env.DB.prepare('SELECT 1 FROM businesses WHERE id = ?').bind(id).first())) throw new HttpError(404, 'Business not found.');
  const profs = (await env.DB.prepare('SELECT id FROM senders WHERE business_id = ? AND archived = 0').bind(id).all()).results.map(r => r.id);
  if (profs.length) {
    if (opts.profiles !== 'remove') throw new HttpError(409, `It still has ${profs.length} sender profile${profs.length === 1 ? '' : 's'}. Remove them with it, or move them first.`);
    const busy = await busySenders(env), using = new Set(profs.flatMap(p => [...(busy.get(p) || [])]));
    if (using.size) throw new HttpError(409, `Active campaigns send as its profiles: ${[...using].slice(0, 3).join(', ')}${using.size > 3 ? ` and ${using.size - 3} more` : ''}. Pause them first.`);
    await removeSenders(env, profs);
  }
  await env.DB.batch([
    opts.notes === 'delete' ? env.DB.prepare('DELETE FROM notes WHERE business_id = ?').bind(id) : env.DB.prepare('UPDATE notes SET business_id = NULL WHERE business_id = ?').bind(id),
    env.DB.prepare('UPDATE senders SET avatar_id = NULL WHERE avatar_id IN (SELECT id FROM avatars WHERE business_id = ?)').bind(id),
    env.DB.prepare('DELETE FROM avatars WHERE business_id = ?').bind(id),
    env.DB.prepare('DELETE FROM businesses WHERE id = ?').bind(id),
  ]);
  return json({ ok: true, profiles: profs.length });
}

/* ------------------------------------------------------------------ avatars: a person a business sends as, with several emails */
// Each email of an avatar is its own sender profile (its own daily limit and its own name, like Dave Miller or David
// Lee), so sending works the same. The avatar groups them under one name; an email added without a name gets the
// avatar's first and last name.
const avatarOut = a => ({ id: a.id, business_id: a.business_id || null, first_name: a.first_name, last_name: a.last_name, position: a.position || 0 });
const MAX_AVATAR_EMAILS = 500;
/** Emails, each with an optional full name ("email, First Last"), from a list or pasted text. A bad line stops the
 *  whole save and is named. Returns [{ email, first_name, last_name }]. */
export function avatarEmails(raw) {
  const { entries, errors } = parseEmailList(raw);
  if (errors.length) throw new HttpError(400, `Line ${errors[0].at} (${errors[0].raw.slice(0, 120)}): ${errors[0].error}`);
  if (entries.length > MAX_AVATAR_EMAILS) throw new HttpError(400, `That's ${entries.length} emails. Add up to ${MAX_AVATAR_EMAILS} at a time.`);
  return entries;
}
/**
 * Make an avatar, or rename one, and give it emails. b: { business_id (new only), first_name, last_name (optional),
 * emails, phone }. An email that's already a profile of this business joins the avatar (taking the name given with it,
 * else the avatar's first name, keeping its own last name); any other email becomes a new profile named as given, else
 * with the avatar's name, and the business's details (company, website, address, phone, daily limit), copied from the
 * avatar's own profiles first, else from one in no avatar. Everything is checked before anything is written.
 */
export async function saveAvatar(env, b, id) {
  const first_name = str(b.first_name, 60), last_name = str(b.last_name, 60);
  const ne = senderErrors({ first_name, last_name: last_name || '-', email: 'x@example.com', phone: '(512) 555-0142' });
  if (ne.first_name) throw new HttpError(400, ne.first_name);
  const cur = id ? await env.DB.prepare('SELECT * FROM avatars WHERE id = ?').bind(id).first() : null;
  if (id && !cur) throw new HttpError(404, 'Person not found.');
  const bid = cur ? cur.business_id : await businessId(env, b.business_id);
  if (!bid) throw new HttpError(400, 'Pick the business this person sends for.');
  if (await env.DB.prepare('SELECT 1 FROM avatars WHERE business_id = ? AND lower(first_name) = lower(?) AND lower(last_name) = lower(?) AND id != ?').bind(bid, first_name, last_name, id || 0).first())
    throw new HttpError(409, `This business already has a person called ${`${first_name} ${last_name}`.trim()}.`);
  const list = avatarEmails(b.emails);
  if (!cur && !list.length) throw new HttpError(400, 'Add at least one email for this person.');
  const [profs, avs] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM senders WHERE business_id = ? AND archived = 0 ORDER BY id').bind(bid),
    env.DB.prepare('SELECT id, first_name, last_name FROM avatars WHERE business_id = ?').bind(bid),
  ]);
  const byEmail = new Map(profs.results.map(p => [String(p.email).toLowerCase(), p]));
  const avName = aid => { const a = avs.results.find(x => x.id === aid); return a ? `${a.first_name} ${a.last_name}`.trim() : 'another person'; };
  const join = [], add = [];
  for (const e of list) {
    const p = byEmail.get(e.email);
    if (!p) {
      if (!e.first_name && !last_name) throw new HttpError(400, `${e.email} has no name. Give the person a last name, or put a full name after the email.`);
      add.push([e.email, e.first_name || first_name, e.last_name || last_name]);
    } else if (p.avatar_id && p.avatar_id !== id && avs.results.some(x => x.id === p.avatar_id)) throw new HttpError(409, `${e.email} already belongs to ${avName(p.avatar_id)}. Remove it there first.`);
    else if (p.avatar_id !== id || !id || e.first_name) join.push([p.id, e.first_name || first_name, e.last_name || p.last_name]);
  }
  // New emails copy the business details of a profile like them: the avatar's own, one joining it, one in no avatar.
  const joinIds = join.map(x => x[0]);
  const tpl = (cur && profs.results.find(p => p.avatar_id === cur.id)) || profs.results.find(p => joinIds.includes(p.id)) || profs.results.find(p => !p.avatar_id) || profs.results[0] || {};
  let phone = tpl.phone || '';
  if (str(b.phone, 40)) { const r = normPhone(str(b.phone, 40)); if (r.error) throw new HttpError(400, r.error); phone = r.value; }
  if (add.length && normPhone(phone).error) throw new HttpError(400, 'Add a phone number for the new emails. Forms require one.');
  if (add.length) phone = normPhone(phone).value;
  const t = now(), nm = `${first_name} ${last_name}`.trim();
  const dupe = e => { if (/UNIQUE/i.test(String(e?.message))) throw new HttpError(409, `This business already has a person called ${nm}.`); throw e; };
  let aid = id;
  if (!cur) {
    try { aid = (await env.DB.prepare('INSERT INTO avatars (business_id, first_name, last_name, position, created_at) VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM avatars WHERE business_id = ?), ?) RETURNING id').bind(bid, first_name, last_name, bid, t).first()).id; }
    catch (e) { dupe(e); }
  }
  const ss = [];
  // A profile's label follows its name unless it was given a label of its own.
  const relabel = (f, l) => `label = CASE WHEN label = '' OR label = first_name || ' ' || last_name THEN ${f} || ' ' || ${l} ELSE label END`;
  if (cur && (cur.first_name !== first_name || cur.last_name !== last_name)) {
    ss.push(env.DB.prepare('UPDATE avatars SET first_name = ?, last_name = ? WHERE id = ?').bind(first_name, last_name, aid));
    // Its emails that use the old first name take the new one; a last name changes where it was the avatar's (Dave stays Dave).
    const F = 'CASE WHEN first_name = ?1 THEN ?2 ELSE first_name END', L = "CASE WHEN ?3 != '' AND ?4 != '' AND last_name = ?3 THEN ?4 ELSE last_name END";
    ss.push(env.DB.prepare(`UPDATE senders SET ${relabel(F, L)}, first_name = ${F}, last_name = ${L} WHERE avatar_id = ?5 AND archived = 0`).bind(cur.first_name, first_name, cur.last_name, last_name, aid));
  }
  // Joining and new emails, each in one statement however many there are.
  const J = "(SELECT json_extract(value, '$[%]') FROM json_each(?1) WHERE json_extract(value, '$[0]') = senders.id)";
  if (join.length) ss.push(env.DB.prepare(`UPDATE senders SET ${relabel(J.replace('%', 1), J.replace('%', 2))}, avatar_id = ?2, first_name = ${J.replace('%', 1)}, last_name = ${J.replace('%', 2)} WHERE archived = 0 AND id IN (SELECT json_extract(value, '$[0]') FROM json_each(?1))`).bind(JSON.stringify(join), aid));
  if (add.length) ss.push(env.DB.prepare(`INSERT INTO senders (label, first_name, last_name, email, phone, company, website, address, city, state, zip, country, business_id, daily_max, avatar_id, created_at)
    SELECT json_extract(value, '$[1]') || ' ' || json_extract(value, '$[2]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[0]'), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM json_each(?) ORDER BY key`)
    .bind(phone, tpl.company || '', tpl.website || '', tpl.address || '', tpl.city || '', tpl.state || '', tpl.zip || '', tpl.country || 'United States', bid, profileCap(tpl.daily_max), aid, t, JSON.stringify(add)));
  try { if (ss.length) await env.DB.batch(ss); }
  catch (e) { if (!cur) await env.DB.prepare('DELETE FROM avatars WHERE id = ?').bind(aid).run(); dupe(e); }
  return json({ avatar: avatarOut(await env.DB.prepare('SELECT * FROM avatars WHERE id = ?').bind(aid).first()), added: add.length, joined: join.length });
}
/** Delete an avatar. Its emails stay as profiles of the business (with the same name), or are removed with it when
 *  opts.profiles = 'remove', which waits while an active campaign sends as one of them. */
export async function deleteAvatar(env, id, opts = {}) {
  if (!(await env.DB.prepare('SELECT 1 FROM avatars WHERE id = ?').bind(id).first())) throw new HttpError(404, 'Person not found.');
  const profs = (await env.DB.prepare('SELECT id FROM senders WHERE avatar_id = ? AND archived = 0').bind(id).all()).results.map(r => r.id);
  if (opts.profiles === 'remove' && profs.length) {
    const busy = await busySenders(env), using = new Set(profs.flatMap(p => [...(busy.get(p) || [])]));
    if (using.size) throw new HttpError(409, `Active campaigns send as its emails: ${[...using].slice(0, 3).join(', ')}${using.size > 3 ? ` and ${using.size - 3} more` : ''}. Pause them first, or keep its emails.`);
    await removeSenders(env, profs);
  }
  await env.DB.batch([
    env.DB.prepare('UPDATE senders SET avatar_id = NULL WHERE avatar_id = ?').bind(id),   // removed ones too, so a reused id finds none
    env.DB.prepare('DELETE FROM avatars WHERE id = ?').bind(id),
  ]);
  return json({ ok: true, profiles: profs.length });
}

/* ------------------------------------------------------------------ senders */
export async function saveSender(env, b, id) {
  const v = {
    label: str(b.label, 60), first_name: str(b.first_name, 60), last_name: str(b.last_name, 60), email: str(b.email, 120), phone: str(b.phone, 40),
    company: str(b.company, 120), website: str(b.website, 200), address: str(b.address, 200), city: str(b.city, 80), state: str(b.state, 40), zip: str(b.zip, 20), country: str(b.country, 60) || 'United States',
    business_id: await businessId(env, b.business_id),
    daily_max: +b.daily_max > 0 ? Math.min(1000, Math.floor(+b.daily_max)) : PROFILE_LIMIT,
  };
  // A profile can be one of an avatar's emails. An avatar belongs to one business: a profile moved to another business
  // leaves its avatar (unless the request picks one there). Its name stays its own.
  const ask = b.avatar_id !== undefined ? +b.avatar_id || null : null;
  const keep = b.avatar_id === undefined && id ? (await env.DB.prepare('SELECT avatar_id FROM senders WHERE id = ?').bind(id).first())?.avatar_id || null : null;
  let av = ask || keep ? await env.DB.prepare('SELECT * FROM avatars WHERE id = ?').bind(ask || keep).first() : null;
  if (ask && !av) throw new HttpError(400, 'That person no longer exists.');
  if (av && av.business_id !== v.business_id) { if (ask) throw new HttpError(400, 'That person belongs to another business.'); av = null; }
  v.avatar_id = av ? av.id : null;
  // Checked the same way as in the app; phone and email are saved in one clean format.
  const e = senderErrors(v);
  if (Object.keys(e).length) throw new HttpError(400, e.first_name || e.last_name || e.email || e.phone);
  v.email = normEmail(v.email).value; v.phone = normPhone(v.phone).value;
  v.label ||= `${v.first_name} ${v.last_name}`;
  const cols = Object.keys(v);
  if (id) await env.DB.prepare(`UPDATE senders SET ${cols.map(c => c + ' = ?').join(', ')} WHERE id = ?`).bind(...Object.values(v), id).run();
  else id = (await env.DB.prepare(`INSERT INTO senders (${cols.join(', ')}, created_at) VALUES (${inList(cols.length)}, ?) RETURNING id`).bind(...Object.values(v), now()).first()).id;
  return json({ sender: senderOut(await env.DB.prepare('SELECT * FROM senders WHERE id = ?').bind(id).first()) });
}
export async function archiveSender(env, id) {
  const used = await env.DB.prepare("SELECT COUNT(*) AS n FROM campaigns WHERE status = 'active' AND (sender_id = ? OR ',' || extra_senders || ',' LIKE '%,' || ? || ',%' OR id IN (SELECT campaign_id FROM campaign_variants WHERE sender_id = ?))").bind(id, String(id), id).first();
  if (used.n) throw new HttpError(409, 'An active campaign sends as this profile (in its message or one of its variants). Pause the campaign or pick another profile first.');
  await env.DB.batch([
    env.DB.prepare('UPDATE senders SET archived = 1 WHERE id = ?').bind(id),
    // Paused and draft campaigns stop sending as it too.
    env.DB.prepare("UPDATE campaigns SET extra_senders = NULLIF(TRIM(REPLACE(',' || extra_senders || ',', ',' || ? || ',', ','), ','), '') WHERE ',' || extra_senders || ',' LIKE '%,' || ? || ',%'").bind(String(id), String(id)),
  ]);
  return json({ ok: true });
}

/* ------------------------------------------------------------------ campaigns */
const TEMPLATES = ['plain', 'none'];   // the file for forms that require one: a plain document (default) or none (off)
export async function saveCampaign(env, b, id) {
  const cur = id ? await env.DB.prepare('SELECT * FROM campaigns WHERE id = ?').bind(id).first() : null;
  if (id && !cur) throw new HttpError(404, 'Campaign not found.');
  const v = {
    name: b.name !== undefined ? str(b.name, 80) : cur?.name, sender_id: b.sender_id !== undefined ? (+b.sender_id || null) : cur?.sender_id ?? null,
    subject: b.subject !== undefined ? str(b.subject, 200) : cur?.subject ?? '', message: b.message !== undefined ? String(b.message ?? '').slice(0, 5000) : cur?.message ?? '',
    file_template: TEMPLATES.includes(b.file_template) ? b.file_template : TEMPLATES.includes(cur?.file_template) ? cur.file_template : 'plain',
    mode: ['auto', 'manual'].includes(b.mode) ? b.mode : cur?.mode || 'auto',
    pace: ['fast', 'spread'].includes(b.pace) ? b.pace : cur?.pace || 'spread',   // spread (default): evenly through the sending hours; fast: one after another at the campaign's own speed
    per_minute: b.per_minute !== undefined ? speedOf(b.per_minute) : cur?.per_minute ?? null,
    daily_limit: b.daily_limit !== undefined ? (+b.daily_limit > 0 ? Math.min(10000, Math.floor(+b.daily_limit)) : 0) : cur?.daily_limit ?? 0,   // 0 = automatic (its profiles' total)
    window_start: b.window_start !== undefined ? Math.max(0, Math.min(23, Math.floor(+b.window_start))) : cur?.window_start ?? 8,
    window_end: b.window_end !== undefined ? Math.max(1, Math.min(24, Math.floor(+b.window_end))) : cur?.window_end ?? 18,
    weekdays: b.weekdays !== undefined ? [...new Set(String(b.weekdays).replace(/[^0-6]/g, ''))].sort().join('') : cur?.weekdays ?? '12345',
    extra_senders: cur?.extra_senders ?? null,
  };
  // senders: every profile the campaign sends as, the first one first (sender_id alone still sets just the first).
  if (Array.isArray(b.senders)) {
    const ss = [...new Set(b.senders.map(Number).filter(x => Number.isInteger(x) && x > 0))].slice(0, 200);
    v.sender_id = ss[0] || null; v.extra_senders = ss.slice(1).join(',') || null;
    if (ss.length) {
      const ok = (await env.DB.prepare('SELECT id FROM senders WHERE archived = 0 AND id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ss)).all()).results.map(r => r.id);
      if (ss.some(x => !ok.includes(x))) throw new HttpError(400, 'One of the sender profiles no longer exists.');
    }
  } else if (v.extra_senders && v.sender_id) v.extra_senders = campSenders(v).filter(x => x !== v.sender_id).join(',') || null;
  if (!v.name) throw new HttpError(400, 'Give the campaign a name.');
  if (v.window_end <= v.window_start) throw new HttpError(400, 'The sending window must end after it starts.');
  if (!v.weekdays) throw new HttpError(400, 'Pick at least one sending day.');
  if (v.sender_id && !(await env.DB.prepare('SELECT id FROM senders WHERE id = ? AND archived = 0').bind(v.sender_id).first())) throw new HttpError(400, 'That sender profile no longer exists.');
  if (cur?.status === 'active') checkReady(v, await variantsOf(env, id));
  if (cur && (v.subject !== cur.subject || v.message !== cur.message)) v.msg_version = (cur.msg_version || 1) + 1;
  // New sending settings: forget when the old ones had planned the next run (a run being started right now keeps its lock).
  const replan = cur && ['pace', 'per_minute', 'daily_limit', 'window_start', 'window_end', 'weekdays', 'sender_id', 'extra_senders'].some(k => (v[k] ?? null) !== (cur[k] ?? null));
  const cols = Object.keys(v);
  if (id) await env.DB.prepare(`UPDATE campaigns SET ${cols.map(c => c + ' = ?').join(', ')}${replan ? `, next_send_at = CASE WHEN next_send_at > ${now() + LEASE_MS} THEN NULL ELSE next_send_at END` : ''}, updated_at = ? WHERE id = ?`).bind(...Object.values(v), now(), id).run();
  else id = (await env.DB.prepare(`INSERT INTO campaigns (${cols.join(', ')}, created_at, updated_at) VALUES (${inList(cols.length)}, ?, ?) RETURNING id`).bind(...Object.values(v), now(), now()).first()).id;
  // Only a new campaign or a new sender profile changes who its leads go out as (message and settings edits don't).
  if (!cur || v.sender_id !== cur.sender_id || v.extra_senders !== (cur.extra_senders ?? null)) await assignVariants(env, id);
  // Switching mode moves waiting leads: manual → all to the manual queue; auto → back to the robot's queue.
  if (cur && v.mode !== (cur.mode || 'auto')) {
    const t = now();
    if (v.mode === 'manual') await env.DB.batch([
      env.DB.prepare("UPDATE searches SET status = 'cancelled', finished_at = ? WHERE kind = 'outreach' AND campaign_id = ? AND status IN ('queued','running')").bind(t, id),
      env.DB.prepare("UPDATE outreach SET status = 'manual', reason = 'manual', updated_at = ? WHERE campaign_id = ? AND status = 'queued'").bind(t, id),
      env.DB.prepare("UPDATE outreach SET reason = 'manual', updated_at = ? WHERE campaign_id = ? AND status = 'manual' AND reason = 'captcha' AND step = 1").bind(t, id),
    ]);
    // Back to automatic: the robot takes them, except forms already known to have a CAPTCHA (they stay with you).
    else await env.DB.prepare("UPDATE outreach SET status = CASE WHEN (SELECT form_status FROM leads WHERE id = outreach.lead_id) = 1 THEN 'manual' ELSE 'queued' END, reason = CASE WHEN (SELECT form_status FROM leads WHERE id = outreach.lead_id) = 1 THEN 'captcha' ELSE NULL END, updated_at = ? WHERE campaign_id = ? AND status = 'manual' AND reason = 'manual'").bind(t, id).run();
  }
  return getCampaign(env, id);
}
/** Replace the follow-up steps (2 and 3). Leads that already finished get the new step scheduled. */
export async function saveSteps(env, id, b) {
  const c = await env.DB.prepare('SELECT * FROM campaigns WHERE id = ?').bind(id).first();
  if (!c) throw new HttpError(404, 'Campaign not found.');
  const steps = (Array.isArray(b.steps) ? b.steps : []).slice(0, 2).map((x, i) => ({
    step: i + 2, channel: CHANNELS.includes(x.channel) ? x.channel : 'form', delay_days: Math.max(1, Math.min(30, Math.floor(+x.delay_days || 3))),
    subject: str(x.subject, 200), message: String(x.message ?? '').slice(0, 5000),
  }));
  const old = await stepsOf(env, id), oldMax = 1 + old.length, newMax = 1 + steps.length, t = now();
  const stmts = [env.DB.prepare('DELETE FROM campaign_steps WHERE campaign_id = ?').bind(id),
    ...steps.map(x => env.DB.prepare('INSERT INTO campaign_steps (campaign_id, step, channel, delay_days, subject, message) VALUES (?, ?, ?, ?, ?, ?)').bind(id, x.step, x.channel, x.delay_days, x.subject, x.message))];
  // Removed steps: cancel what was scheduled for them.
  if (newMax < oldMax) stmts.push(
    env.DB.prepare('UPDATE outreach SET next_at = NULL, step = ? WHERE campaign_id = ? AND step > ? AND next_at IS NOT NULL').bind(newMax, id, newMax),
    env.DB.prepare("UPDATE outreach SET status = COALESCE(prev_status, 'sent'), reason = NULL, step = ? WHERE campaign_id = ? AND step > ? AND status = 'manual'").bind(newMax, id, newMax));
  // Added steps: leads that finished the old last step get the next one (roughly business days, never in the past).
  if (newMax > oldMax) { const nx = steps.find(x => x.step === oldMax + 1); stmts.push(env.DB.prepare(`UPDATE outreach SET step = step + 1, next_at = MAX(?, COALESCE(sent_at, ?) + ?) WHERE campaign_id = ? AND step = ? AND next_at IS NULL AND status IN ('sent','submitted','sent_manual') AND lead_id NOT IN ${STOP}`).bind(t + 6e5, t, Math.round(nx.delay_days * 864e5 * 7 / 5), id, oldMax)); }
  await env.DB.batch(stmts);
  return getCampaign(env, id);
}
/** The campaign's main sender profile must still exist (removed profiles stay in the database for history only). */
async function assertSender(env, c) {
  if (c.sender_id && !(await env.DB.prepare('SELECT 1 FROM senders WHERE id = ? AND archived = 0').bind(c.sender_id).first())) throw new HttpError(409, 'This campaign’s sender profile was removed. Pick a profile in Settings first.');
}
function checkReady(c, vs = []) {
  if (!c.sender_id) throw new HttpError(400, 'Pick a sender profile first. Forms need your name, email and phone.');
  if (!str(c.subject)) throw new HttpError(400, 'Write a subject line first.');
  if (str(c.message, 5000).length < 20) throw new HttpError(400, 'Write the message first.');
  for (const v of vs) if (str(v.message, 5000).length < 20) throw new HttpError(400, `Write the message for variant ${v.variant}, or remove that variant.`);
}
/** Replace the extra variants (B to Z). Letters stay with their variant; a new one takes the first letter this campaign
 *  has never used, so its results never mix with an old variant's sends (a letter is reused only once all 25 are taken). */
export async function saveVariants(env, id, b) {
  const c = await env.DB.prepare('SELECT * FROM campaigns WHERE id = ?').bind(id).first();
  if (!c || c.status === 'archived') throw new HttpError(404, 'Campaign not found.');
  const old = await variantsOf(env, id), oldBy = Object.fromEntries(old.map(v => [v.variant, v]));
  const inList_ = (Array.isArray(b.variants) ? b.variants : []).slice(0, VLETTERS.length);
  const keep = x => VLETTERS.includes(x.variant) && oldBy[x.variant];
  const used = new Set(inList_.filter(keep).map(x => x.variant));
  const hist = Object.fromEntries((await env.DB.prepare('SELECT variant, MAX(version) AS v FROM variant_messages WHERE campaign_id = ? GROUP BY variant').bind(id).all()).results.map(r => [r.variant, r.v]));
  const unusedFree = VLETTERS.filter(l => !used.has(l) && !oldBy[l] && !(l in hist)), free = [...unusedFree, ...VLETTERS.filter(l => !used.has(l) && !unusedFree.includes(l))];
  const next = inList_.map(x => ({
    variant: keep(x) && used.delete(x.variant) ? x.variant : free.shift(),
    subject: str(x.subject, 200), message: String(x.message ?? '').slice(0, 5000), sender_id: +x.sender_id || null,
  }));
  if (new Set(next.map(v => v.variant)).size !== next.length) throw new HttpError(400, 'Two variants share a letter.');
  const sids = [...new Set(next.map(v => v.sender_id).filter(Boolean))];
  if (sids.length) {
    const ok = (await env.DB.prepare('SELECT id FROM senders WHERE archived = 0 AND id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(sids)).all()).results.map(r => r.id);
    if (sids.some(x => !ok.includes(x))) throw new HttpError(400, 'One of the sender profiles no longer exists.');
  }
  if (c.status === 'active') checkReady(c, next);
  const stmts = old.filter(v => !next.some(x => x.variant === v.variant)).map(v => env.DB.prepare('DELETE FROM campaign_variants WHERE campaign_id = ? AND variant = ?').bind(id, v.variant));
  for (const v of next) {
    const o = oldBy[v.variant];
    if (o) stmts.push(env.DB.prepare('UPDATE campaign_variants SET subject = ?, message = ?, sender_id = ?, msg_version = ? WHERE campaign_id = ? AND variant = ?')
      .bind(v.subject, v.message, v.sender_id, (o.msg_version || 1) + (o.subject !== v.subject || o.message !== v.message ? 1 : 0), id, v.variant));
    // A reused letter continues its version numbers, so the history of what went out under it stays right.
    else stmts.push(env.DB.prepare('INSERT INTO campaign_variants (campaign_id, variant, subject, message, sender_id, msg_version) VALUES (?, ?, ?, ?, ?, ?)').bind(id, v.variant, v.subject, v.message, v.sender_id, (hist[v.variant] || 0) + 1));
  }
  if (stmts.length) await env.DB.batch(stmts);
  await env.DB.prepare('UPDATE campaigns SET updated_at = ? WHERE id = ?').bind(now(), id).run();
  await assignVariants(env, id);
  return getCampaign(env, id);
}
export async function setCampaignStatus(env, id, b) {
  const c = await env.DB.prepare('SELECT * FROM campaigns WHERE id = ?').bind(id).first();
  if (!c) throw new HttpError(404, 'Campaign not found.');
  const status = ['active', 'paused', 'archived'].includes(b.status) ? b.status : null;
  if (!status) throw new HttpError(400, 'Unknown status.');
  if (status === 'active') checkReady(c, await variantsOf(env, id));
  if (status === 'active') await assertSender(env, c);
  let startAt = null;
  if (status === 'active' && b.start_at) { startAt = Math.floor(+b.start_at); if (!(startAt > now() - 60e3) || startAt > now() + 366 * 864e5) throw new HttpError(400, 'Pick a start time in the future.'); }
  await env.DB.prepare('UPDATE campaigns SET status = ?, start_at = ?, updated_at = ? WHERE id = ?').bind(status, status === 'active' ? startAt : c.start_at, now(), id).run();
  if (status !== 'paused') await env.DB.prepare('DELETE FROM meta WHERE k = ?').bind('autopause:' + id).run();
  // As fast as possible never waits for a slot planned while it was spread out (a run being started right now keeps its lock).
  if (status === 'active' && c.pace === 'fast' && c.next_send_at > now() + LEASE_MS) await env.DB.prepare('UPDATE campaigns SET next_send_at = NULL WHERE id = ? AND next_send_at > ?').bind(id, now() + LEASE_MS).run();
  c.start_at = startAt;
  if (status !== 'active') await env.DB.prepare("UPDATE searches SET status = 'cancelled', finished_at = ? WHERE kind = 'outreach' AND campaign_id = ? AND status IN ('queued','running')").bind(now(), id).run();
  if (status !== 'active') return getCampaign(env, id);
  const e = await tickCampaign(env, { ...(await env.DB.prepare('SELECT * FROM campaigns WHERE id = ?').bind(id).first()), status }); if (e) throw new HttpError(502, e);
  return json({ campaign: await campaignById(env, id), hold: (await usageHold(env)).hold });   // hold: started, but waiting for Cloudflare's reset
}

/** Bump leads' status in the Leads list (it syncs by seq). */
async function setLeadStatus(env, ids, status, onlyFrom = null) {
  ids = [...new Set(ids)].filter(Boolean);
  if (!ids.length) return;
  let seq = await reserveSeq(env, ids.length);
  const t = now();
  const stmts = ids.map(id => env.DB.prepare(`UPDATE leads SET status = ?, seq = ?, updated_at = ? WHERE id = ?${onlyFrom !== null ? ` AND status IN (${onlyFrom.join(',')})` : ''}`).bind(status, seq++, t, id));
  for (const part of chunk(stmts, 400)) await env.DB.batch(part);
}

// The robot tried this form and couldn't send it, for a reason that will still be there next time. Passing trouble (a slow
// or broken page, a stopped run) and your own choices don't count: those leads get a fresh try in the next campaign.
const PASSING = ['interrupted', 'site-blocked', 'site-unreachable', 'browser-crashed', 'site-too-slow', 'page-error', 'site-error', 'site did not load', 'skipped by you', 'do not contact', 'replied', 'already contacted', 'manual', 'call', 'email', 'sms', 'voicedrop'];
const ROBOT_FAILED = `attempt_at IS NOT NULL AND sent_at IS NULL AND status IN ('manual','failed','skipped') AND reason IS NOT NULL AND reason NOT IN (${PASSING.map(r => `'${r}'`).join(',')})`;
const robotFailed = o => !!o.attempt_at && !o.sent_at && ['manual', 'failed', 'skipped'].includes(o.status) && !!o.reason && !PASSING.includes(o.reason);
/** Before rows leave a campaign: keep who was written to, by which profile and when, so nobody is written to twice and the
 *  profiles' daily counts stay right. A form that was on its way when the run stopped counts too: it may have gone out. */
export const keepSends = (env, where, ...args) => env.DB.prepare(`INSERT INTO past_sends (lead_id, sender_id, sent_at)
  SELECT o.lead_id, COALESCE(o.sender_id, c.sender_id), MAX(CASE WHEN o.status = 'sending' OR o.reason = 'interrupted' THEN MAX(COALESCE(o.sent_at, 0), COALESCE(o.attempt_at, 0)) ELSE o.sent_at END) FROM outreach o JOIN campaigns c ON c.id = o.campaign_id
  WHERE ${where} AND COALESCE(o.sender_id, c.sender_id) IS NOT NULL AND (o.sent_at IS NOT NULL OR (o.attempt_at IS NOT NULL AND (o.status = 'sending' OR o.reason = 'interrupted')))
  GROUP BY 1, 2 ON CONFLICT (lead_id, sender_id) DO UPDATE SET sent_at = MAX(sent_at, excluded.sent_at)`).bind(...args);
/** Before rows leave a campaign: note on each lead why the robot couldn't send it (one write per failed lead, none for the rest). */
const rememberFails = (env, cid, where = '', ...args) => env.DB.prepare(`UPDATE leads SET robot_fail = f.reason FROM (SELECT lead_id, reason FROM outreach WHERE campaign_id = ? AND ${ROBOT_FAILED} ${where}) AS f WHERE leads.id = f.lead_id`).bind(cid, ...args).run();

/** Add leads. With dry: true, only report what would happen (the confirm step in the app). */
export async function addLeads(env, id, b) {
  const c = await env.DB.prepare('SELECT id, status, mode, sender_id, extra_senders FROM campaigns WHERE id = ?').bind(id).first();
  if (!c || c.status === 'archived') throw new HttpError(404, 'Campaign not found.');
  const peers = new Set(await businessSenders(env, c, await variantsOf(env, id)));
  const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(Number).filter(Number.isInteger))].slice(0, 20000);
  if (!ids.length) throw new HttpError(400, 'Select at least one lead.');
  const leads = [];
  for (const part of chunk(ids, 90)) leads.push(...(await env.DB.prepare(`SELECT id, status, website, site_status, form_status, form_url, deleted, robot_fail FROM leads WHERE id IN (${inList(part.length)})`).bind(...part).all()).results);
  const failed = new Map(), worked = new Set();   // failed: the robot couldn't send it in another campaign; worked: it could in one
  const inThis = new Set(), contacted = new Set(), byOther = new Set();   // contacted: by this business; byOther: only by another of yours
  for (const part of chunk(ids, 90)) {
    for (const r of (await env.DB.prepare(`SELECT o.lead_id, o.campaign_id, o.status, o.reason, o.attempt_at, o.sent_at, COALESCE(o.sender_id, c.sender_id) AS sender_id FROM outreach o LEFT JOIN campaigns c ON c.id = o.campaign_id WHERE o.lead_id IN (${inList(part.length)})`).bind(...part).all()).results) {
      if (r.campaign_id === id) inThis.add(r.lead_id);
      if (robotFailed(r)) failed.set(r.lead_id, r.reason);
      if (r.attempt_at && ['sent', 'submitted'].includes(r.status)) worked.add(r.lead_id);
      if (SENT.includes(r.status) || r.reason === 'interrupted') (r.sender_id == null || peers.has(r.sender_id) ? contacted : byOther).add(r.lead_id);
    }
    for (const r of (await env.DB.prepare(`SELECT lead_id, sender_id FROM past_sends WHERE lead_id IN (${inList(part.length)})`).bind(...part).all()).results) (peers.has(r.sender_id) ? contacted : byOther).add(r.lead_id);
  }
  // Sites the robot can't send to go to the Manual queue with their reason, so your team can reach them by hand.
  const out = { add: [], manual: [], skipped: { already: 0, dnc: 0, contacted: 0, noWebsite: 0 }, why: { captcha: 0, profile: 0, noForm: 0, tried: 0 } };
  const triedBefore = l => (c.mode === 'manual' || worked.has(l.id) ? null : failed.get(l.id) || l.robot_fail);
  for (const l of leads) {
    if (l.deleted) continue;
    if (inThis.has(l.id)) out.skipped.already++;
    else if (l.status === 3) out.skipped.dnc++;
    else if (!b.includeContacted && (l.status === 4 || contacted.has(l.id) || (l.status === 2 && !byOther.has(l.id)))) out.skipped.contacted++;
    else if (!l.website) out.skipped.noWebsite++;
    else if (l.site_status === 7 || (() => { try { return isSocialHost(new URL(l.website).hostname); } catch { return false; } })()) { out.why.profile++; out.manual.push([l, 'directory-page']); }
    else if (l.form_status === 2) { out.why.noForm++; out.manual.push([l, 'no-contact-form']); }
    else if (l.form_status === 1) { out.why.captcha++; out.manual.push([l, 'captcha']); }   // CAPTCHA known from the website check
    else if (triedBefore(l)) { out.why.tried++; out.manual.push([l, triedBefore(l)]); }   // the robot already tried this form and couldn't send it
    else out.add.push(l);
  }
  // "Only the first N": robot-ready leads (an open contact form found) first, so a capped batch sends the most forms.
  const available = out.add.length + out.manual.length;
  const limit = Math.floor(+b.limit) > 0 ? Math.floor(+b.limit) : null;
  if (limit && available > limit) {
    const ready = out.add.filter(l => l.form_status === 0), other = out.add.filter(l => l.form_status !== 0);
    const pick = [...ready, ...other, ...out.manual.map(([l]) => l)].slice(0, limit), keep = new Set(pick.map(l => l.id));
    out.add = out.add.filter(l => keep.has(l.id));
    out.manual = out.manual.filter(([l]) => keep.has(l.id));
    out.why = { captcha: 0, profile: 0, noForm: 0, tried: 0 };
    for (const [, why] of out.manual) out.why[{ captcha: 'captcha', 'no-contact-form': 'noForm', 'directory-page': 'profile' }[why] || 'tried']++;
  }
  const summary = { add: c.mode === 'manual' ? 0 : out.add.length, manual: out.manual.length + (c.mode === 'manual' ? out.add.length : 0), captcha: out.why.captcha, why: out.why, mode: c.mode || 'auto', skipped: out.skipped, available, limited: available - out.add.length - out.manual.length };
  if (b.dry) return json(summary);
  // New rows take the campaign's profiles in turn, so leads you send by hand are shared between them too (no extra writes).
  const t = now(), ss = campSenders(c), sidAt = i => (ss.length ? ss[i % ss.length] : null);
  if (!out.add.length && !out.manual.length) return json({ ...summary, batch: null });
  // The batch these leads arrive in, with its start: with the campaign (default), on a date, or held.
  const bt = batchStart(b.batch);
  const batch = await env.DB.prepare('INSERT INTO campaign_batches (campaign_id, name, start_at, held, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id')
    .bind(id, str(b.batch?.name, 80) || `Added ${ptDateLbl(t)}`, bt.start_at, bt.held, t).first();
  const bid = batch.id;
  // New rows start with the campaign's own sender (variant A), so with no extra variants nothing needs rewriting after.
  const stmts = [
    ...out.add.map((l, i) => c.mode === 'manual'
      ? env.DB.prepare("INSERT OR IGNORE INTO outreach (campaign_id, lead_id, status, reason, form_url, sender_id, batch_id, created_at, updated_at) VALUES (?, ?, 'manual', 'manual', ?, ?, ?, ?, ?) RETURNING id").bind(id, l.id, l.form_url, sidAt(i), bid, t, t)
      : env.DB.prepare("INSERT OR IGNORE INTO outreach (campaign_id, lead_id, status, form_url, sender_id, batch_id, created_at, updated_at) VALUES (?, ?, 'queued', ?, ?, ?, ?, ?) RETURNING id").bind(id, l.id, l.form_url, sidAt(i), bid, t, t)),
    ...out.manual.map(([l, why], i) => env.DB.prepare("INSERT OR IGNORE INTO outreach (campaign_id, lead_id, status, reason, form_url, sender_id, batch_id, created_at, updated_at) VALUES (?, ?, 'manual', ?, ?, ?, ?, ?, ?) RETURNING id").bind(id, l.id, why, l.form_url, sidAt(out.add.length + i), bid, t, t)),
  ];
  const oids = [];
  for (const part of chunk(stmts, 400)) for (const r of await env.DB.batch(part)) for (const x of r?.results || []) oids.push(x.id);
  // One write records the batch's id range (it's what lets a run read only this batch's rows).
  if (oids.length) await env.DB.prepare('UPDATE campaign_batches SET first_id = ?, last_id = ?, added = ? WHERE id = ?').bind(oids.reduce((a, x) => Math.min(a, x)), oids.reduce((a, x) => Math.max(a, x)), oids.length, bid).run();
  else await env.DB.prepare('DELETE FROM campaign_batches WHERE id = ?').bind(bid).run();
  summary.batch = oids.length ? bid : null;
  await assignVariants(env, id);   // only touches the new rows that belong to variant B, C or D
  await setLeadStatus(env, [...out.add.map(l => l.id), ...out.manual.map(([l]) => l.id)], 1, [0]);
  if (c.status === 'active' && c.mode !== 'manual') ctxTick(env, id);
  return json(summary);
}
function ctxTick(env, id) { env.CTX?.waitUntil(env.DB.prepare('SELECT * FROM campaigns WHERE id = ?').bind(id).first().then(c => c && tickCampaign(env, c)).catch(() => {})); }

/* ------------------------------------------------------------------ batches */
/** A batch's start from the request: { when: 'now' | 'later' | 'hold', start_at }. Defaults to sending with the campaign. */
export function batchStart(x = {}) {
  if (x?.when === 'hold' || x?.held === true) return { start_at: null, held: 1 };
  if (x?.when === 'later' || x?.start_at) {
    const at = Math.floor(+x.start_at);
    if (!(at > now() - 60e3) || at > now() + 366 * 864e5) throw new HttpError(400, 'Pick a start time in the future for this batch.');
    return { start_at: at, held: 0 };
  }
  return { start_at: null, held: 0 };
}
const ptDateLbl = t => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric' }).format(new Date(t));
/** Can the robot send this batch's leads at time t? */
export const batchOpen = (bt, t) => !bt.held && !(bt.start_at && bt.start_at > t);
/**
 * Where a sending run may claim queued leads, oldest first: leads added before batches existed, then each open batch by
 * its id range. A held or scheduled batch is left out entirely, so its leads are never read while they wait.
 * Each part is { batch: id | null, lo, hi } (outreach ids, inclusive).
 */
export function claimPlan(batches, t) {
  const firsts = batches.map(x => x.first_id).filter(v => v != null);
  const plan = [{ batch: null, lo: 0, hi: firsts.length ? Math.min(...firsts) - 1 : Number.MAX_SAFE_INTEGER }];
  for (const bt of [...batches].sort((a, z) => a.id - z.id)) if (batchOpen(bt, t)) plan.push({ batch: bt.id, lo: bt.first_id ?? 0, hi: bt.last_id ?? Number.MAX_SAFE_INTEGER });
  return plan;
}
async function batchesOf(env, cid) { return (await env.DB.prepare('SELECT * FROM campaign_batches WHERE campaign_id = ? ORDER BY id').bind(cid).all()).results; }
const batchOut = (bt, counts = {}) => ({ id: bt.id, name: bt.name, start_at: bt.start_at || null, held: !!bt.held, added: bt.added || 0, created_at: bt.created_at, counts });
/** A campaign's batches with their progress. Each count reads only that batch's id range (one row per lead in it). */
export async function listBatches(env, id) {
  const bs = await batchesOf(env, id);
  if (!bs.length) return json({ batches: [] });
  const res = await env.DB.batch(bs.map(bt => env.DB.prepare('SELECT status, COUNT(*) AS n FROM outreach WHERE campaign_id = ? AND id BETWEEN ? AND ? AND batch_id = ? GROUP BY status').bind(id, bt.first_id ?? 0, bt.last_id ?? 0, bt.id)));
  return json({ batches: bs.map((bt, i) => batchOut(bt, Object.fromEntries(res[i].results.map(r => [r.status, r.n])))).reverse() });
}
/** Hold, start now, schedule or rename a batch: one row written, whatever the batch's size. */
export async function saveBatch(env, id, bid, b) {
  const bt = await env.DB.prepare('SELECT * FROM campaign_batches WHERE id = ? AND campaign_id = ?').bind(bid, id).first();
  if (!bt) throw new HttpError(404, 'Batch not found.');
  const v = { name: b.name !== undefined ? (str(b.name, 80) || bt.name) : bt.name, start_at: bt.start_at, held: bt.held };
  if (b.when !== undefined) Object.assign(v, batchStart(b));
  await env.DB.prepare('UPDATE campaign_batches SET name = ?, start_at = ?, held = ? WHERE id = ?').bind(v.name, v.start_at, v.held, bid).run();
  if (b.when === 'now') ctxTick(env, id);
  // Only this batch's own row changed, so send it back without recounting leads (the page keeps the counts it has).
  return json({ batch: batchOut({ ...bt, ...v }, null) });
}
/** Take a batch's leads that haven't been sent out of the campaign (sent ones and their follow-ups stay). */
export async function removeBatch(env, id, bid) {
  const bt = await env.DB.prepare('SELECT * FROM campaign_batches WHERE id = ? AND campaign_id = ?').bind(bid, id).first();
  if (!bt) throw new HttpError(404, 'Batch not found.');
  await rememberFails(env, id, 'AND id BETWEEN ? AND ? AND batch_id = ?', bt.first_id ?? 0, bt.last_id ?? 0, bid);
  await keepSends(env, "o.campaign_id = ? AND o.id BETWEEN ? AND ? AND o.batch_id = ? AND o.sent_at IS NULL AND o.step = 1 AND o.status = 'manual'", id, bt.first_id ?? 0, bt.last_id ?? 0, bid).run();
  const r = await env.DB.prepare("DELETE FROM outreach WHERE campaign_id = ? AND id BETWEEN ? AND ? AND batch_id = ? AND sent_at IS NULL AND step = 1 AND status IN ('queued','manual','failed','skipped') RETURNING lead_id").bind(id, bt.first_id ?? 0, bt.last_id ?? 0, bid).all();
  const leadIds = r.results.map(x => x.lead_id);
  await setLeadStatus(env, leadIds, 0, [1]);
  if (!(await env.DB.prepare('SELECT 1 FROM outreach WHERE campaign_id = ? AND id BETWEEN ? AND ? AND batch_id = ? LIMIT 1').bind(id, bt.first_id ?? 0, bt.last_id ?? 0, bid).first()))
    await env.DB.prepare('DELETE FROM campaign_batches WHERE id = ?').bind(bid).run();
  return json({ removed: leadIds.length });
}

/* ------------------------------------------------------------------ duplicate */
/** A new draft campaign with the same message, variants, follow-ups, sender and schedule. No leads are copied. */
export async function duplicateCampaign(env, id, b) {
  const c = await env.DB.prepare('SELECT * FROM campaigns WHERE id = ?').bind(id).first();
  if (!c || c.status === 'archived') throw new HttpError(404, 'Campaign not found.');
  const t = now(), name = str(b.name, 80) || `${c.name} (copy)`.slice(0, 80);
  const cs = campSenders(c), live = cs.length ? (await env.DB.prepare('SELECT id FROM senders WHERE archived = 0 AND id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(cs)).all()).results.map(r => r.id) : [];
  const ss = cs.filter(x => live.includes(x));   // archived profiles aren't copied
  const nc = await env.DB.prepare(`INSERT INTO campaigns (name, sender_id, extra_senders, subject, message, file_template, mode, pace, per_minute, daily_limit, window_start, window_end, weekdays, status, msg_version, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 1, ?, ?) RETURNING id`).bind(name, ss[0] ?? null, ss.slice(1).join(',') || null, c.subject, c.message, c.file_template, c.mode || 'auto', c.pace || 'spread', c.per_minute ?? null, c.daily_limit, c.window_start, c.window_end, c.weekdays, t, t).first();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO campaign_steps (campaign_id, step, channel, delay_days, subject, message) SELECT ?, step, channel, delay_days, subject, message FROM campaign_steps WHERE campaign_id = ?').bind(nc.id, id),
    env.DB.prepare('INSERT INTO campaign_variants (campaign_id, variant, subject, message, sender_id, msg_version) SELECT ?, variant, subject, message, sender_id, 1 FROM campaign_variants WHERE campaign_id = ?').bind(nc.id, id),
  ]);
  return getCampaign(env, nc.id);
}

export async function removeItems(env, id, b) {
  const oids = [...new Set((b.ids || []).map(Number).filter(Number.isInteger))].slice(0, 5000);
  const leadIds = [];
  for (const part of chunk(oids, 90)) {
    await rememberFails(env, id, `AND id IN (${inList(part.length)})`, ...part);
    await keepSends(env, `o.campaign_id = ? AND o.id IN (${inList(part.length)}) AND o.status IN ('queued','manual','failed','skipped')`, id, ...part).run();
    const r = await env.DB.prepare(`DELETE FROM outreach WHERE campaign_id = ? AND id IN (${inList(part.length)}) AND status IN ('queued','manual','failed','skipped') RETURNING lead_id`).bind(id, ...part).all();
    leadIds.push(...r.results.map(x => x.lead_id));
  }
  await setLeadStatus(env, leadIds, 0, [1]);
  return json({ removed: leadIds.length });
}

/** Delete a campaign for good. Stops any run, frees leads that were only waiting, keeps contacted leads marked Contacted. */
export async function deleteCampaign(env, id, b) {
  if (String(b.confirm || '') !== 'DELETE') throw new HttpError(400, 'Type DELETE to confirm.');
  const c = await env.DB.prepare('SELECT id FROM campaigns WHERE id = ?').bind(id).first();
  if (!c) throw new HttpError(404, 'Campaign not found.');
  const running = await env.DB.prepare("SELECT id FROM searches WHERE kind = 'outreach' AND campaign_id = ? AND status = 'running'").bind(id).first();
  if (running) throw new HttpError(409, 'A batch is sending right now. Pause the campaign, wait about a minute for the current form to finish, then delete it.');
  const t = now();
  await env.DB.batch([
    env.DB.prepare("UPDATE campaigns SET status = 'archived', updated_at = ? WHERE id = ?").bind(t, id),
    env.DB.prepare("UPDATE searches SET status = 'cancelled', finished_at = ? WHERE kind = 'outreach' AND campaign_id = ? AND status IN ('queued','running')").bind(t, id),
  ]);
  // Leads whose only open place was this campaign go back to New.
  const free = (await env.DB.prepare(`SELECT DISTINCT o.lead_id AS id FROM outreach o JOIN leads l ON l.id = o.lead_id
    WHERE o.campaign_id = ? AND l.status = 1 AND o.status NOT IN ('sent','submitted','sent_manual')
    AND NOT EXISTS (SELECT 1 FROM outreach x WHERE x.lead_id = o.lead_id AND x.campaign_id != ? AND x.status IN ('queued','sending','manual','failed'))`).bind(id, id).all()).results.map(r => r.id);
  await setLeadStatus(env, free, 0, [1]);
  await rememberFails(env, id);
  await env.DB.batch([
    keepSends(env, 'o.campaign_id = ?', id),
    env.DB.prepare('DELETE FROM outreach_counts WHERE campaign_id = ?').bind(id),   // first: the delete trigger then has no count to update
    env.DB.prepare('DELETE FROM outreach WHERE campaign_id = ?').bind(id),
    env.DB.prepare('DELETE FROM outreach_events WHERE campaign_id = ?').bind(id),
    env.DB.prepare('DELETE FROM campaign_steps WHERE campaign_id = ?').bind(id),
    env.DB.prepare('DELETE FROM campaign_messages WHERE campaign_id = ?').bind(id),
    env.DB.prepare('DELETE FROM campaign_variants WHERE campaign_id = ?').bind(id),
    env.DB.prepare('DELETE FROM variant_messages WHERE campaign_id = ?').bind(id),
    env.DB.prepare('DELETE FROM meta WHERE k IN (?, ?)').bind('autopause:' + id, 'recent:' + id),   // a new campaign can get this number: it must start clean
    env.DB.prepare('UPDATE searches SET campaign_id = NULL WHERE campaign_id = ?').bind(id),
    env.DB.prepare('DELETE FROM campaign_batches WHERE campaign_id = ?').bind(id),
    env.DB.prepare('DELETE FROM campaigns WHERE id = ?').bind(id),
  ]);
  return json({ ok: true, freed: free.length });
}

/* ------------------------------------------------------------------ browser extension: signed, single-item codes */
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function extKey(env) {
  const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('lh-ext:' + (env.RUNNER_SECRET || '')));
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}
async function extToken(key, oid, exp) { return `${exp}.${b64u(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${oid}.${exp}`)))}`; }
/** When a form you sent by hand went out: the time the browser kept (it may send the mark hours later, after Cloudflare's
 *  daily limit resets), never in the future and never older than the 14 days a fill code lasts. */
export function sentAt(b) { const t = now(), at = Math.floor(+b?.at || 0); return at > t - 14 * 864e5 && at < t ? at : t; }
/** Called by the extension when a site confirms a manual send. Needs a valid code for that one item, no login. */
export async function extSent(env, b) {
  const oid = Math.floor(+b.oid), [exp] = String(b.token || '').split('.');
  if (!oid || !(+exp > now())) throw new HttpError(401, 'This link has expired. Open the form again from the Manual queue.');
  const want = await extToken(await extKey(env), oid, +exp);
  if (want.length !== String(b.token).length || want !== String(b.token)) throw new HttpError(401, 'Not authorised.');
  const o = await env.DB.prepare('SELECT * FROM outreach WHERE id = ?').bind(oid).first();
  if (!o) throw new HttpError(404, 'This item is no longer in LeadsHunter.');
  if (!SENT.includes(o.status)) await markHandSent(env, o, 'sent_manual', str(b.evidence, 300) || 'Sent with the extension', sentAt(b));
  return json({ ok: true });
}

/**
 * A form, call or message you sent by hand: one write to its row covers the status, the message version that went out and
 * the next step of its sequence (three separate writes before, each costing the row and its indexes), then one line in its
 * history and the lead marked Contacted. keepEvidence: an empty evidence leaves the row's own.
 */
async function markHandSent(env, o, kind, evidence, at, keepEvidence = false) {
  const t = now(), step = o.step || 1;
  // The version of the first message that went out (a follow-up or an already stamped row keeps its own).
  let version = null, msg = null;
  if (step <= 1 && !o.msg_version) {
    const c = await env.DB.prepare('SELECT * FROM campaigns WHERE id = ?').bind(o.campaign_id).first();
    if (c) {
      const g = variantList(c, await variantsOf(env, c.id)).find(x => x.variant === (o.variant || 'A')) || variantList(c, [])[0];
      version = g.version;
      msg = g.variant === 'A'
        ? env.DB.prepare('INSERT OR IGNORE INTO campaign_messages (campaign_id, version, subject, message, created_at) VALUES (?, ?, ?, ?, ?)').bind(c.id, g.version, g.subject, g.message, t)
        : env.DB.prepare('INSERT OR IGNORE INTO variant_messages (campaign_id, variant, version, subject, message, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(c.id, g.variant, g.version, g.subject, g.message, t);
    }
  }
  // The next step, unless the lead replied or asked not to be contacted.
  const lead = await env.DB.prepare('SELECT status FROM leads WHERE id = ?').bind(o.lead_id).first();
  const next = [3, 4].includes(lead?.status) ? null : await env.DB.prepare('SELECT delay_days FROM campaign_steps WHERE campaign_id = ? AND step = ?').bind(o.campaign_id, step + 1).first();
  // Every right-hand side reads the row as it was, so undo_step keeps the step that went out while step moves on.
  await env.DB.batch([
    ...(msg ? [msg] : []),
    env.DB.prepare(`UPDATE outreach SET status = 'sent_manual', undo_reason = reason, undo_sent_at = sent_at, undo_step = step, reason = NULL,
        evidence = ${keepEvidence ? 'COALESCE(?, evidence)' : '?'}, sent_at = ?, updated_at = ?, msg_version = COALESCE(msg_version, ?), prev_status = NULL, next_at = ?, step = step + ?
      WHERE id = ?`).bind(evidence, at, t, version, next ? addBizDays(at, next.delay_days) : null, next ? 1 : 0, o.id),
    env.DB.prepare('INSERT INTO outreach_events (outreach_id, lead_id, campaign_id, step, kind, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(o.id, o.lead_id, o.campaign_id, step, kind, evidence ? String(evidence).slice(0, 300) : null, at),
  ]);
  await setLeadStatus(env, [o.lead_id], 2, [0, 1]);
}

/** A first message sent by hand: remember which version of its variant's text went out (for the lead's history). */
async function stampVersion(env, o) {
  if ((o.step || 1) > 1 || o.msg_version) return;
  const c = await env.DB.prepare('SELECT * FROM campaigns WHERE id = ?').bind(o.campaign_id).first(); if (!c) return;
  const g = variantList(c, await variantsOf(env, c.id)).find(x => x.variant === (o.variant || 'A')) || variantList(c, [])[0];
  const t = now();
  await env.DB.batch([
    g.variant === 'A'
      ? env.DB.prepare('INSERT OR IGNORE INTO campaign_messages (campaign_id, version, subject, message, created_at) VALUES (?, ?, ?, ?, ?)').bind(c.id, g.version, g.subject, g.message, t)
      : env.DB.prepare('INSERT OR IGNORE INTO variant_messages (campaign_id, variant, version, subject, message, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(c.id, g.variant, g.version, g.subject, g.message, t),
    env.DB.prepare('UPDATE outreach SET msg_version = ? WHERE id = ? AND msg_version IS NULL').bind(g.version, o.id),
  ]);
}

/**
 * Mark not sent: the last step that went out is taken back, as if it never happened.
 * First message → waiting again (the robot's queue in an automatic campaign; the Manual queue in a manual one, or when the
 * form has a known CAPTCHA). A follow-up → that step is due again now, and the campaign sends it the usual way.
 */
async function unsend(env, o) {
  if (!SENT.includes(o.status)) throw new HttpError(409, 'Only sent leads can be marked not sent.');
  const c = await env.DB.prepare('SELECT id, mode FROM campaigns WHERE id = ?').bind(o.campaign_id).first();
  // The step that went out: recorded for hand sends; otherwise one before a scheduled next step.
  const step = o.undo_step || (o.next_at && o.step > 1 ? o.step - 1 : o.step || 1);
  const t = now();
  let upd;
  if (step === 1) {
    const cap = (await env.DB.prepare('SELECT form_status FROM leads WHERE id = ?').bind(o.lead_id).first())?.form_status === 1;
    const toManual = c?.mode === 'manual' || cap;
    upd = env.DB.prepare(`UPDATE outreach SET status = ?, reason = ?, evidence = NULL, answers = NULL, sent_at = NULL, step = 1, next_at = NULL, prev_status = NULL, msg_version = NULL,
      job_id = NULL, undo_reason = NULL, undo_sent_at = NULL, undo_step = NULL, updated_at = ? WHERE id = ?`).bind(toManual ? 'manual' : 'queued', toManual ? (c?.mode === 'manual' ? 'manual' : 'captcha') : null, t, o.id);
  } else {
    upd = env.DB.prepare(`UPDATE outreach SET status = 'sent', reason = NULL, step = ?, next_at = ?, prev_status = NULL, sent_at = COALESCE(undo_sent_at, sent_at),
      undo_reason = NULL, undo_sent_at = NULL, undo_step = NULL, updated_at = ? WHERE id = ?`).bind(step, t, t, o.id);
  }
  await env.DB.batch([upd,
    env.DB.prepare("DELETE FROM outreach_events WHERE id = (SELECT id FROM outreach_events WHERE outreach_id = ? AND step = ? AND kind IN ('sent','submitted','sent_manual','call_talked','call_voicemail','call_noanswer') ORDER BY at DESC LIMIT 1)").bind(o.id, step),
  ]);
  // Not contacted after all: the lead is In campaign again, unless another campaign really reached it.
  if (step === 1) {
    const other = await env.DB.prepare("SELECT 1 FROM outreach WHERE lead_id = ? AND id != ? AND status IN ('sent','submitted','sent_manual') LIMIT 1").bind(o.lead_id, o.id).first();
    if (!other) await setLeadStatus(env, [o.lead_id], 1, [0, 2]);
  }
  if (c && c.mode !== 'manual') ctxTick(env, c.id);
}
/** Mark not sent for many campaign leads at once (max 500). */
export async function unsendItems(env, id, b) {
  const ids = [...new Set((b.ids || []).map(Number).filter(Number.isInteger))].slice(0, 500);
  let done = 0, failed = 0;
  for (const part of chunk(ids, 90)) for (const o of (await env.DB.prepare(`SELECT * FROM outreach WHERE campaign_id = ? AND id IN (${inList(part.length)})`).bind(id, ...part).all()).results) { try { await unsend(env, o); done++; } catch { failed++; } }
  return json({ ok: true, done, failed });
}
/**
 * A lead's status changed in the Leads list or lead details: keep every campaign in step with it.
 * New: a form marked sent by mistake goes back to the Manual queue (the lead is In campaign again); otherwise the lead
 *      leaves the campaigns where it was only waiting. Contacted: a form still waiting counts as sent by you (follow-ups
 *      start). Replied and Do not contact: everything unsent stops. Returns what moved, for the message you see.
 */
export async function coordinateLeadStatus(env, ids, status) {
  const out = { requeued: new Set(), removed: 0, marked: 0 };
  if (status === 0) {
    out.requeued = await undoManualSends(env, ids);
    for (const part of chunk(ids, 90)) await env.DB.prepare(`DELETE FROM past_sends WHERE lead_id IN (${inList(part.length)})`).bind(...part).run();   // you say it wasn't contacted
    const rest = ids.filter(id => !out.requeued.has(id));
    for (const part of chunk(rest, 90)) out.removed += (await env.DB.prepare(`DELETE FROM outreach WHERE lead_id IN (${inList(part.length)}) AND step = 1 AND sent_at IS NULL AND status IN ('queued','manual','failed','skipped') RETURNING id`).bind(...part).all()).results.length;   // counted from RETURNING: meta.changes also counts the outreach_counts trigger writes
  } else if (status === 2) {
    const t = now();
    for (const part of chunk(ids, 90)) {
      const rows = (await env.DB.prepare(`SELECT o.* FROM outreach o JOIN campaigns c ON c.id = o.campaign_id WHERE o.lead_id IN (${inList(part.length)}) AND o.step = 1 AND o.status IN ('queued','manual') AND c.status != 'archived'`).bind(...part).all()).results;
      for (const o of rows) {
        await env.DB.prepare("UPDATE outreach SET status = 'sent_manual', undo_reason = reason, undo_sent_at = sent_at, undo_step = step, reason = NULL, evidence = 'Marked contacted by you', sent_at = ?, updated_at = ? WHERE id = ?").bind(t, t, o.id).run();
        await stampVersion(env, o); await afterSent(env, o.id, 'sent_manual', 'Marked contacted by you'); out.marked++;
      }
    }
  } else await skipUnsent(env, ids, status);
  return out;
}
/** Leads set back to New by hand: forms you had marked sent go back to the Manual queue. Returns the lead ids that moved. */
export async function undoManualSends(env, leadIds) {
  const moved = new Set();
  for (const part of chunk(leadIds, 90)) {
    const rows = (await env.DB.prepare(`SELECT o.* FROM outreach o JOIN campaigns c ON c.id = o.campaign_id WHERE o.lead_id IN (${inList(part.length)}) AND o.status = 'sent_manual' AND c.status != 'archived'`).bind(...part).all()).results;   // hand sends only: a robot send really went out
    for (const o of rows) { await unsend(env, o); moved.add(o.lead_id); }
  }
  return moved;
}

/* ------------------------------------------------------------------ items (campaign results, manual queue, messages) */
export async function listItems(env, url) {
  const q = url.searchParams, where = [], vals = [];
  // Just the status of a few items (the Manual queue checks the forms you opened with Fill form when you come back to it).
  const only = [...new Set((q.get('ids') || '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0))].slice(0, 100);
  if (only.length) return json({ items: (await env.DB.prepare(`SELECT id, status FROM outreach WHERE id IN (${inList(only.length)})`).bind(...only).all()).results });
  const cid = +q.get('campaign') || 0;
  if (cid) { where.push('c.id = ?'); vals.push(cid); }
  const st = (q.get('status') || '').split(',').filter(s => STATUSES.includes(s));
  if (st.length) { where.push(`o.status IN (${inList(st.length)})`); vals.push(...st); }
  if (q.get('test')) where.push('o.test_status IS NOT NULL');
  if (!cid) where.push(st.length === 1 && st[0] === 'manual' ? "c.status = 'active'" : "c.status != 'archived'");   // manual queue: launched campaigns only
  // Campaign lists keep the order leads were added, so rows don't jump while a run updates them.
  const order = q.get('order') === 'sent' ? 'o.sent_at DESC, o.id DESC' : q.get('order') === 'recent' ? 'o.updated_at DESC, o.id DESC' : 'o.id';
  const limit = Math.min(500, +q.get('limit') || 200), offset = Math.max(0, +q.get('offset') || 0);
  const COLS = `o.id, o.campaign_id, o.lead_id, o.status, o.reason, o.evidence, o.form_url, o.test_status, o.test_reason, o.test_at, o.shot_at, o.review, o.answers, o.sent_at, o.updated_at, o.step, o.next_at, o.variant, o.sender_id, l.status AS lead_status, l.form_status, l.captcha,
      l.name, l.short_name, l.website, l.city, l.region, l.postal, l.country, l.phone, l.email, l.category, l.platform, l.site_ms, l.site_status, l.industry_id, c.name AS campaign`;
  // The Manual queue (every launched campaign, newest first) walks the outreach_manual_recent index from the newest form and
  // stops once it has a page: it reads only the forms it lists (and their lead and campaign), not every waiting form.
  const queue = !cid && st.length === 1 && st[0] === 'manual' && q.get('order') === 'recent' && !q.get('test');
  // since: only forms that came into the queue (or changed) from then on, so coming back to the queue reads just those.
  const since = queue ? Math.max(0, +q.get('since') || 0) : 0;
  // Launched campaigns are read once (a handful of rows), so the walk doesn't look up a campaign for every form.
  const live = queue ? (await env.DB.prepare("SELECT id, name FROM campaigns WHERE status = 'active'").all()).results : [];
  const liveName = Object.fromEntries(live.map(c => [c.id, c.name]));
  const sql = queue
    ? `SELECT ${COLS.replace(', c.name AS campaign', '')} FROM outreach o INDEXED BY outreach_manual_recent CROSS JOIN leads l ON l.id = o.lead_id
      WHERE o.status = 'manual' AND o.campaign_id IN (SELECT value FROM json_each(?))${since ? ' AND o.updated_at >= ?' : ''} ORDER BY o.updated_at DESC, o.id DESC LIMIT ? OFFSET ?`
    : `SELECT ${COLS} FROM campaigns c CROSS JOIN outreach o ON o.campaign_id = c.id JOIN leads l ON l.id = o.lead_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order} LIMIT ? OFFSET ?`;   // campaigns first: each campaign's rows come from its (campaign, status) index, never a pass over all outreach
  if (queue) vals.splice(0, vals.length, JSON.stringify(live.map(c => c.id)), ...(since ? [since] : []));
  const at = now();
  const r = await env.DB.prepare(sql).bind(...vals, limit + 1, offset).all();
  const items = r.results.slice(0, limit);
  if (queue) for (const it of items) it.campaign = liveName[it.campaign_id];
  // A lead keeps the profile its first message went out as, even if that profile was removed later: send its details along
  // (the app only lists active profiles), so follow-ups you send by hand come from the same name and email.
  const gone = [...new Set(items.map(it => it.sender_id).filter(Boolean))];
  if (gone.length) { const old = (await env.DB.prepare(`SELECT * FROM senders WHERE archived = 1 AND id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(gone)).all()).results; const by = Object.fromEntries(old.map(x => [x.id, senderOut(x)])); for (const it of items) if (by[it.sender_id]) it.sender = by[it.sender_id]; }
  if (q.get('tokens')) { const key = await extKey(env), exp = now() + 14 * 864e5; for (const it of items) if (it.status === 'manual') it.fill_token = await extToken(key, it.id, exp); }
  return json({ items, more: r.results.length > limit, at });
}
export async function itemAction(env, oid, b) {
  const o = await env.DB.prepare('SELECT * FROM outreach WHERE id = ?').bind(oid).first();
  if (!o) throw new HttpError(404, 'Not found.');
  const t = now();
  if (b.action === 'sent' || b.action === 'call') {
    if (SENT.includes(o.status)) return json({ ok: true });
    const CALL = { talked: 'Talked to them', voicemail: 'Left a voicemail', noanswer: 'No answer' };
    const DONE = { email: 'Email sent', sms: 'Text sent', voicedrop: 'Voicemail dropped' };
    const ev = b.action === 'call' ? `Call: ${CALL[b.outcome] || 'Called'}` : DONE[b.outcome] || null;
    await markHandSent(env, o, b.action === 'call' ? `call_${CALL[b.outcome] ? b.outcome : 'talked'}` : 'sent_manual', ev, sentAt(b), true);
  } else if (b.action === 'unsend') {
    await unsend(env, o);
  } else if (b.action === 'replied') {
    await setLeadStatus(env, [o.lead_id], 4);
    await skipUnsent(env, [o.lead_id], 4);
  } else if (b.action === 'skip') {
    if (['sending', ...SENT].includes(o.status)) throw new HttpError(409, 'This one is already sent or sending.');
    await env.DB.prepare("UPDATE outreach SET status = 'skipped', reason = ?, updated_at = ? WHERE id = ?").bind(b.outcome === 'site-down' ? 'site did not load' : 'skipped by you', t, oid).run();
    await setLeadStatus(env, [o.lead_id], 0, [1]);
  } else if (b.action === 'retry') {
    if (!['manual', 'failed', 'skipped'].includes(o.status)) throw new HttpError(409, 'Only failed, skipped or manual items can be retried.');
    const cm = await env.DB.prepare('SELECT mode FROM campaigns WHERE id = ?').bind(o.campaign_id).first();
    if (cm && cm.mode === 'manual') throw new HttpError(409, 'This campaign is manual, so the robot doesn’t send its forms. Switch it to automatic in Settings to let the robot send.');
    await env.DB.prepare("UPDATE outreach SET status = 'queued', reason = NULL, evidence = NULL, updated_at = ? WHERE id = ?").bind(t, oid).run();
    await setLeadStatus(env, [o.lead_id], 1, [0]);
    ctxTick(env, o.campaign_id);
  } else if (b.action === 'dnc') {
    if (['sending'].includes(o.status)) throw new HttpError(409, 'This one is sending right now.');
    if (!SENT.includes(o.status)) await env.DB.prepare("UPDATE outreach SET status = 'skipped', reason = 'do not contact', updated_at = ? WHERE id = ?").bind(t, oid).run();
    await setLeadStatus(env, [o.lead_id], 3);
    await stopSequences(env, [o.lead_id], 'do not contact');
  } else throw new HttpError(400, 'Unknown action.');
  return json({ ok: true });
}

/** A lead marked contacted (some other way) or do-not-contact by hand: don't send it anything still waiting. */
export async function skipUnsent(env, leadIds, status) {
  if (![2, 3, 4].includes(status) || !leadIds.length) return;
  if (status !== 2) await stopSequences(env, leadIds, status === 4 ? 'replied' : 'do not contact');
  const reason = status === 3 ? 'do not contact' : status === 4 ? 'replied' : 'already contacted';
  for (const part of chunk(leadIds, 90)) await env.DB.prepare(`UPDATE outreach SET status = 'skipped', reason = ?, updated_at = ? WHERE lead_id IN (${inList(part.length)}) AND status IN ('queued','manual','failed') AND step = 1`).bind(reason, now(), ...part).run();
}
export async function leadOutreach(env, id) {
  const r = await env.DB.prepare(`SELECT o.id, o.campaign_id, c.name AS campaign, o.status, o.reason, o.evidence, o.form_url, o.sent_at, o.updated_at, o.created_at, o.test_status, o.test_reason, o.test_at, o.answers,
      CASE WHEN COALESCE(o.variant, 'A') = 'A' THEN COALESCE(m.subject, c.subject) ELSE COALESCE(vm.subject, NULLIF(v.subject, ''), c.subject) END AS subject,
      CASE WHEN COALESCE(o.variant, 'A') = 'A' THEN COALESCE(m.message, c.message) ELSE COALESCE(vm.message, v.message, c.message) END AS message,
      o.msg_version, o.variant, COALESCE(o.sender_id, v.sender_id, c.sender_id) AS sender_id, o.step, o.next_at
    FROM outreach o JOIN campaigns c ON c.id = o.campaign_id
    LEFT JOIN campaign_messages m ON m.campaign_id = o.campaign_id AND m.version = o.msg_version
    LEFT JOIN campaign_variants v ON v.campaign_id = o.campaign_id AND v.variant = o.variant
    LEFT JOIN variant_messages vm ON vm.campaign_id = o.campaign_id AND vm.variant = o.variant AND vm.version = o.msg_version
    WHERE o.lead_id = ? ORDER BY o.id DESC`).bind(id).all();
  const [ev, st] = await env.DB.batch([
    env.DB.prepare('SELECT outreach_id, step, kind, detail, at FROM outreach_events WHERE lead_id = ? ORDER BY at').bind(id),
    env.DB.prepare('SELECT s.* FROM campaign_steps s WHERE s.campaign_id IN (SELECT campaign_id FROM outreach WHERE lead_id = ?) ORDER BY s.campaign_id, s.step').bind(id),
  ]);
  for (const it of r.results) { it.events = ev.results.filter(e => e.outreach_id === it.id); it.steps = st.results.filter(x => x.campaign_id === it.campaign_id).map(stepOut); }
  return json({ items: r.results });
}

/** The same actions for many manual-queue items at once (max 100 per request). */
export async function bulkItems(env, b) {
  const ids = [...new Set((b.ids || []).map(Number).filter(Number.isInteger))].slice(0, 100);
  if (!ids.length || !['sent', 'skip', 'retry', 'dnc', 'replied'].includes(b.action)) throw new HttpError(400, 'Select items and an action.');
  let done = 0, failed = 0;
  for (const id of ids) { try { await itemAction(env, id, { action: b.action }); done++; } catch (e) { if (!(e instanceof HttpError)) throw e; failed++; } }   // the database can't answer: say so, the browser keeps them
  return json({ ok: true, done, failed });
}

/* ------------------------------------------------------------------ messages: notes for drafting outreach */
// Playbook cards. kind 'folder' rows hold other notes (their folder_id); folders don't nest.
// Order: pinned first, then position; equal positions keep the older card first (a copy lands right after its original).
const TAGS = ['idea', 'draft', 'ready', 'flow'];
const noteOut = n => ({ id: n.id, kind: n.kind === 'folder' ? 'folder' : 'note', folder_id: n.folder_id || null, business_id: n.business_id || null, title: n.title, subject: n.subject, body: n.body, memo: n.memo || '', tag: n.tag, pinned: !!n.pinned, position: n.position || 0, variations: noteVars(n.variations), created_at: n.created_at, updated_at: n.updated_at });
/** A note's extra variations (besides its own subject and message): [{ subject, body }], at most 9. */
const MAX_NOTE_VARS = 9;
function noteVars(raw) { let a; try { a = typeof raw === 'string' ? JSON.parse(raw || '[]') : raw; } catch { a = []; } return (Array.isArray(a) ? a : []).slice(0, MAX_NOTE_VARS).map(x => ({ subject: str(x?.subject, 200), body: String(x?.body ?? '').slice(0, 20000) })); }
const noteById = (env, id) => env.DB.prepare('SELECT * FROM notes WHERE id = ?').bind(id).first();
export async function listNotes(env) { return json({ notes: (await env.DB.prepare('SELECT * FROM notes ORDER BY pinned DESC, position, id LIMIT 1000').all()).results.map(noteOut) }); }
export async function saveNote(env, b, id) {
  if (!id && b.kind === 'folder' && Array.isArray(b.note_ids) && b.note_ids.length) return folderFromNotes(env, b);
  const cur = id ? await noteById(env, id) : null;
  if (id && !cur) throw new HttpError(404, 'Note not found.');
  const kind = cur ? cur.kind : b.kind === 'folder' ? 'folder' : 'note';
  const v = {
    title: b.title !== undefined ? str(b.title, 120) : cur?.title ?? '', subject: b.subject !== undefined ? str(b.subject, 200) : cur?.subject ?? '',
    body: b.body !== undefined ? String(b.body ?? '').slice(0, 20000) : cur?.body ?? '', memo: b.memo !== undefined ? String(b.memo ?? '').slice(0, 10000) : cur?.memo ?? '', tag: TAGS.includes(b.tag) ? b.tag : cur?.tag ?? 'idea',
    pinned: b.pinned !== undefined ? (b.pinned ? 1 : 0) : cur?.pinned ?? 0,
    business_id: b.business_id !== undefined ? await businessId(env, b.business_id) : cur?.business_id ?? null,
    folder_id: cur?.folder_id ?? null,
    variations: b.variations !== undefined ? JSON.stringify(noteVars(b.variations)) : cur?.variations ?? '[]',
  };
  let pos = null;   // a new position when the note moves into or out of a folder
  if (kind === 'note' && b.folder_id !== undefined && (+b.folder_id || null) !== v.folder_id) {
    const fid = +b.folder_id || null;
    if (fid) {
      const f = await noteById(env, fid);
      if (!f || f.kind !== 'folder') throw new HttpError(400, 'That folder no longer exists.');
      v.folder_id = fid; v.business_id = f.business_id ?? null;   // a note shares its folder's business
      pos = ((await env.DB.prepare('SELECT MAX(position) AS p FROM notes WHERE folder_id = ?').bind(fid).first())?.p ?? -1) + 1;   // goes last in the folder
    } else {
      pos = cur ? ((await noteById(env, cur.folder_id))?.position ?? 0) : 0;   // out of a folder: lands next to it
      v.folder_id = null;
    }
  } else if (kind === 'note' && b.folder_id === undefined && b.business_id !== undefined && v.folder_id && v.business_id !== cur.business_id) {
    v.folder_id = null; pos = 0;   // a note moved to another business leaves its folder
  }
  const t = now(), cols = Object.keys(v);
  if (id) {
    // RETURNING: the saved row comes back with the write, so an autosave is one read and one write.
    const row = await env.DB.prepare(`UPDATE notes SET ${cols.map(c => c + ' = ?').join(', ')}${pos != null ? ', position = ?' : ''}, updated_at = ? WHERE id = ? RETURNING *`).bind(...Object.values(v), ...(pos != null ? [pos] : []), t, id).first();
    // A folder's notes follow it to another business (one write per note in it, only when the business changes).
    if (kind === 'folder' && v.business_id !== cur.business_id) await env.DB.prepare('UPDATE notes SET business_id = ? WHERE folder_id = ?').bind(v.business_id, id).run();
    return json({ note: noteOut(row) });
  }
  const row = await env.DB.prepare(`INSERT INTO notes (${cols.join(', ')}, kind, position, created_at, updated_at) VALUES (${inList(cols.length)}, ?, ${pos != null ? '?' : '(SELECT COALESCE(MIN(position), 0) - 1 FROM notes)'}, ?, ?) RETURNING *`)
    .bind(...Object.values(v), kind, ...(pos != null ? [pos] : []), t, t).first();   // new cards go first
  return json({ note: noteOut(row) });
}
/**
 * A new folder made from cards dropped on each other (the first id is the card that was dropped on). The folder takes that
 * card's place, business and pin, and the cards go inside in the order given. Three statements, whatever the number of cards.
 */
async function folderFromNotes(env, b) {
  const ids = [...new Set(b.note_ids.map(Number).filter(Number.isInteger))].slice(0, 100);
  const found = new Map((await env.DB.prepare("SELECT id, business_id, position, pinned FROM notes WHERE kind = 'note' AND id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ids)).all()).results.map(r => [r.id, r]));
  const keep = ids.filter(i => found.has(i)), first = found.get(keep[0]);
  if (keep.length < 2) throw new HttpError(400, 'Those notes no longer exist.');
  const t = now();
  const f = await env.DB.prepare(`INSERT INTO notes (title, subject, body, memo, tag, pinned, business_id, folder_id, kind, position, created_at, updated_at)
    VALUES (?, '', '', '', 'idea', ?, ?, NULL, 'folder', ?, ?, ?) RETURNING *`).bind(str(b.title, 120) || 'New folder', first.pinned ? 1 : 0, first.business_id ?? null, first.position || 0, t, t).first();
  const moved = (await env.DB.prepare(`UPDATE notes SET folder_id = ?, business_id = ?, position = (SELECT j.key FROM json_each(?) j WHERE j.value = notes.id), updated_at = ?
    WHERE id IN (SELECT value FROM json_each(?)) RETURNING *`).bind(f.id, first.business_id ?? null, JSON.stringify(keep), t, JSON.stringify(keep)).all()).results;
  return json({ note: noteOut(f), moved: moved.map(noteOut) });
}
/** A copy of a note, right after the original (same position; ties keep the older card first). One statement. */
export async function duplicateNote(env, id) {
  const r = await env.DB.prepare(`INSERT INTO notes (title, subject, body, memo, tag, pinned, business_id, folder_id, variations, kind, position, created_at, updated_at)
    SELECT substr(CASE WHEN title = '' THEN 'Untitled' ELSE title END, 1, 113) || ' (copy)', subject, body, memo, tag, pinned, business_id, folder_id, variations, 'note', position, ?, ? FROM notes WHERE id = ? AND kind = 'note' RETURNING *`).bind(now(), now(), id).first();
  if (!r) throw new HttpError(404, 'Note not found.');
  return json({ note: noteOut(r) });
}
/**
 * Save a new order for the cards of one board or folder: ids in order. Only cards whose position changes are written.
 * With move: { id, business_id, folder_id } the card first goes to that business (a folder takes its notes along), and
 * without ids it lands first on that board.
 */
export async function orderNotes(env, b) {
  let note;
  if (b.move) {
    const cur = await noteById(env, +b.move.id || 0); if (!cur) throw new HttpError(404, 'Note not found.');
    let bid = await businessId(env, b.move.business_id), fid = cur.kind === 'note' ? +b.move.folder_id || null : null;
    if (fid) { const f = await noteById(env, fid); if (f?.kind === 'folder') bid = f.business_id ?? null; else fid = null; }
    const first = b.ids?.length ? null : ((await env.DB.prepare('SELECT MIN(position) AS p FROM notes WHERE business_id IS ? AND folder_id IS ?').bind(bid, fid).first())?.p ?? 1) - 1;
    note = await env.DB.prepare('UPDATE notes SET business_id = ?, folder_id = ?, position = COALESCE(?, position) WHERE id = ? RETURNING *').bind(bid, fid, first, cur.id).first();
    if (cur.kind === 'folder' && bid !== (cur.business_id ?? null)) await env.DB.prepare('UPDATE notes SET business_id = ? WHERE folder_id = ?').bind(bid, cur.id).run();
    note = noteOut(note);
  }
  const ids = [...new Set((b.ids || []).map(Number).filter(Number.isInteger))].slice(0, 1000);
  if (!ids.length) return json({ ok: true, updated: 0, note });
  const cur = new Map((await env.DB.prepare('SELECT id, position FROM notes WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids)).all()).results.map(r => [r.id, r.position]));
  const changed = ids.map((id, i) => [id, i]).filter(([id, i]) => cur.has(id) && cur.get(id) !== i);
  for (const part of chunk(changed.map(([id, i]) => env.DB.prepare('UPDATE notes SET position = ? WHERE id = ?').bind(i, id)), 100)) await env.DB.batch(part);
  return json({ ok: true, updated: changed.length, note });
}
/** Delete a note. Deleting a folder keeps its notes (they move out, next to where it was) unless opts.notes = 'delete'. */
export async function deleteNote(env, id, opts = {}) {
  const n = await noteById(env, id);
  if (n?.kind === 'folder') {
    await env.DB.batch([
      opts.notes === 'delete' ? env.DB.prepare('DELETE FROM notes WHERE folder_id = ?').bind(id) : env.DB.prepare('UPDATE notes SET folder_id = NULL, position = ? WHERE folder_id = ?').bind(n.position, id),
      env.DB.prepare('DELETE FROM notes WHERE id = ?').bind(id),
    ]);
  } else await env.DB.prepare('DELETE FROM notes WHERE id = ?').bind(id).run();
  return json({ ok: true });
}

/* ------------------------------------------------------------------ lead lists */
export async function getLists(env) {
  const [ls, mem] = await env.DB.batch([
    env.DB.prepare('SELECT l.id, l.name, l.created_at, (SELECT COUNT(*) FROM list_leads x WHERE x.list_id = l.id) AS n FROM lists l ORDER BY l.name COLLATE NOCASE'),
    env.DB.prepare('SELECT list_id, lead_id FROM list_leads'),
  ]);
  const members = {};
  for (const r of mem.results) (members[r.list_id] ||= []).push(r.lead_id);
  return json({ lists: ls.results.map(l => ({ id: l.id, name: l.name, count: l.n, created_at: l.created_at })), members });
}
export async function saveList(env, b, id) {
  const name = str(b.name, 80);
  if (!name) throw new HttpError(400, 'Give the list a name.');
  const t = now();
  if (id) await env.DB.prepare('UPDATE lists SET name = ?, updated_at = ? WHERE id = ?').bind(name, t, id).run();
  else id = (await env.DB.prepare('INSERT INTO lists (name, created_at, updated_at) VALUES (?, ?, ?) RETURNING id').bind(name, t, t).first()).id;
  return json({ list: { id, name } });
}
export async function deleteList(env, id) {
  await env.DB.batch([env.DB.prepare('DELETE FROM list_leads WHERE list_id = ?').bind(id), env.DB.prepare('DELETE FROM lists WHERE id = ?').bind(id)]);
  return json({ ok: true });
}
export async function listLeads(env, id, b) {
  if (!(await env.DB.prepare('SELECT id FROM lists WHERE id = ?').bind(id).first())) throw new HttpError(404, 'List not found.');
  const ids = [...new Set((b.ids || []).map(Number).filter(Number.isInteger))].slice(0, 20000);
  const t = now();
  const stmts = ids.map(l => b.remove ? env.DB.prepare('DELETE FROM list_leads WHERE list_id = ? AND lead_id = ?').bind(id, l) : env.DB.prepare('INSERT OR IGNORE INTO list_leads (list_id, lead_id, added_at) VALUES (?, ?, ?)').bind(id, l, t));
  for (const part of chunk(stmts, 400)) await env.DB.batch(part);
  await env.DB.prepare('UPDATE lists SET updated_at = ? WHERE id = ?').bind(t, id).run();
  return json({ ok: true, count: ids.length });
}

/* ------------------------------------------------------------------ runs */
// A job left "queued" with nothing claimed never really started (the request that made it stopped part way): it doesn't count.
const REAL_JOB = "NOT (status = 'queued' AND to_check = 0)";
async function activeJob(env, cid) {
  return env.DB.prepare(`SELECT id, status FROM searches WHERE kind = 'outreach' AND campaign_id = ? AND status IN ('queued','running') AND ${REAL_JOB} ORDER BY id DESC LIMIT 1`).bind(cid).first();
}
/** What every runner of one start needs, read and written once: skips, message versions, variants, follow-up steps, batches. */
async function sendPrep(env, c) {
  const t = now(), vs = await variantsOf(env, c.id);
  await env.DB.batch([
    // Driven by the few do-not-contact and directory-page leads (small partial indexes), not by every queued row.
    env.DB.prepare("UPDATE outreach SET status = 'skipped', reason = 'do not contact', updated_at = ? WHERE id IN (SELECT o.id FROM leads l CROSS JOIN outreach o ON o.lead_id = l.id WHERE l.status = 3 AND o.campaign_id = ? AND o.status = 'queued')").bind(t, c.id),
    env.DB.prepare("UPDATE outreach SET status = 'manual', reason = 'directory-page', updated_at = ? WHERE id IN (SELECT o.id FROM leads l CROSS JOIN outreach o ON o.lead_id = l.id WHERE l.site_status = 7 AND o.campaign_id = ? AND o.status = 'queued')").bind(t, c.id),
    env.DB.prepare('INSERT OR IGNORE INTO campaign_messages (campaign_id, version, subject, message, created_at) VALUES (?, ?, ?, ?, ?)').bind(c.id, c.msg_version || 1, c.subject, c.message, t),
    ...vs.map(v => env.DB.prepare('INSERT OR IGNORE INTO variant_messages (campaign_id, variant, version, subject, message, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(c.id, v.variant, v.msg_version || 1, v.subject || c.subject, v.message, t)),
  ]);
  return { vs, peers: await businessSenders(env, c, vs), formSteps: (await stepsOf(env, c.id)).filter(x => x.channel === 'form').map(x => x.step), plan: claimPlan(await batchesOf(env, c.id), t) };
}
/**
 * Pick which waiting leads a run sends, and as which profile, in memory: rows come oldest first, so the variants are
 * already evenly mixed (assignVariants spreads them by row id). Each lead goes out as its variant's profile with the most
 * room left today (taking turns on a tie); a lead none of them can take waits. Pure, so it's tested without a database.
 */
export function pickClaims(rows, groups, k, room = null) {
  const byVar = {};
  for (const g of groups) (byVar[g.variant] ||= { version: g.version, senders: [], turn: 0 }).senders.push(g.sender_id);
  const A = groups[0]?.variant || 'A', left = s => (room && s != null && s in room ? room[s] : Infinity);
  const out = [];
  for (const r of rows) {
    if (out.length >= k) break;
    const variant = byVar[r.variant || 'A'] ? r.variant || 'A' : A, v = byVar[variant], m = v.senders.length;
    // The profile with the most room left today (so runners started together, and earlier sends, even out); ties take turns.
    let best = -1;
    for (let i = 0; i < m; i++) { const j = (v.turn + i) % m; if (left(v.senders[j]) > 0 && (best < 0 || left(v.senders[j]) > left(v.senders[best]))) best = j; }
    if (best < 0) continue;   // every profile of this variant is full today
    const sid = v.senders[best]; v.turn = (best + 1) % m;
    if (room && sid != null && sid in room) room[sid]--;
    out.push({ id: r.id, variant, version: v.version, sender_id: sid, moved: variant !== (r.variant || 'A') });
  }
  return out;
}
const COOL_MS = 7 * 864e5;   // a lead another campaign of the same business (of yours) just reached waits this long
/** Create an outreach job. Send: claims queued rows. Test: marks rows to try without sending. Returns an error string or null.
 *  A send claims its rows in a fixed number of queries, however many variants and sender profiles the campaign has: each
 *  query used to cover one variant and profile, and with 60 profiles and 4 variants a run made hundreds of them, so the
 *  request ran out of its query allowance before it could start the runner. */
async function startJob(env, c, mode, count, perSender = null, parallel = false, prep = null, { spreadMs = null, gapMs = null, localH = null } = {}) {
  if (!parallel && await activeJob(env, c.id)) return { error: 'A run is already in progress for this campaign.' };
  const t = now();
  const job = await env.DB.prepare("INSERT INTO searches (kind, name, params, status, to_check, created_at, campaign_id) VALUES ('outreach', ?, ?, 'queued', 0, ?, ?) RETURNING id")
    .bind(`${mode === 'test' ? 'Test' : 'Send'}: ${c.name}`.slice(0, 80), JSON.stringify({ mode, campaign_id: c.id, ...(spreadMs != null ? { spread_ms: Math.round(spreadMs) } : {}), ...(gapMs != null ? { gap_ms: gapMs } : {}), ...(prep?.until ? { until: prep.until } : {}) }), t, c.id).first();
  let n;
  if (mode === 'test') {
    n = (await env.DB.prepare("UPDATE outreach SET test_job = ?, test_status = NULL, test_reason = NULL WHERE id IN (SELECT id FROM outreach WHERE campaign_id = ? AND status = 'queued' ORDER BY test_at IS NOT NULL, id LIMIT ?) RETURNING id").bind(job.id, c.id, count).all()).results.length;
  } else {
    const P = prep || await sendPrep(env, c);
    // Follow-ups that are due go first, so they're never stuck behind new leads.
    let fu = 0;
    if (P.formSteps.length) {
      // Each goes out as the profile that wrote first, and only while that profile has room left today.
      const due = (await env.DB.prepare(`SELECT id, sender_id FROM outreach WHERE campaign_id = ? AND next_at IS NOT NULL AND next_at <= ? AND status IN ('sent','submitted','sent_manual') AND step IN (${P.formSteps.join(',')}) AND lead_id NOT IN ${STOP} ORDER BY next_at LIMIT ?`).bind(c.id, t, Math.max(count * 3, 200)).all()).results, take = [];
      for (const r of due) {
        if (take.length >= count) break;
        const sid = r.sender_id ?? c.sender_id;
        if (perSender && sid in perSender) { if (perSender[sid] <= 0) continue; perSender[sid]--; }
        take.push(r.id);
      }
      if (take.length) fu = (await env.DB.prepare(`UPDATE outreach SET prev_status = status, status = 'sending', job_id = ?, next_at = NULL, attempt_at = NULL, attempts = attempts + 1, updated_at = ? WHERE id IN (SELECT value FROM json_each(?)) AND next_at IS NOT NULL AND status IN ('sent','submitted','sent_manual') RETURNING id`).bind(job.id, t, JSON.stringify(take)).all()).results.length;
    }
    n = fu;
    const want = count - fu;
    if (want > 0) {
      // New leads, oldest first, from open batches only (each part reads just its own id range). A few extra rows are read
      // in case some profiles are out of room today; a spread run looks a little further down the line, so it can send
      // first to the businesses that are open right now. A lead that another
      // campaign of the same business of yours reached this week waits its turn.
      const groups = variantGroups(c, P.vs), room = perSender || null, pool = localH == null ? want * 3 : Math.max(want * 3, 120);
      let rows = [];
      for (const seg of P.plan) {
        if (rows.length >= pool) break;
        const where = seg.batch == null ? 'o.batch_id IS NULL' : 'o.batch_id = ?';
        rows.push(...(await env.DB.prepare(`SELECT o.id, o.variant, o.sender_id${localH == null ? '' : ', l.region, l.lon'} FROM outreach o${localH == null ? '' : ' CROSS JOIN leads l ON l.id = o.lead_id'}
          WHERE o.campaign_id = ? AND o.status = 'queued' AND o.id BETWEEN ? AND ? AND ${where}
            AND NOT EXISTS (SELECT 1 FROM outreach x INDEXED BY outreach_lead WHERE x.lead_id = o.lead_id AND x.campaign_id != o.campaign_id AND (x.status = 'sending' OR x.sent_at >= ?)
              AND COALESCE(x.sender_id, (SELECT sender_id FROM campaigns WHERE id = x.campaign_id)) IN (${P.peers.map(Number).join(',') || 'NULL'}))
            AND NOT EXISTS (SELECT 1 FROM past_sends p WHERE p.lead_id = o.lead_id AND p.sent_at >= ? AND p.sender_id IN (${P.peers.map(Number).join(',') || 'NULL'}))
          ORDER BY o.id LIMIT ?`)
          .bind(c.id, seg.lo, seg.hi, ...(seg.batch == null ? [] : [seg.batch]), t - COOL_MS, t - COOL_MS, pool - rows.length).all()).results);
      }
      if (localH != null) rows = byLocalTime(rows, localH, commonOffset(rows));
      const picks = pickClaims(rows, groups, want, room ? { ...room } : null);
      if (picks.length) {
        // One write for the whole run. Ids and profile ids are integers from the database, so they're written into the
        // statement (D1 allows only about 100 bound values per query).
        const cs = (_, f) => `CASE id ${picks.map(p => `WHEN ${p.id} THEN ${f(p)}`).join(' ')} END`;
        const got = (await env.DB.prepare(`UPDATE outreach SET status = 'sending', job_id = ?, variant = ${cs('variant', p => (p.moved ? `'${p.variant.replace(/[^A-Z]/g, '')}'` : 'variant'))},
            msg_version = ${cs('v', p => +p.version || 1)}, sender_id = ${cs('s', p => (p.sender_id == null ? 'NULL' : +p.sender_id))}, attempt_at = NULL, attempts = attempts + 1, updated_at = ?
          WHERE id IN (${picks.map(p => +p.id).join(',')}) AND status = 'queued' RETURNING id, sender_id`).bind(job.id, t).all()).results;   // RETURNING counts only outreach rows
        if (room) for (const r of got) if (r.sender_id in room) room[r.sender_id]--;
        n += got.length;
      }
    }
  }
  if (!n) { await env.DB.prepare('DELETE FROM searches WHERE id = ?').bind(job.id).run(); return { error: null, empty: true }; }
  await env.DB.prepare('UPDATE searches SET to_check = ? WHERE id = ?').bind(n, job.id).run();
  const err = await dispatch(env, job.id);
  if (err) {
    await env.DB.batch([
      env.DB.prepare("UPDATE searches SET status = 'failed', error = ?, finished_at = ? WHERE id = ?").bind(err, now(), job.id),
      env.DB.prepare("UPDATE outreach SET status = CASE WHEN step > 1 THEN COALESCE(prev_status, 'sent') ELSE 'queued' END, next_at = CASE WHEN step > 1 THEN ? ELSE next_at END, job_id = NULL WHERE job_id = ? AND status = 'sending'").bind(now(), job.id),
    ]);
    return { error: err };
  }
  return { error: null, id: job.id, n };
}
/** Start sending up to n forms: a spread run of a planned size, or (fast) a run at the campaign's own speed. */
async function startRunners(env, c, n, perSender, { spreadMs = null, localH = null, until = null, fast = null } = {}) {
  const busy = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM searches WHERE status IN ('queued','running') AND kind = 'outreach' AND ${REAL_JOB}`).first()).n;
  const free = Math.max(1, MAX_RUNNERS - busy);
  let room = { ...(perSender || {}) }, parts = runnerSplit(n, free), gapMs = null;
  if (fast) {
    const p = planFast({ left: n, perMinute: c.per_minute, profiles: Object.values(room).filter(v => v > 0).length, once: fast.once, free });
    parts = p.parts; gapMs = p.gapMs; room = Object.fromEntries(Object.entries(room).map(([id, v]) => [id, Math.min(v, p.perProfile)]));
  }
  const out = { error: null, empty: false, runners: 0, n: 0 };
  const prep = { ...(await sendPrep(env, c)), until };
  for (const k of parts) {
    const r = await startJob(env, c, 'send', k, perSender ? room : null, true, prep, { spreadMs, gapMs, localH });
    if (r.error) { out.error = r.error; break; }
    if (r.empty) { out.empty = !out.runners; break; }
    out.runners++; out.n += r.n;
    if (r.n < k) break;   // nothing more is ready to send
  }
  return out;
}
export async function runCampaign(env, id, b) {
  const c = await env.DB.prepare('SELECT * FROM campaigns WHERE id = ?').bind(id).first();
  if (!c || c.status === 'archived') throw new HttpError(404, 'Campaign not found.');
  checkReady(c, await variantsOf(env, id));
  await assertSender(env, c);
  if (c.mode === 'manual' && b.mode !== 'test') throw new HttpError(409, 'This is a manual campaign: its forms are sent from your Manual queue.');
  const mode = b.mode === 'test' ? 'test' : 'send';
  let count = Math.max(0, Math.floor(+b.count || 0));
  if (mode === 'test') count = Math.min(TEST_MAX, count || 10);
  else {
    if (await activeJob(env, c.id)) throw new HttpError(409, 'A run is already in progress for this campaign.');
    const hold = await usageGuard(env);
    if (hold) throw new HttpError(409, `Today's Cloudflare usage is at ${hold.pct}%, so campaigns wait until ${resetLabel(hold.until)}. You can change that limit on the Usage page.`);
    const L = await limitsFor(env, c);
    if (L.campaignLeft <= 0) throw new HttpError(409, `Today's limit of ${L.campaignCap} is reached. Raise the daily limit in Settings to send more today.`);
    if (L.toolLeft <= 0) throw new HttpError(409, `The tool-wide limit of ${L.toolCap} forms a day is reached. It resets at midnight Pacific.`);
    if (L.senderLeft <= 0) throw new HttpError(409, `Its sender profiles have sent their daily limit (${L.senderCap} a day together). Raise a profile's limit or add a profile to send more today.`);
    // Send now: what today's limits still allow (or the number asked for), at the campaign's speed, for up to 4 hours.
    count = Math.min(count || Infinity, L.campaignLeft, L.senderLeft, L.toolLeft);
  }
  const r = mode === 'test' ? await startJob(env, c, mode, count) : await startRunners(env, c, count, (await limitsFor(env, c)).perSender, { fast: { once: true } });
  if (r.empty) {
    const waiting = mode === 'send' && (await batchesOf(env, id)).some(bt => !batchOpen(bt, now()));
    throw new HttpError(409, waiting ? 'Nothing is ready to send: the leads still queued are in a batch on hold or scheduled for later. Start that batch first.' : 'Nothing queued. Add leads to this campaign first.');
  }
  if (r.error) throw new HttpError(r.error.startsWith('A run') ? 409 : 502, r.error);
  return getCampaign(env, id);
}

/** Scheduler: start the next batch for an active campaign if it's inside its sending window and under today's limit. */
function ptNow(at = now()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: 'numeric', hourCycle: 'h23', weekday: 'short' }).formatToParts(new Date(at)).map(x => [x.type, x.value]));
  return { hour: +p.hour, minute: +p.minute, day: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}
// Forms sent today plus forms in flight, as two index-friendly counts (an OR here would read the whole table on every tick).
/** Forms each sender profile has sent today, plus any being sent right now: one pass over today's sends (the sent-time
 *  index), not one query per profile, so it costs the same with 3 profiles or 300. */
async function sentTodayBySender(env, day) {
  const [a, b, p] = await env.DB.batch([
    env.DB.prepare("SELECT sender_id AS id, COUNT(*) AS n FROM outreach INDEXED BY outreach_sent WHERE sent_at >= ? AND status IN ('sent','submitted','sent_manual') GROUP BY sender_id").bind(day),
    env.DB.prepare("SELECT sender_id AS id, COUNT(*) AS n FROM outreach WHERE status = 'sending' GROUP BY sender_id"),
    env.DB.prepare('SELECT sender_id AS id, COUNT(*) AS n FROM past_sends WHERE sent_at >= ? GROUP BY sender_id').bind(day),   // from campaigns deleted since
  ]);
  const by = {}; for (const r of [...a.results, ...b.results, ...p.results]) if (r.id != null) by[r.id] = (by[r.id] || 0) + r.n;
  return by;
}
const sentSince = (filter = '') => `((SELECT COUNT(*) FROM outreach o WHERE o.sent_at >= ? AND o.status IN ('sent','submitted','sent_manual')${filter}) + (SELECT COUNT(*) FROM outreach o WHERE o.status = 'sending'${filter}))`;
/** Tool-wide sending settings: the daily cap across all campaigns, and the share of Cloudflare's daily rows to stop at. */
export async function outreachSettings(env) {
  let v = {}; try { v = JSON.parse((await env.DB.prepare("SELECT v FROM meta WHERE k = 'outreach_settings'").first())?.v || '{}'); } catch { /* defaults */ }
  return { daily_cap: Number.isFinite(+v.daily_cap) && +v.daily_cap > 0 ? Math.min(10000, Math.floor(+v.daily_cap)) : TOOL_CAP, usage_stop: stopPct(v.usage_stop) };
}
export async function saveOutreachSettings(env, b) {
  const cur = await outreachSettings(env);
  const next = { daily_cap: b.daily_cap !== undefined ? Math.max(1, Math.min(10000, Math.floor(+b.daily_cap || 0))) : cur.daily_cap, usage_stop: b.usage_stop !== undefined ? stopPct(b.usage_stop) : cur.usage_stop };
  await env.DB.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('outreach_settings', ?)").bind(JSON.stringify(next)).run();
  return json({ settings: next, ...(b.daily_cap !== undefined ? await limitsSummary(env) : {}) });
}
/** Every limit that applies to a campaign right now: its own daily limit, each of its sender profiles' daily limit, and the tool-wide cap. */
async function limitsFor(env, c, at = now()) {
  const day = ptMidnight(new Date(at)), set = await outreachSettings(env);
  const sids = [...new Set(variantGroups(c, await variantsOf(env, c.id)).map(g => g.sender_id).filter(Boolean))];
  const [camp, tool, prof] = await env.DB.batch([
    env.DB.prepare(`SELECT ${sentSince(' AND o.campaign_id = ?')} AS n`).bind(day, c.id, c.id),
    env.DB.prepare(`SELECT ${sentSince()} + (SELECT COUNT(*) FROM past_sends WHERE sent_at >= ?) AS n`).bind(day, day),
    env.DB.prepare('SELECT id, label, first_name, last_name, daily_max FROM senders WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(sids)),
  ]);
  const today = sids.length ? await sentTodayBySender(env, day) : {};
  const campSent = camp.results[0].n, toolSent = tool.results[0].n, P = Object.fromEntries(prof.results.map(r => [r.id, r]));
  // Each profile sends up to its own daily limit, counted across every campaign that uses it.
  const perSender = {}, detail = []; let senderCap = 0, senderLeft = 0;
  sids.forEach((id, i) => {
    const sent = today[id] || 0, p = P[id] || {}, cap = profileCap(p.daily_max), left = Math.max(0, cap - sent);
    perSender[id] = left; senderCap += cap; senderLeft += left;
    detail.push({ id, name: p.label || `${p.first_name || ''} ${p.last_name || ''}`.trim(), sent, cap, left });
  });
  const cap = campaignCap(c.daily_limit, sids.map(id => P[id]?.daily_max));
  return { campSent, campaignCap: cap, campaignAuto: !(+c.daily_limit > 0), campaignLeft: cap - campSent, senderCap, senderLeft, perSender, senders: sids.length, toolCap: set.daily_cap, toolLeft: set.daily_cap - toolSent, toolSent, detail };
}
/** The campaign's day at a glance: what it can still send today, what limits it, and when its waiting leads should be done. */
export async function campaignToday(env, id) {
  const c = await env.DB.prepare('SELECT * FROM campaigns WHERE id = ?').bind(id).first();
  if (!c) throw new HttpError(404, 'Campaign not found.');
  const L = await limitsFor(env, c);
  const queued = (await env.DB.prepare("SELECT COALESCE(SUM(n), 0) AS n FROM outreach_counts WHERE campaign_id = ? AND k = 'queued'").bind(id).first()).n;
  const canToday = Math.max(0, Math.min(L.campaignLeft, L.senderLeft, L.toolLeft));
  const limitBy = canToday === Math.max(0, L.campaignLeft) ? 'campaign' : canToday === Math.max(0, L.toolLeft) ? 'tool' : 'senders';
  // Finish estimate: today's room, then a full day's room on each sending day (a year at most).
  const { hour, minute, day: wd } = ptNow(); let left = queued, d = 0, finish = null, sendDays = 0;
  // Fast: a short sending day fits only so many forms at the campaign's speed.
  const hourly = c.pace === 'fast' ? realSpeed(c.per_minute, L.senders) * 60 : Infinity;
  const full = Math.min(L.campaignCap, L.toolCap, L.senderCap, hourly * (c.window_end - c.window_start));
  while (left > 0 && d < 366 && full > 0) {
    if (c.weekdays.includes(String((wd + d) % 7))) {
      const room = d === 0 ? Math.min(canToday, hourly * Math.max(0, c.window_end - Math.max(hour + minute / 60, c.window_start)) || 0) : full;
      if (room > 0) { left -= room; sendDays++; }
      if (left <= 0) finish = ptMidnight() + d * 864e5;
    }
    d++;
  }
  return json({ mode: c.mode || 'auto', status: c.status, daily_limit: L.campaignCap, auto: L.campaignAuto, campaign_sent: L.campSent, can_today: canToday, limit_by: limitBy, queued,
    tool: { cap: L.toolCap, sent: L.toolSent }, senders: L.detail, in_window: inWindow(c), window_end: c.window_end, next_at: c.pace !== 'fast' && c.next_send_at > now() ? c.next_send_at : null, ready: c.status === 'active' && canToday && queued ? await readyToday(env, c, now()) : null, hold: c.status === 'active' && c.mode !== 'manual' && queued ? (await usageHold(env)).hold : null, finish, send_days: sendDays });
}
export async function limitsSummary(env) {
  const day = ptMidnight(), set = await outreachSettings(env);
  const [tool, sd] = await env.DB.batch([env.DB.prepare(`SELECT ${sentSince()} + (SELECT COUNT(*) FROM past_sends WHERE sent_at >= ?) AS n`).bind(day, day), env.DB.prepare('SELECT id, daily_max FROM senders WHERE archived = 0')]);
  const today = sd.results.length ? await sentTodayBySender(env, day) : {};
  return { tool: { cap: set.daily_cap, today: tool.results[0].n }, senders: sd.results.map(x => ({ id: x.id, today: today[x.id] || 0, cap: profileCap(x.daily_max) })) };
}
export function inWindow(c, at = now()) { const { hour, day } = ptNow(at); return c.weekdays.includes(String(day)) && hour >= c.window_start && hour < c.window_end; }
/** The part of today's tries that went out (some forms have a CAPTCHA or refuse), so the plan can allow for the rest. */
async function sendRate(env, cid, sent, day) {
  const tried = (await env.DB.prepare("SELECT COALESCE(SUM(checked), 0) AS n FROM (SELECT checked, created_at FROM searches WHERE campaign_id = ? AND kind = 'outreach' ORDER BY id DESC LIMIT 60) WHERE created_at >= ?").bind(cid, day).first()).n;
  return tried < 10 ? 1 : Math.max(0.3, Math.min(1, sent / tried));
}
/** Leads ready to go out today: queued leads in open batches, plus follow-up forms due before the window closes. */
async function readyToday(env, c, at) {
  const queued = (await env.DB.prepare("SELECT COALESCE(SUM(n), 0) AS n FROM outreach_counts WHERE campaign_id = ? AND k = 'queued'").bind(c.id).first()).n;
  // Leads in a held or scheduled batch wait: each such batch counts its own id range (index on campaign, status, id).
  const closed = (await batchesOf(env, c.id)).filter(bt => !batchOpen(bt, at) && bt.first_id != null);
  let waiting = 0;
  if (closed.length) for (const r of await env.DB.batch(closed.map(bt => env.DB.prepare("SELECT COUNT(*) AS n FROM outreach WHERE campaign_id = ? AND status = 'queued' AND id BETWEEN ? AND ? AND batch_id = ?").bind(c.id, bt.first_id, bt.last_id ?? bt.first_id, bt.id)))) waiting += r.results[0].n;
  const formSteps = (await stepsOf(env, c.id)).filter(x => x.channel === 'form').map(x => x.step);
  let due = 0;
  if (formSteps.length) {
    const end = ptMidnight(new Date(at)) + c.window_end * 36e5;
    due = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM outreach WHERE campaign_id = ? AND next_at IS NOT NULL AND next_at <= ? AND status IN ('sent','submitted','sent_manual') AND step IN (${formSteps.join(',')}) AND lead_id NOT IN ${STOP}`).bind(c.id, end).first()).n;
  }
  return Math.max(0, queued - waiting) + due;
}
/** The time zone most of the campaign's waiting leads are in, from a small sample of the next ones in line. */
async function leadsOffset(env, c) {
  const rows = (await env.DB.prepare("SELECT l.region, l.lon FROM outreach o JOIN leads l ON l.id = o.lead_id WHERE o.campaign_id = ? AND o.status = 'queued' ORDER BY o.id LIMIT 60").bind(c.id).all()).results;
  return commonOffset(rows);
}
/**
 * Scheduler, for one active campaign (every 10 minutes, and right away when it's started, resumed or gets new leads).
 * Spread (default): small runs at irregular times, each sending its share of what's left today (see planRun).
 * Fast: everything the limits allow today, right away, across parallel runners.
 * campaigns.next_send_at is both when the next spread run is due and the lock: a caller first moves it forward in one
 * conditional write, so the 10-minute check, a resume and new leads arriving at the same moment can't start two runs.
 */
export async function tickCampaign(env, c, at = now()) {
  if (c.status !== 'active' || c.mode === 'manual' || !inWindow(c, at) || (c.start_at && c.start_at > at)) return null;
  if (c.next_send_at && c.next_send_at > at) return null;   // not time for its next run yet
  if (await activeJob(env, c.id)) return null;
  if (!(await env.DB.prepare('SELECT 1 FROM senders WHERE id = ? AND archived = 0').bind(c.sender_id).first())) return null;   // its profile was removed: pick another in Settings
  if (await usageGuard(env, at)) return null;   // today's Cloudflare rows are nearly used up: it goes on by itself after midnight UTC
  const t = ptNow(at), nowH = t.hour + t.minute / 60, fast = c.pace === 'fast';
  // Spread: the day's first run starts at a random time in the window's first 25 minutes, not on the hour.
  const open = ptMidnight(new Date(at)) + c.window_start * 36e5, close = at + Math.round((c.window_end - nowH) * 36e5);
  const firstAt = !fast && (c.next_send_at || 0) < open && nowH < c.window_start + 0.5 ? open + Math.random() * 25 * 6e4 : 0;
  const hold = firstAt > at ? Math.round(firstAt) : at + LEASE_MS;
  const won = await env.DB.prepare('UPDATE campaigns SET next_send_at = ? WHERE id = ? AND COALESCE(next_send_at, 0) <= ? RETURNING id').bind(hold, c.id, at).first();
  if (!won || firstAt > at) return null;   // another caller took this slot, or the day's first run is set for a few minutes from now
  const setNext = v => env.DB.prepare('UPDATE campaigns SET next_send_at = ? WHERE id = ? AND next_send_at = ?').bind(Math.round(v), c.id, hold).run();
  try {
    const L = await limitsFor(env, c, at);
    const room = Math.max(0, Math.min(L.campaignLeft, L.senderLeft, L.toolLeft));
    if (fast) {
      const r = room > 0 ? await startRunners(env, c, room, L.perSender, { until: close, fast: {} }) : null;
      await setNext(at);
      return r && r.error && !r.error.startsWith('A run') ? r.error : null;
    }
    const ready = room > 0 ? await readyToday(env, c, at) : 0, left = Math.min(room, ready);
    const p = planRun({ left, want: left < ready ? Math.min(ready, left / await sendRate(env, c.id, L.campSent, ptMidnight(new Date(at)))) : left, nowH, endH: c.window_end, off: left ? await leadsOffset(env, c) : 0 });
    if (p.n <= 0) { await setNext(at); return null; }   // nothing to send now: look again at the next check
    // Sender profiles take turns: each sends only its share of this run (a few forms), so none sends back to back for long.
    const nS = Object.keys(L.perSender).length || 1, cap = Math.max(2, Math.ceil(p.n / nS) + 1);
    const per = Object.fromEntries(Object.entries(L.perSender).map(([id, v]) => [id, Math.min(v, cap)]));
    const r = await startRunners(env, c, p.n, per, { spreadMs: p.spreadMin * 6e4, localH: nowH, until: close });
    // The next run: a minute early, so the 10-minute check that falls just after it isn't missed.
    // Leads are waiting but none may go yet (another campaign reached them this week): look again in half an hour.
    await setNext(r.n ? at + (p.gapMin - 1) * 6e4 : r.empty ? at + 29 * 6e4 : at);
    return r.error && !r.error.startsWith('A run') ? r.error : null;
  } catch (e) { await setNext(at).catch(() => {}); throw e; }
}
/** Due steps that need a person: calls (any campaign) and every step of a manual campaign go to the Manual queue. */
async function promoteDue(env, c) {
  const steps = await stepsOf(env, c.id); if (!steps.length) return;
  const toQueue = steps.filter(x => x.channel !== 'form' || c.mode === 'manual').map(x => x.step);
  if (!toQueue.length) return;
  // The task's reason is its type (call, email, sms, voicedrop); form steps of a manual campaign are 'followup'.
  const reasonCase = 'CASE step ' + steps.map(x => `WHEN ${x.step} THEN '${x.channel === 'form' ? 'followup' : x.channel}'`).join(' ') + " ELSE 'followup' END";
  await env.DB.prepare(`UPDATE outreach SET prev_status = status, status = 'manual', reason = ${reasonCase}, next_at = NULL, updated_at = ?
    WHERE campaign_id = ? AND next_at IS NOT NULL AND next_at <= ? AND status IN ('sent','submitted','sent_manual') AND step IN (${toQueue.join(',')}) AND lead_id NOT IN ${STOP}`).bind(now(), c.id, now()).run();
}
/** Once: forms that failed or were skipped before this change go to the Manual queue too. */
async function requeueOld(env) {
  if (await env.DB.prepare("SELECT 1 FROM meta WHERE k = 'requeue_failed_v1'").first()) return;
  const rows = (await env.DB.prepare(`SELECT o.id, o.lead_id FROM outreach o JOIN campaigns c ON c.id = o.campaign_id JOIN leads l ON l.id = o.lead_id
    WHERE (o.status = 'failed' OR (o.status = 'skipped' AND o.reason = 'directory-page')) AND o.step = 1 AND o.sent_at IS NULL AND c.status != 'archived' AND l.status NOT IN (3,4)`).all()).results;   // only what the robot failed or skipped (your own skips stay skipped)
  for (const part of chunk(rows, 90)) await env.DB.prepare(`UPDATE outreach SET status = 'manual', updated_at = ? WHERE id IN (${inList(part.length)})`).bind(now(), ...part.map(r => r.id)).run();
  await setLeadStatus(env, [...new Set(rows.map(r => r.lead_id))], 1, [0]);
  await env.DB.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('requeue_failed_v1', ?)").bind(String(rows.length)).run();
}
export async function runSchedules(env) {
  try { await requeueOld(env); } catch (e) { console.error('requeue', e); }
  const r = await env.DB.prepare("SELECT * FROM campaigns WHERE status = 'active'").all();
  for (const c of r.results) { try { await promoteDue(env, c); await tickCampaign(env, c); } catch (e) { console.error('campaign tick', c.id, e); } }
}
/** Rows left "sending" by a job that ended: requeue if the job never started, otherwise send to the manual queue to check. */
export async function settleJobs(env) {
  // Driven by the few rows in flight (a small index on status = 'sending'), each checking its own job by id. Every
  // 10 minutes, so it must not read the outreach table or the list of past runs.
  const ended = "EXISTS (SELECT 1 FROM searches s WHERE s.id = outreach.job_id AND s.kind = 'outreach' AND s.status IN ('failed','cancelled','done'))";
  if (!(await env.DB.prepare(`SELECT 1 FROM outreach INDEXED BY outreach_sender_sending WHERE status = 'sending' AND ${ended} LIMIT 1`).first())) return;   // the usual case: nothing to settle
  await env.DB.batch([
    keepSends(env, `o.status = 'sending' AND o.attempt_at IS NOT NULL AND ${ended.replace('outreach.job_id', 'o.job_id')}`),   // may have gone out
    env.DB.prepare(`UPDATE outreach INDEXED BY outreach_sender_sending SET status = CASE WHEN step > 1 THEN COALESCE(prev_status, 'sent') ELSE 'queued' END, next_at = CASE WHEN step > 1 THEN ? ELSE next_at END, job_id = NULL WHERE status = 'sending' AND attempt_at IS NULL AND ${ended}`).bind(now()),
    env.DB.prepare(`UPDATE outreach INDEXED BY outreach_sender_sending SET status = 'manual', reason = 'interrupted', updated_at = ? WHERE status = 'sending' AND ${ended}`).bind(now()),
  ]);
}
/** Once a day (the first background run after 3 AM Pacific): recount outreach_counts from the rows themselves, in case
 *  anything ever changed outreach without its triggers. One pass over outreach a day instead of one per page view. */
export async function recountDaily(env) {
  if (ptNow().hour !== 3) return;
  const day = String(ptMidnight());
  if ((await env.DB.prepare("SELECT v FROM meta WHERE k = 'counts_recount'").first())?.v === day) return;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM outreach_counts'),
    env.DB.prepare('INSERT INTO outreach_counts (campaign_id, k, n) SELECT campaign_id, status, COUNT(*) FROM outreach GROUP BY campaign_id, status'),
    env.DB.prepare("INSERT INTO outreach_counts (campaign_id, k, n) SELECT campaign_id, '@next', COUNT(*) FROM outreach WHERE next_at IS NOT NULL GROUP BY campaign_id"),
    env.DB.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('counts_recount', ?)").bind(day),
  ]);
}

/* ------------------------------------------------------------------ runner endpoints */
export async function runnerItems(env, s, params) {
  const c = await env.DB.prepare('SELECT * FROM campaigns WHERE id = ?').bind(params.campaign_id).first();
  const sender = c && c.sender_id ? await env.DB.prepare('SELECT * FROM senders WHERE id = ?').bind(c.sender_id).first() : null;
  if (!c || !sender) throw new HttpError(409, 'The campaign or its sender profile is missing.');
  const where = params.mode === 'test' ? 'o.test_job = ?' : "o.job_id = ? AND o.status = 'sending'";
  const r = await env.DB.prepare(`SELECT o.id AS oid, o.step, o.variant, o.msg_version, o.sender_id, l.id AS lead_id, l.name, l.short_name, l.city, l.region, l.postal, l.country, l.website, COALESCE(o.form_url, l.form_url) AS form_url, l.category, l.platform, l.site_ms, l.site_status, l.rating, l.reviews, l.founded, l.hours, l.chat, l.ads, i.name AS industry
    FROM outreach o JOIN leads l ON l.id = o.lead_id LEFT JOIN industries i ON i.id = l.industry_id WHERE ${where} ORDER BY o.id`).bind(s.id).all();
  // Names not cleaned yet (a lead added right after its search): clean them now, so the message uses the cleaned name.
  await fillNames(env, r.results);
  // Variant texts: the version each lead was claimed with (a later edit doesn't change a batch already on its way).
  const vs = Object.fromEntries((await variantsOf(env, c.id)).map(v => [v.variant, v]));
  const vm = {}; for (const x of (await env.DB.prepare('SELECT variant, version, subject, message FROM variant_messages WHERE campaign_id = ?').bind(c.id).all()).results) vm[`${x.variant}:${x.version}`] = x;
  const textFor = x => {
    if (!x.variant || x.variant === 'A' || (params.mode !== 'test' && x.step > 1)) return null;
    const t = vm[`${x.variant}:${x.msg_version}`] || vs[x.variant]; if (!t) return null;
    return { subject: t.subject || c.subject, message: t.message };
  };
  // Every sender profile in this batch (a lead keeps the profile of its variant, follow-ups included).
  const sids = [...new Set([c.sender_id, ...r.results.map(x => x.sender_id).filter(Boolean)])];
  const senders = {}; for (const x of (await env.DB.prepare('SELECT * FROM senders WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(sids)).all()).results) senders[x.id] = senderOut(x);
  return json({
    // Spread pace: the runner starts its forms one by one, at uneven gaps, over the time this run was planned for (runs
    // started before per-run spreading keep the old 7 minutes). Fast pace and "Send now": the same, at a fixed speed.
    gap_ms: params.mode === 'test' ? 0 : +params.gap_ms || 0,
    spread_ms: params.mode === 'test' ? 0 : +params.gap_ms > 0 ? params.gap_ms * r.results.length : Number.isFinite(+params.spread_ms) && params.spread_ms != null ? Math.max(0, +params.spread_ms) : 7 * 60e3,
    mode: params.mode, campaign: { id: c.id, subject: c.subject, message: c.message, file_template: c.file_template,
      steps: Object.fromEntries((await stepsOf(env, c.id)).map(x => [x.step, { subject: x.subject || c.subject, message: x.message }])) },
    sender: senderOut(sender), senders,
    items: (params.mode === 'test' ? r.results : interleave(r.results, x => x.sender_id ?? c.sender_id)).map(x => ({ oid: x.oid, step: params.mode === 'test' ? 1 : x.step || 1, variant: x.variant || 'A', sender_id: senders[x.sender_id] ? x.sender_id : c.sender_id, text: textFor(x),
      lead: { name: x.name, short_name: x.short_name || null, city: x.city, state: x.region, zip: x.postal, country: x.country, website: x.website, form_url: x.form_url, category: x.category, industry: x.industry,
        rating: x.rating, reviews: x.reviews, founded: x.founded, hours: x.hours, chat: x.chat, ads: x.ads } })),
  });
}
// Skips that are a decision, not a problem: these stay skipped. Every other robot failure or skip goes to the Manual queue.
// Skips that stay skipped: the team's own choices (do not contact, replied, contacted, skipped or site down by hand).
// The robot never got to the form (nothing was filled or sent), at a site whose form was seen when it was scraped: that's
// about this visit, not the site. The lead waits in the queue for one more visit in a later run, then it's yours.
const VISIT_FAILED = ['no-form', 'site-blocked', 'site-too-slow', 'site-unreachable', 'browser-crashed'];
const SECOND_TRY = 'second-try';
// Everything else the robot couldn't send, a "no solicitation" notice included, goes to the Manual queue with its reason.
const FINAL_SKIPS = ['do not contact', 'replied', 'already contacted', 'skipped by you', 'site did not load'];
const toYou = (st, reason) => st === 'failed' || st === 'ready' || (st === 'skipped' && !FINAL_SKIPS.includes(reason));
const RESULT = { confirmed: 'sent', submitted: 'submitted', manual: 'manual', failed: 'failed', ready: 'ready', skipped: 'skipped' };
export async function runnerResult(env, s, params, b) {
  const oid = +b.oid, t = now();
  const st = RESULT[b.status] || 'failed';
  const reason = b.reason ? str(b.reason, 120) : null, evidence = b.evidence ? str(b.evidence, 300) : null;
  const formUrl = b.form_url && /^https?:\/\//.test(b.form_url) ? str(b.form_url, 500) : null;
  const answers = b.answers ? str(b.answers, 600) : null;
  // The robot saw the form in a real browser: its finding replaces the quicker website check's label.
  const fixLabel = async () => {
    const o = await env.DB.prepare('SELECT lead_id FROM outreach WHERE id = ?').bind(oid).first(); if (!o) return;
    const L = await env.DB.prepare('SELECT form_status, captcha, robot_fail FROM leads WHERE id = ?').bind(o.lead_id).first(); if (!L) return;
    if (L.robot_fail && ['sent', 'submitted'].includes(st)) await env.DB.prepare('UPDATE leads SET robot_fail = NULL WHERE id = ?').bind(o.lead_id).run();   // it works now
    let form = null, cap = L.captcha;
    if (st === 'manual' && b.reason === 'captcha') { form = 1; cap = str(b.captcha, 40) || 'reCAPTCHA'; }
    else if (['sent', 'submitted', 'ready'].includes(st)) { form = 0; cap = null; }
    if (form === null || (form === L.form_status && cap === L.captcha)) return;
    const seq = await reserveSeq(env, 1);
    await env.DB.prepare('UPDATE leads SET form_status = ?, captcha = ?, form_url = COALESCE(?, form_url), seq = ?, updated_at = ? WHERE id = ?').bind(form, cap, formUrl, seq, t, o.lead_id).run();
  };
  if (params.mode === 'test') {
    const testSt = st === 'ready' ? 'ready' : st === 'manual' ? 'manual' : 'failed';
    await env.DB.batch([
      env.DB.prepare('UPDATE outreach SET test_status = ?, test_reason = ?, test_at = ?, form_url = COALESCE(?, form_url), evidence = CASE WHEN status = \'queued\' THEN ? ELSE evidence END, answers = CASE WHEN status = \'queued\' THEN ? ELSE answers END WHERE id = ? AND test_job = ?').bind(testSt, testSt === 'ready' ? null : reason, t, formUrl, evidence, answers, oid, s.id),
      env.DB.prepare('UPDATE searches SET checked = checked + 1, heartbeat_at = ? WHERE id = ?').bind(t, s.id),
    ]);
  } else {
    // Also a form that was on its way when you paused, or when the run was thought to have stopped: its real result counts.
    const o = await env.DB.prepare("SELECT lead_id, sender_id, step, prev_status, reason, status FROM outreach WHERE id = ? AND job_id = ? AND (status = 'sending' OR (status = 'manual' AND reason = 'interrupted'))").bind(oid, s.id).first();
    if (o && o.status === 'manual') await env.DB.prepare('DELETE FROM past_sends WHERE lead_id = ? AND sender_id = COALESCE(?, (SELECT sender_id FROM campaigns WHERE id = ?)) AND sent_at = (SELECT attempt_at FROM outreach WHERE id = ?)').bind(o.lead_id, o.sender_id, params.campaign_id, oid).run();
    if (o && o.step > 1 && !SENT.includes(st)) {
      // A follow-up that didn't go out: to the Manual queue (CAPTCHA, a failure, a skip), unless the site asks not to be pitched.
      const toManual = st === 'manual' || toYou(st, b.reason);
      await env.DB.batch([
        env.DB.prepare('UPDATE outreach SET status = ?, reason = ?, form_url = COALESCE(?, form_url), next_at = NULL, updated_at = ? WHERE id = ?').bind(toManual ? 'manual' : (o.prev_status || 'sent'), toManual ? reason : null, formUrl, t, oid),
        env.DB.prepare('UPDATE searches SET checked = checked + 1, heartbeat_at = ? WHERE id = ?').bind(t, s.id),
      ]);
      await logEvent(env, { id: oid, lead_id: o.lead_id, campaign_id: params.campaign_id, step: o.step }, toManual ? 'manual' : 'failed', reason);
    } else if (o && st === 'failed' && VISIT_FAILED.includes(b.reason) && o.reason !== SECOND_TRY
      && await env.DB.prepare('SELECT 1 FROM leads WHERE id = ? AND form_status = 0 AND status NOT IN (3,4)').bind(o.lead_id).first()) {
      await env.DB.batch([
        env.DB.prepare("UPDATE outreach SET status = 'queued', reason = ?, job_id = NULL, attempt_at = NULL, updated_at = ? WHERE id = ?").bind(SECOND_TRY, t, oid),
        env.DB.prepare('UPDATE searches SET checked = checked + 1, heartbeat_at = ? WHERE id = ?').bind(t, s.id),
      ]);
    } else if (o) {
      // Failed or skipped by the robot: it's yours to send from the Manual queue (no other automatic retry, so no extra runs).
      // A lead marked do not contact (or replied) while it was being sent never goes to Manual.
      const stop = !SENT.includes(st) && await env.DB.prepare('SELECT status FROM leads WHERE id = ? AND status IN (3,4)').bind(o.lead_id).first();
      const final = stop ? 'skipped' : toYou(st, b.reason) ? 'manual' : st;
      const why = stop ? (stop.status === 3 ? 'do not contact' : 'replied') : reason;
      await env.DB.batch([
        env.DB.prepare('UPDATE outreach SET status = ?, reason = ?, evidence = ?, answers = ?, form_url = COALESCE(?, form_url), sent_at = ?, updated_at = ? WHERE id = ?')
          .bind(final, final === 'sent' ? null : why, evidence, answers, formUrl, SENT.includes(final) ? t : null, t, oid),
        env.DB.prepare('UPDATE searches SET checked = checked + 1, heartbeat_at = ? WHERE id = ?').bind(t, s.id),
      ]);
      if (SENT.includes(final)) { await setLeadStatus(env, [o.lead_id], 2, [0, 1]); await afterSent(env, oid, final, evidence); }
      else { await logEvent(env, { id: oid, lead_id: o.lead_id, campaign_id: params.campaign_id, step: 1 }, final, reason); }
    }
  }
  await fixLabel().catch(e => console.error('label fix', e));
  const cur = await env.DB.prepare('SELECT status FROM searches WHERE id = ?').bind(s.id).first();
  return json({ ok: true, stop: cur.status === 'cancelled' });
}
// A filled form that still didn't go through: a sign the message or the engine has a problem (not just a site without a form).
const FILLED_FAIL = ['validation-error', 'fields-still-invalid', 'no-response', 'no-confirmation', 'gave-up-after-retries', 'submit-not-clickable', 'no-submit-button'];
async function autoPause(env, cid, why) {
  await env.DB.batch([
    env.DB.prepare("UPDATE campaigns SET status = 'paused', updated_at = ? WHERE id = ? AND status = 'active'").bind(now(), cid),
    env.DB.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').bind('autopause:' + cid, JSON.stringify({ why, at: now() })),
  ]);
}
/** Is this campaign really failing? Judged on its latest filled forms, across runs, so one small bad run never stops a healthy one:
 *  12 forms are enough when almost none go through, otherwise about 40 with fewer than a third getting there. */
export const failing = (ok, all) => (all >= 12 && ok / all <= 0.1) || (all >= 40 && ok / all < 1 / 3);
/** After a send run: pause the campaign if its forms are not going through, or if two runs in a row failed. */
export async function checkRun(env, s, b) {
  let params = {}; try { params = JSON.parse(s.params || '{}'); } catch { /* none */ }
  if (params.mode === 'test' || !s.campaign_id) return;
  const c = await env.DB.prepare('SELECT id, status FROM campaigns WHERE id = ?').bind(s.campaign_id).first();
  if (!c || c.status !== 'active') return;
  const out = b.metrics?.counts?.outcome || {}, reasons = b.metrics?.counts?.reason || {};
  const ok = (out.confirmed || 0) + (out.submitted || 0), bad = FILLED_FAIL.reduce((a, k) => a + (reasons[k] || 0), 0);
  // The last runs are judged together (one small row per campaign).
  const blocked = reasons['blocked-by-spam-check'] || 0;
  if (ok + bad + blocked) {
    const k = 'recent:' + c.id; let last = []; try { last = JSON.parse((await env.DB.prepare('SELECT v FROM meta WHERE k = ?').bind(k).first())?.v || '[]'); } catch { /* start over */ }
    // Runs from the last 3 days, newest first: about 40 filled forms for what goes through, about 20 forms for spam filters.
    const keep = []; let n = 0, O = 0, F = 0, B = 0;
    for (const r of [[now(), ok, bad, blocked], ...last]) {
      if ((n >= 20 && O + F >= 40) || r[0] < now() - 3 * 864e5) break;
      keep.push(r);
      if (n < 20) { B += r[3]; n += r[1] + r[2] + r[3]; }
      if (O + F < 40) { O += r[1]; F += r[2]; }
    }
    const why = failing(O, O + F) ? `only ${O} of its last ${O + F} filled forms went through. The forms may be rejecting something in the message or sender profile. Check the failed results, then resume.`
      : n >= 20 && B / n >= 0.6 ? `spam filters turned away ${B} of its last ${n} forms. Sending more now would waste leads. Shorten the message, take out links, or lower the daily limit, then resume.` : null;
    await env.DB.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').bind(k, JSON.stringify(why ? [] : keep)).run();   // a resume starts with a clean slate
    if (why) return autoPause(env, c.id, why);
  }
  if (b.error) {
    const prev = await env.DB.prepare("SELECT status FROM searches WHERE kind = 'outreach' AND campaign_id = ? AND id < ? ORDER BY id DESC LIMIT 1").bind(c.id, s.id).first();
    if (prev && prev.status === 'failed') return autoPause(env, c.id, 'two sending runs in a row stopped early. Check the last error, then resume.');
  }
}
export async function runnerFinishOutreach(env, s, b = {}) {
  await checkRun(env, s, b).catch(e => console.error('auto-pause check', e));
  await env.DB.batch([
    keepSends(env, "o.job_id = ? AND o.status = 'sending' AND o.attempt_at IS NOT NULL", s.id),   // no result came: may have gone out
    env.DB.prepare("UPDATE outreach SET status = CASE WHEN step > 1 THEN COALESCE(prev_status, 'sent') ELSE 'queued' END, next_at = CASE WHEN step > 1 THEN ? ELSE next_at END, job_id = NULL WHERE job_id = ? AND status = 'sending' AND attempt_at IS NULL").bind(now(), s.id),
    env.DB.prepare("UPDATE outreach SET status = 'manual', reason = 'interrupted', updated_at = ? WHERE job_id = ? AND status = 'sending'").bind(now(), s.id),
  ]);
}
/** A fast run ended: the next one starts right away, so the speed stays steady (otherwise at the next 10-minute check). */
export async function nextFastRun(env, cid) {
  const c = await env.DB.prepare("SELECT * FROM campaigns WHERE id = ? AND status = 'active' AND pace = 'fast'").bind(cid).first();
  if (c) await tickCampaign(env, c);
}
export async function runnerStartItem(env, s, params, b) {
  if (params.until && now() >= params.until) return json({ ok: true, stop: true });   // your sending hours are over: the rest go back in the queue
  // Marked do not contact (or replied) after this run took the lead: a spread run can hold it for an hour. Never write to it.
  const L = params.mode === 'test' ? null : await env.DB.prepare("SELECT o.lead_id, o.step, l.status FROM outreach o JOIN leads l ON l.id = o.lead_id WHERE o.id = ? AND o.job_id = ? AND o.status = 'sending' AND l.status IN (3,4)").bind(+b.oid, s.id).first();
  if (L) {
    await env.DB.batch([
      env.DB.prepare("UPDATE outreach SET status = CASE WHEN step > 1 THEN COALESCE(prev_status, 'sent') ELSE 'skipped' END, reason = CASE WHEN step > 1 THEN NULL ELSE ? END, next_at = NULL, updated_at = ? WHERE id = ?").bind(L.status === 3 ? 'do not contact' : 'replied', now(), +b.oid),
      env.DB.prepare('UPDATE searches SET checked = checked + 1 WHERE id = ?').bind(s.id),
    ]);
    const cur = await env.DB.prepare('SELECT status FROM searches WHERE id = ?').bind(s.id).first();
    return json({ ok: true, skip: true, stop: cur.status === 'cancelled' });
  }
  if (params.mode !== 'test') await env.DB.prepare("UPDATE outreach SET attempt_at = ? WHERE id = ? AND job_id = ? AND status = 'sending'").bind(now(), +b.oid, s.id).run();
  const cur = await env.DB.prepare('SELECT status FROM searches WHERE id = ?').bind(s.id).first();
  return json({ ok: true, stop: cur.status === 'cancelled' });
}
export { LEAD_COLS };


/* ------------------------------------------------------------------ test-run review (accuracy answer key) */
const REVIEWS = ['right', 'wrong_fields', 'not_contact', 'correct_none', 'missed_form', 'captcha_ok', 'captcha_wrong'];
/** Runner: store a test-run screenshot (JPEG) for one form, kept 14 days. */
export async function runnerShot(env, s, params, req, url) {
  const oid = +url.searchParams.get('oid');
  if (params.mode !== 'test' || !oid) throw new HttpError(400, 'Screenshots are for test runs only.');
  const o = await env.DB.prepare('SELECT id FROM outreach WHERE id = ? AND test_job = ?').bind(oid, s.id).first();
  if (!o) throw new HttpError(404, 'Not in this run.');
  const buf = await req.arrayBuffer();
  if (buf.byteLength > 600000) throw new HttpError(413, 'Screenshot too large.');
  await env.KV.put('shot:' + oid, buf, { expirationTtl: 14 * 86400 });
  await env.DB.prepare('UPDATE outreach SET shot_at = ?, review = NULL, review_at = NULL WHERE id = ?').bind(now(), oid).run();
  return json({ ok: true });
}
export async function getShot(env, oid) {
  const b = await env.KV.get('shot:' + oid, { type: 'arrayBuffer' });
  if (!b) throw new HttpError(404, 'Screenshot expired or missing.');
  return new Response(b, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=86400' } });
}
/** Your verdict on one test result; recomputes the detection and field scores from the last 60 days of reviews. */
export async function reviewItem(env, oid, b) {
  if (!REVIEWS.includes(b.review)) throw new HttpError(400, 'Unknown verdict.');
  await env.DB.prepare('UPDATE outreach SET review = ?, review_at = ? WHERE id = ?').bind(b.review, now(), oid).run();
  const rows = (await env.DB.prepare('SELECT review, COUNT(*) AS n FROM outreach WHERE review IS NOT NULL AND review_at >= ? GROUP BY review').bind(now() - 60 * 864e5).all()).results;
  const n = Object.fromEntries(rows.map(r => [r.review, r.n])), g = k => n[k] || 0;
  const detOk = g('right') + g('wrong_fields') + g('correct_none') + g('captcha_ok'), detAll = detOk + g('not_contact') + g('missed_form') + g('captcha_wrong');
  const fillAll = g('right') + g('wrong_fields');
  const day = new Date().toISOString().slice(0, 10), put = (k, v) => env.DB.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').bind('score:' + k, JSON.stringify(v));
  const ops = [];
  if (detAll) ops.push(put('detection', { pct: Math.round(detOk / detAll * 1000) / 10, n: detAll, at: day }));
  if (fillAll) ops.push(put('fields', { pct: Math.round(g('right') / fillAll * 1000) / 10, n: fillAll, at: day }));
  if (ops.length) await env.DB.batch(ops);
  return json({ ok: true, reviewed: detAll });
}

/* ------------------------------------------------------------------ health alerts */
/** Problems worth your attention, shown in the app: failed runs, stalled campaigns, a full Manual queue. */
export async function healthAlerts(env, manual, have = {}) {
  const t = now(), out = [];
  const failed = (await env.DB.prepare(`SELECT s.id, s.error, c.name, c.id AS cid FROM searches s JOIN campaigns c ON c.id = s.campaign_id WHERE s.kind = 'outreach' AND s.status = 'failed' AND s.finished_at >= ? ORDER BY s.id DESC LIMIT 3`).bind(t - 864e5).all()).results;
  for (const f of failed) {
    const why = /stopped responding|did not start|crashed/i.test(f.error || '') ? 'the robot stopped partway. Leads it hadn\'t reached went back to the queue, and any form caught mid-send is in the Manual queue to check.' : String(f.error || 'unknown error').slice(0, 140);
    out.push({ level: 'bad', key: 'job-' + f.id, text: `A sending run for “${f.name}” stopped early: ${why}`, href: '#campaigns',
      kind: 'job', name: f.name, cid: f.cid, note: why.startsWith('the robot') ? 'Unsent leads are back in the queue.' : why });
  }
  // Stalled automatic campaigns: only the ones inside their sending hours with leads waiting are looked at further.
  const campaigns = have.campaigns || (await env.DB.prepare("SELECT * FROM campaigns WHERE status = 'active'").all()).results;
  const counts = have.counts || countsBy((await env.DB.prepare('SELECT campaign_id, k, n FROM outreach_counts WHERE n != 0').all()).results);
  let usage = null;
  for (const c of campaigns) {
    const queued = counts[c.id]?.queued || 0;
    if (c.status !== 'active' || (c.mode || 'auto') !== 'auto' || !queued || !inWindow(c) || (c.start_at && c.start_at > t)) continue;
    usage ||= await usageHold(env, t);
    if (usage.hold) continue;   // waiting on purpose: one line below says so
    if (await activeJob(env, c.id)) continue;
    const L = await limitsFor(env, c);
    if (L.campaignLeft <= 0 || L.senderLeft <= 0 || L.toolLeft <= 0) continue;
    // sent_at IS NOT NULL lets MAX() read one entry of the (campaign, sent time) index.
    const last = await env.DB.prepare(`SELECT (SELECT MAX(sent_at) FROM outreach WHERE campaign_id = ? AND sent_at IS NOT NULL) AS last_sent,
      (SELECT MAX(COALESCE(finished_at, created_at)) FROM searches WHERE campaign_id = ? AND kind = 'outreach') AS last_job`).bind(c.id, c.id).first();
    // The hour counts from when it could send again: the start of today's sending hours, or Cloudflare's reset.
    const since = Math.max(last?.last_sent || 0, last?.last_job || 0, c.updated_at || 0, ptMidnight(new Date(t)) + c.window_start * 36e5, usage.ended);
    if (t - since > 60 * 60000) out.push({ level: 'warn', key: 'stall-' + c.id, text: `“${c.name}” is in its sending hours with ${queued} leads waiting, but nothing has gone out for over an hour.`, href: `#campaign/${c.id}`,
      kind: 'stall', name: c.name, cid: c.id, note: `${queued} leads are waiting, but nothing went out for an hour.` });
  }
  if (usage?.hold) out.push({ level: 'warn', key: `usage-${usage.hold.until}`, text: `Campaigns are waiting: today's Cloudflare usage is at ${usage.hold.pct}%. They go on by themselves at ${resetLabel(usage.hold.until)}.`, href: '#usage',
    kind: 'usage', note: `Today's Cloudflare usage is at ${usage.hold.pct}%. They go on at ${resetLabel(usage.hold.until)}.` });
  // Same count as the Manual queue: only launched campaigns put work there (drafts and paused ones wait).
  manual ??= campaigns.reduce((n, c) => n + (c.status === 'active' ? counts[c.id]?.manual || 0 : 0), 0);
  if (manual >= 25) out.push({ level: 'warn', key: 'manual', text: `${manual} forms are waiting in your Manual queue.`, href: '#manual' });
  const paused = (await env.DB.prepare("SELECT id, name, v FROM campaigns c JOIN meta m ON m.k = 'autopause:' || c.id WHERE c.status = 'paused'").all()).results;
  for (const p of paused) {
    let why = '', at = ''; try { ({ why = '', at = '' } = JSON.parse(p.v)); } catch { /* plain */ }
    const note = why.split(/(?<=\.)\s/)[0];
    // The time is in the key, so clearing one pause never hides the next one.
    out.push({ level: 'bad', key: `autopause-${p.id}-${at}`, text: `“${p.name}” was paused automatically: ${why}`, href: `#campaign/${p.id}`,
      kind: 'pause', name: p.name, cid: p.id, note: note.charAt(0).toUpperCase() + note.slice(1) });
  }
  return out;
}

/** Blacklist check result for one sender profile: when listed, pause every active campaign that sends as it. */
export async function blacklistResult(env, b) {
  const id = +b.sender_id; if (!id) throw new HttpError(400, 'sender_id is required.');
  await env.DB.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').bind('blacklist:' + id, JSON.stringify({ listed: !!b.listed, source: String(b.source || '').slice(0, 40), at: now() })).run();
  if (!b.listed) return json({ ok: true, paused: 0 });
  const cs = (await env.DB.prepare("SELECT id FROM campaigns WHERE status = 'active' AND (sender_id = ? OR ',' || extra_senders || ',' LIKE '%,' || ? || ',%' OR id IN (SELECT campaign_id FROM campaign_variants WHERE sender_id = ?))").bind(id, String(id), id).all()).results;
  for (const c of cs) await autoPause(env, c.id, `its sender profile's email appears on a public spam blacklist (${String(b.source || 'StopForumSpam').slice(0, 40)}). Sending more would likely land in spam. Use another sender profile or check the listing, then resume.`);
  return json({ ok: true, paused: cs.length });
}



/* ------------------------------------------------------------------ business names */
/** Save cleaned names for these lead rows ({lead_id|id, name, city, region, website}); sets short_name on each row in place. */
export async function fillNames(env, rows) {
  const todo = rows.filter(x => !x.short_name && x.name);
  if (!todo.length) return 0;
  let res;
  try { res = await cleanNames(env, todo); } catch (e) { console.error('Name cleaning failed', e && e.message); return 0; }
  const done = todo.map((x, i) => [x, res[i]]).filter(([, r]) => r.src);
  const count = nameCount(res);
  if (!done.length) { if (count) await count.run(); return 0; }   // the model couldn't be reached: one row, so the Usage page can say so
  let seq = await reserveSeq(env, done.length);
  const t = Date.now();
  const stmts = done.map(([x, r]) => { x.short_name = r.name; return env.DB.prepare('UPDATE leads SET short_name = ?, name_src = ?, seq = ?, updated_at = ? WHERE id = ? AND short_name IS NULL').bind(r.name.slice(0, 120), r.src, seq++, t, x.lead_id ?? x.id); });
  stmts.push(count);   // rides in the same batch: one extra row written per batch of names, not one per name
  for (const part of chunk(stmts, 400)) await env.DB.batch(part);
  return done.length;

  /** Today's name-cleaning tally for the Usage page: one meta row, reset when the UTC day changes (Cloudflare's AI allowance resets then). */
  function nameCount(r) {
    const ai = r.filter(x => x.src === 'ai').length, rules = r.filter(x => x.src === 'rules').length, wait = r.length - ai - rules;
    if (!r.length) return null;
    const day = new Date().toISOString().slice(0, 10), at = Date.now();
    return env.DB.prepare(`INSERT INTO meta (k, v) VALUES ('names:today', json_object('day', ?1, 'ai', ?2, 'rules', ?3, 'wait', ?4, 'wait_at', ?5, 'err', ?6))
      ON CONFLICT(k) DO UPDATE SET v = CASE WHEN json_extract(meta.v, '$.day') = ?1
        THEN json_object('day', ?1, 'ai', json_extract(meta.v, '$.ai') + ?2, 'rules', json_extract(meta.v, '$.rules') + ?3, 'wait', json_extract(meta.v, '$.wait') + ?4,
          'wait_at', CASE WHEN ?4 > 0 THEN ?5 ELSE json_extract(meta.v, '$.wait_at') END,
          'err', CASE WHEN ?4 > 0 THEN ?6 ELSE json_extract(meta.v, '$.err') END)
        ELSE excluded.v END`).bind(day, ai, rules, wait, wait ? at : null, wait ? (r.error || null) : null);
  }
}
/** Every 10 minutes: clean the names of leads that don't have one yet, leads in campaigns first.
 *  Reads through the leads_unnamed index (migration 0047), so it only touches leads still waiting for a name.
 *  Keep this WHERE clause exactly as the index's, or SQLite falls back to reading every lead. */
export async function cleanPendingNames(env, limit = 120) {
  // The model just failed: don't read the waiting leads again every 10 minutes for the same answer. Allowance used up: try again
  // after 2 hours (or the next UTC day, when it resets); anything else: after 30 minutes.
  let last = null; try { last = JSON.parse((await env.DB.prepare("SELECT v FROM meta WHERE k = 'names:today'").first())?.v || 'null'); } catch { /* start over */ }
  if (last?.err && last.wait_at && last.day === new Date().toISOString().slice(0, 10) && Date.now() - last.wait_at < (/4006|neuron|allowance/i.test(last.err) ? 120 : 30) * 6e4) return 0;
  const r = await env.DB.prepare('SELECT id, name, city, region, website FROM leads WHERE short_name IS NULL AND deleted = 0 ORDER BY (status = 1) DESC, id DESC LIMIT ?').bind(limit).all();
  return fillNames(env, r.results);
}
