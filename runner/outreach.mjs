// Outreach job: fill and send (or test) the contact form of every lead in the batch.
// Never logs lead data: the repository and its logs are public.
import { getBrowser, closeBrowser, resetBrowser } from './browser.mjs';
import { submitForm } from './forms/filler.mjs';
import { engineProfile, localizeProfile } from '../public/shared/fallbacks.js';
import { isSocialHost } from '../public/shared/normalize.js';
import { Metrics } from './lib/metrics.mjs';
import { shouldBlock } from './lib/block.mjs';
import { contactPages } from './lib/contact.mjs';

const CONCURRENCY = +process.env.OUTREACH_CONCURRENCY || 8;   // GitHub's runners have 4 cores; forms spend most of their time waiting on websites
const ITEM_BUDGET = 80000;     // the robot plans its work to finish within this (it stops before pressing send when time is short)
const ITEM_TIMEOUT = 110000;   // hard stop for a page that hangs the browser
// Failures where nothing was sent and the site may simply have been busy: tried once more at the end of the run.
const RETRYABLE = new Set(['site-unreachable', 'site-too-slow', 'page-error', 'submit-not-clickable', 'browser-crashed']);
export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

function withTimeout(p, ms) { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timeout')), ms); })]).finally(() => clearTimeout(t)); }
const norm = u => { try { const x = new URL(u); x.hash = ''; return x.href.replace(/\/$/, ''); } catch { return null; } };

function profileFrom(sender, campaign) {
  // Empty profile fields get the same fallbacks the app shows in the sender profile form.
  return { ...engineProfile(sender), subject: campaign.subject, message: campaign.message, fileTemplate: campaign.file_template };
}

/** A small JPEG of the visible page, scrolled to the form the robot filled. */
async function snapshot(page) {
  try {
    await page.evaluate(() => { const el = document.querySelector('[data-lh]'); if (el) { el.scrollIntoView({ block: 'start' }); window.scrollBy(0, -100); } });
    return await page.screenshot({ type: 'jpeg', quality: 50, timeout: 8000 });
  } catch { return null; }
}

export async function attempt(ctx, item, profile, dryRun, stat = {}, deadline = Date.now() + ITEM_BUDGET) {
  const lead = item.lead;
  const tried = new Set();
  // Directory and social profile pages (Houzz, Yelp…) only have the platform's own forms, like signups: never fill those.
  const candidates = [lead.form_url, lead.website].map(norm).filter(u => u && !isSocialHost(new URL(u).hostname));
  if (!candidates.length) return { status: 'failed', reason: 'directory-page' };
  let last = { status: 'failed', reason: 'no-form' };
  const tryUrl = async (url) => {
    if (tried.has(url)) return null;
    tried.add(url);
    const page = await ctx.newPage();
    stat.pages = (stat.pages || 0) + 1;
    const marks = stat.marks = {};
    try {
      const r = await submitForm(page, url, profile, { lead, dryRun, marks, deadline });
      marks.end = Date.now();
      r.form_url = page.url();
      const noForm = r.status === 'failed' && r.reason === 'no-form';
      // Test runs: keep a picture of what the robot saw, for your review (the filled form, or the first page when none was found).
      if (dryRun && (!noForm || !stat.shot)) stat.shot = await snapshot(page);
      if (noForm) { last = r; return { r, links: await contactPages(page, url) }; }
      return { r, done: true };
    } catch (e) {
      last = e.message === 'unsupported-file-type' ? { status: 'manual', reason: 'file-type' } : e.message === 'file-upload-off' ? { status: 'manual', reason: 'file-required' } : { status: 'failed', reason: /timeout|Timeout/.test(e.message) ? 'site-too-slow' : /net::|ERR_/.test(e.message) ? 'site-unreachable' : 'page-error' };
      // Never report a plain failure for a form whose send button was already pressed: it may have gone out.
      if ((marks.clicked || marks.pressing) && !dryRun) last = marks.accepted ? { status: 'submitted', reason: 'sent-no-confirmation', evidence: 'The site accepted the request, then the page stopped responding' } : { status: 'failed', reason: 'unsure-if-sent' };
      return { r: last, done: !!(marks.clicked || marks.pressing) };
    } finally { await withTimeout(page.close(), 4000).catch(() => {}); }
  };
  const queue = [...candidates];
  while (queue.length && tried.size < 5) {
    if (deadline - Date.now() < 30000) break;   // not enough time left for another page
    const res = await tryUrl(queue.shift());
    if (!res) continue;
    if (res.done) return res.r;
    for (const l of res.links || []) if (!tried.has(l)) queue.push(l);
  }
  return last;
}

export const maskNote = n => String(n).replace(/→.*$/, '→ …').replace(/“[^”]*”|"[^"]*"/g, '"…"').replace(/\S+@\S+|https?:\/\/\S+/g, '…').replace(/\d+(\.\d+)?/g, '#').slice(0, 100);
/** One form's timings and outcome, aggregated only. */
function record(M, r, stat, totalMs) {
  M.time('total', totalMs);
  const k = stat.marks || {};
  if (k.dom) M.time('open', k.dom - k.start);
  if (k.loaded) M.time('settle', k.loaded - k.dom);
  if (k.scanned) M.time('find', k.scanned - k.loaded);
  if (k.filled) M.time('fill', k.filled - k.scanned);
  if (k.filled && k.end) M.time('submit', k.end - k.filled);
  M.count('outcome', r.status);
  if (r.reason) M.count('reason', r.reason);
  // Why a form wasn't confirmed: the robot's last steps, masked (no values, digits, quotes or addresses), for the scorecard.
  if (r.status !== 'confirmed' && r.status !== 'ready' && Array.isArray(r.log)) for (const n of new Set(r.log.slice(-4).map(maskNote))) M.count('why', `${r.reason || r.status} · ${n}`);
  M.count('pages', String(Math.min(stat.pages || 0, 5)));
  const tool = k.tool || 'unknown';
  M.group('tool', tool, 'n');
  M.group('tool', tool, r.status);
  if (r.reason) M.group('tool_reason', tool, r.reason);   // which form builder fails, and why
  if (r.reason === 'blocked-by-spam-check') M.count('refused_by', /HTTP \d+/.exec(r.evidence || '')?.[0] || 'message');
}

export async function runOutreach({ api, JOB, log, isCancelled }) {
  const data = await api('GET', `/api/runner/jobs/${JOB}/outreach`);
  const dryRun = data.mode === 'test';
  // Each lead goes out as the sender profile of its message variant (follow-ups keep the same profile).
  const senders = data.senders || {};
  const senderOf = item => senders[item.sender_id] || data.sender;
  const profiles = {}; const profileOf = item => (profiles[item.sender_id || 0] ||= profileFrom(senderOf(item), data.campaign));
  const items = [...data.items];
  const M = new Metrics('outreach');
  log(`${dryRun ? 'Testing' : 'Sending'} ${items.length} form${items.length === 1 ? '' : 's'}.`);
  if (!items.length) return { requeue: [] };
  const tally = {};
  const unattempted = new Set(items.map(i => i.oid));
  const held = new Map();   // first results kept back while a busy site gets its second try
  let stop = false, chain = Promise.resolve();
  const report = (oid, r) => {
    held.delete(oid);
    chain = chain.then(async () => {
      const res = await api('POST', `/api/runner/jobs/${JOB}/outreach-result`, { oid, status: r.status, reason: r.reason || null, evidence: r.evidence || null, form_url: r.form_url || null, answers: r.answers || null, captcha: r.captcha || null });
      if (res.stop) stop = true;
    }).catch(e => log('Could not save a result:', e.message));
    return chain;
  };
  // A fresh browser if Chromium crashed (it can, under load): one crash must not fail every form after it.
  const newContext = async () => {
    for (let i = 0; i < 2; i++) {
      try {
        const browser = await getBrowser();
        const ctx = await browser.newContext({ userAgent: UA, viewport: { width: 1280, height: 900 }, locale: 'en-US' });
        await ctx.route('**/*', route => (shouldBlock(route.request().url(), route.request().resourceType()) ? route.abort() : route.continue()));
        return ctx;
      } catch (e) { log('Restarting the browser:', e.message.split('\n')[0]); await resetBrowser(); }
    }
    return null;
  };
  const retries = [];
  const work = async (item, retry) => {
    if (!retry) {
      // Record the start first: if the run dies mid-send, this form is flagged for a human check instead of being sent twice.
      const st = await api('POST', `/api/runner/jobs/${JOB}/outreach-start`, { oid: item.oid }).catch(() => null);
      if (!st || st.stop) { items.unshift(item); stop = true; return; }
      unattempted.delete(item.oid);
    }
    const ctx = await newContext();
    let r; const stat = {}, t0 = Date.now();
    if (!ctx) r = { status: 'failed', reason: 'browser-crashed' };
    else {
      // Each lead gets the text for the step it's on (follow-ups have their own message).
      const stepText = item.text || (item.step > 1 ? (data.campaign.steps || {})[item.step] : null);   // A/B version or follow-up text
      // No address in the profile: use this business's own city, state and ZIP.
      const local = localizeProfile(profileOf(item), senderOf(item), item.lead);
      const prof = stepText ? { ...local, subject: stepText.subject || local.subject, message: stepText.message || local.message } : local;
      try { r = await withTimeout(attempt(ctx, item, prof, dryRun, stat, t0 + ITEM_BUDGET), ITEM_TIMEOUT); }
      catch {
        const k = stat.marks || {};
        r = (k.clicked || k.pressing) && !dryRun ? (k.accepted ? { status: 'submitted', reason: 'sent-no-confirmation', evidence: 'The site accepted the request, then the page stopped responding' } : { status: 'failed', reason: 'unsure-if-sent' }) : { status: 'failed', reason: 'site-too-slow' };
      }
    }
    record(M, r, stat, Date.now() - t0);
    if (dryRun && stat.shot) chain = chain.then(() => api('PUT', `/api/runner/jobs/${JOB}/shot?oid=${item.oid}`, stat.shot, { raw: true, headers: { 'content-type': 'image/jpeg' } })).catch(e => log('Could not save a screenshot:', e.message));
    if (ctx) await withTimeout(ctx.close(), 6000).catch(() => {});
    // A busy or briefly broken site (nothing was sent): one more try at the end of the run, before the result is saved.
    if (!retry && r.status === 'failed' && RETRYABLE.has(r.reason) && !(stat.marks || {}).pressing) { held.set(item.oid, r); retries.push(item); M.count('retry', r.reason); return; }
    if (retry) M.count('retry_result', r.status);
    tally[r.status] = (tally[r.status] || 0) + 1;
    await report(item.oid, r);
  };
  // Spread pace: the forms start one by one over the next few minutes, at uneven gaps, the way people fill forms, not in a
  // burst. Each start takes the next slot before it waits, so lanes working at once never share one.
  const gap = !dryRun && +data.spread_ms > 0 ? +data.spread_ms / items.length : 0;
  let nextAt = Date.now() + (gap ? gap * Math.random() : 0);   // the first form too starts at a random moment, not on the minute
  const gate = async () => {
    if (!gap) return;
    const at = nextAt; nextAt = Math.max(nextAt, Date.now()) + gap * (0.4 + Math.random() * 1.2);
    while (Date.now() < at && !stop && !isCancelled()) await new Promise(r => setTimeout(r, Math.min(1000, at - Date.now())));
  };
  const lanes = (list, retry) => Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, async () => {
    while (list.length && !stop && !isCancelled()) {
      if (!retry) { await gate(); if (stop || isCancelled() || !list.length) break; }
      await work(list.shift(), retry);
    }
  }));
  if (gap) log(`Spreading the forms over about ${Math.round(+data.spread_ms / 60e3)} minutes.`);
  await lanes(items, false);
  if (retries.length) { log(`Trying ${retries.length} busy site${retries.length === 1 ? '' : 's'} once more.`); await lanes(retries, true); }
  // Anything still held (the run was stopped before its second try): save the first result.
  for (const [oid, r] of [...held]) { tally[r.status] = (tally[r.status] || 0) + 1; await report(oid, r); }
  await chain;
  await closeBrowser();
  log('Done:', Object.entries(tally).map(([k, v]) => `${v} ${k}`).join(', ') || 'nothing');
  const metrics = M.toJSON({ mode: data.mode, items: data.items.length, concurrency: CONCURRENCY });
  log('Timing (s):', Object.entries(metrics.stages).map(([k, v]) => `${k} p50 ${(v.p50 / 1000).toFixed(1)} p95 ${(v.p95 / 1000).toFixed(1)}`).join(' · '));
  return { requeue: [...unattempted], metrics };
}
