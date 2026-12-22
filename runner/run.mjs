// LeadsHunter runner. Runs inside GitHub Actions for one job (a search or a website check).
// Env: LH_API (https://…workers.dev), RUNNER_SECRET, JOB_ID, GMAPS_BIN (path to the gosom binary), RUN_URL.
import { hoursSummary } from './lib/signals.mjs';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { splitCell } from '../public/shared/grid.js';
import { checkSite, FORM, SITE } from './check.mjs';
import { browserFormCheck, closeBrowser } from './browser.mjs';
import { runOutreach } from './outreach.mjs';
import { Metrics } from './lib/metrics.mjs';
import { Pacer, browserSlotsFor, gosomState } from './lib/pace.mjs';

const SM = new Metrics('search');

const API = (process.env.LH_API || '').replace(/\/$/, '');
const SECRET = process.env.RUNNER_SECRET;
const JOB = process.env.JOB_ID;
const GMAPS = process.env.GMAPS_BIN || './gmaps';
// Map searches at once. Each is one light request (fast mode, no browser). If Google pushes back, the run drops to
// MAP_SAFE at once and keeps going instead of stopping.
const MAP_CONCURRENCY = +process.env.MAP_CONCURRENCY || 8;
const MAP_SAFE = 4;
let mapLimit = MAP_CONCURRENCY;
// Starts are spaced out: each search takes about a second, so without this 8 at once would be 8 requests a second.
const pacer = new Pacer(process.env.MAP_GAP_MS != null ? +process.env.MAP_GAP_MS : 350);
const MAP_TRIES = 3;          // a map search that failed (no answer, a broken reply) is asked again: its area must not count as empty
const CHECK_CONCURRENCY = +process.env.CHECK_CONCURRENCY || 24;
const DEPTH = 5;              // fast-mode batches of ~20 results per map search
const SATURATED = 18;         // a map search returns at most ~20 businesses: one this full is split into four smaller ones
const MAX_SPLIT_LEVEL = 2;
// A full area whose businesses were nearly all found by earlier searches was covered before: one of its four smaller
// areas is searched as a probe, and the other three only if the probe turns up businesses Leads doesn't have yet.
const KNOWN_SKIP = 0.9;
const HEARTBEAT_MS = +process.env.HEARTBEAT_MS || 30000;
const BLOCK_WAIT_MS = +process.env.BLOCK_WAIT_MS || 30000;   // first wait after Google pushes back (tests shorten it)
const sleep = ms => new Promise(r => setTimeout(r, ms));
// A search or check belongs to this run only while the app says it is running (it set that when this run started).
const stillOurs = status => status === 'running';
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

if (API && !/^https:\/\//.test(API) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(API)) { console.error("LH_API must be an https URL."); process.exit(2); }
if (!API || !SECRET || !JOB) { console.error('LH_API, RUNNER_SECRET and JOB_ID are required.'); process.exit(2); }

async function api(method, path, body, { raw = false, headers = {} } = {}) {
  let last;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetch(API + path, {
        method, headers: { authorization: `Bearer ${SECRET}`, ...(body && !raw ? { 'content-type': 'application/json' } : {}), ...headers },
        body: body ? (raw ? body : JSON.stringify(body)) : undefined,
      });
      if (res.status >= 500 || res.status === 429) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const data = await res.json();
      if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { fatal: true });
      return data;
    } catch (e) {
      last = e;
      if (e.fatal) throw e;
      await sleep(1000 * 2 ** attempt);
    }
  }
  throw last;
}

/* ------------------------------------------------------------ gosom */
let blockedStreak = 0;
async function runGosom(cell, term, dir) {
  let r;
  for (let i = 1; i <= MAP_TRIES; i++) {
    await pacer.turn();
    r = await gosomOnce(cell, term, dir);
    if (!r.failed || r.blocked) break;
    SM.count('map_retry', i < MAP_TRIES ? 'again' : 'gave_up');
    if (i < MAP_TRIES) await sleep(Math.min(BLOCK_WAIT_MS, 1500 * i));
  }
  return r;
}
function gosomOnce(cell, term, dir) {
  const [lat, lon, radiusM, zoom] = cell;
  return new Promise(async (resolve) => {
    const id = Math.random().toString(36).slice(2);
    const qfile = join(dir, id + '.txt'), out = join(dir, id + '.jsonl');
    await writeFile(qfile, term + '\n');
    const args = ['-fast-mode', '-geo', `${lat},${lon}`, '-zoom', String(zoom), '-radius', String(radiusM), '-depth', String(DEPTH),
      '-input', qfile, '-results', out, '-json', '-c', '1', '-exit-on-inactivity', '1m'];
    const child = spawn(GMAPS, args, { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, RUNNER_SECRET: '', DISABLE_TELEMETRY: '1' } });
    let stderr = '';
    child.stderr.on('data', d => { stderr = (stderr + d).slice(-4000); });
    const killer = setTimeout(() => child.kill('SIGKILL'), 60000);
    const started = Date.now();
    // gosom has its answer in about a second, but only looks up to see it's finished every 5 (and waits a full minute after
    // an error). Fast mode writes exactly one line, an empty area included, so the run ends as soon as that line is complete.
    let state = 'running', closed = false;
    (async () => {
      while (!closed && state === 'running') {
        await sleep(80);
        state = gosomState(await readFile(out, 'utf8').catch(() => ''), stderr);
      }
      if (!closed) child.kill('SIGKILL');
    })();
    child.on('error', () => { closed = true; clearTimeout(killer); resolve({ places: [], code: -1, blocked: false, failed: true, stderr: 'could not start' }); });
    child.on('close', async (code) => {
      closed = true;
      SM.time('map_search', Date.now() - started);
      clearTimeout(killer);
      let places = [], answered = false;
      try {
        const text = await readFile(out, 'utf8');
        // gosom writes one JSON value per line: a single place, or (in fast mode) a list of places.
        for (const line of text.split('\n')) {
          if (!line.trim()) continue;
          let v; try { v = JSON.parse(line); } catch { continue; }
          answered = true;
          for (const o of (Array.isArray(v) ? v : [v])) if (o && typeof o === 'object') places.push(toPlace(o));
        }
      } catch { /* no output file */ }
      rm(qfile, { force: true }); rm(out, { force: true });
      // Only treat it as a block when nothing came back AND the output clearly shows Google refusing.
      const valid = places.filter(p => p.place_id && p.name);
      SM.time('map_results', valid.length);
      const blocked = !valid.length && /(status(?: code)?[: ]+429|HTTP\/\d(?:\.\d)? 429|\b429 Too Many|unusual traffic|google\.com\/sorry|recaptcha)/i.test(stderr);
      if (blocked && !runGosom.loggedBlock) { runGosom.loggedBlock = true; console.log('Block signal from gosom:', stderr.split('\n').filter(l => /429|unusual|sorry|captcha/i.test(l)).slice(-2).join(' | ').slice(0, 300)); }
      resolve({ places: valid, code: answered ? 0 : code, blocked, failed: !answered && code !== 0, stderr });
    });
  });
}

function pick(o, ...keys) { for (const k of keys) { if (o && o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k]; } return null; }
function toPlace(o) {
  const ca = o.complete_address || o.completeAddress || {};
  const status = String(o.status || '');
  return {
    place_id: pick(o, 'place_id', 'data_id', 'cid'), name: pick(o, 'title', 'name'), category: pick(o, 'category') || (Array.isArray(o.categories) && o.categories[0]) || null,
    categories: Array.isArray(o.categories) ? o.categories : [], address: pick(o, 'address'),
    city: pick(ca, 'city', 'locality'), region: pick(ca, 'state', 'region'), postal: pick(ca, 'postal_code', 'postalCode', 'zip'), country: pick(ca, 'country'),
    lat: pick(o, 'latitude', 'lat'), lon: pick(o, 'longitude', 'longtitude', 'lng'),
    phone: pick(o, 'phone'), website: pick(o, 'web_site', 'website'), rating: pick(o, 'review_rating', 'rating'), reviews: pick(o, 'review_count', 'reviews_count'),
    hours: hoursSummary(o.open_hours), maps_url: pick(o, 'link'), closed: /permanently closed|closed permanently/i.test(status),
  };
}

/** Share (0-1) of these places that earlier searches already put in Leads. 0 when unsure, so the area is searched fully. */
let jobParams = {};
/** Places this search would keep (its reviews and website filters); the rest are never saved, so they can't be "known". */
const wanted = p => { const r = Math.max(0, Math.floor(+p.reviews || 0)), P = jobParams;
  return r >= (P.minReviews || 0) && (P.maxReviews == null || r <= P.maxReviews) && (P.website !== 'yes' || !!p.website) && (P.website !== 'no' || !p.website); };
/** Share (0-1) of the wanted places that earlier searches already put in Leads; null when there are fewer than `min`. */
async function knownShare(places, min) {
  const ids = places.filter(wanted).slice(0, 100).map(p => p.place_id);
  if (!API || ids.length < min) return null;
  try { const r = await api('POST', `/api/runner/jobs/${JOB}/known`, { ids }); return (+r.known || 0) / ids.length; }
  catch { return 0; }   // unsure: search the whole area
}

/** One map search, splitting dense cells into smaller ones. Returns {places, extra, blocked}. */
async function searchCell(cell, term, dir, level = 0) {
  let r = await runGosom(cell, term, dir);
  for (let attempt = 1; r.blocked && attempt <= 3; attempt++) {
    blockedStreak++;
    if (mapLimit > MAP_SAFE) { mapLimit = MAP_SAFE; pacer.slowDown(); SM.count('slowed_down', 'yes'); log(`Google pushed back: ${MAP_SAFE} map searches at once from now on.`); }
    log(`Google slowed us down. Waiting ${Math.round(BLOCK_WAIT_MS * attempt / 1000)}s.`);
    await sleep(BLOCK_WAIT_MS * attempt);
    r = await runGosom(cell, term, dir);
  }
  if (r.blocked) return { places: [], extra: 0, blocked: true };
  blockedStreak = 0;
  if (r.failed) log(`A map search failed ${MAP_TRIES} times (gosom ${r.code}): ${r.stderr.split('\n').filter(Boolean).slice(-1).join('').slice(0, 300)}`);
  let places = r.places, extra = 0;
  if (places.length >= SATURATED && level < MAX_SPLIT_LEVEL) {
    const seen = new Set(places.map(p => p.place_id));
    // Fewer than 5 businesses this search would keep (say most have too many reviews): not enough to judge, so search the
    // smaller areas, which is where the smaller businesses show up.
    let covered = ((await knownShare(places, 5)) ?? 0) >= KNOWN_SKIP;
    const kids = splitCell(cell);
    for (let i = 0; i < kids.length; i++) {
      if (covered && i > 0) { SM.count('split', 'skipped'); break; }
      extra++;
      const sub = await searchCell(kids[i], term, dir, level + 1);
      extra += sub.extra;
      if (sub.blocked) return { places, extra, blocked: true };
      const fresh = sub.places.filter(p => !seen.has(p.place_id));
      for (const p of fresh) { seen.add(p.place_id); places.push(p); }
      // The probe found businesses Leads doesn't have: search the rest of the area after all.
      if (covered && i === 0 && ((await knownShare(fresh, 1)) ?? 1) < KNOWN_SKIP) covered = false;
    }
    SM.count('split', covered ? 'probe_only' : 'full');
  }
  return { places, extra, blocked: false };
}

/* ------------------------------------------------------------ checks */
const checkResults = [];
let checkOpts = { form: false, email: false };
let stopChecks = false;
let stopMaps = false;   // set when the form-filter limit is reached during checks
let checksPosted = 0;
let cancelled = false;   // the search was cancelled, or resumed so that a new run takes over: wind down
const checkQueue = [];
const everQueued = new Set();
const enqueueCheck = (lead) => { if (lead && lead[1] && !everQueued.has(lead[0])) { everQueued.add(lead[0]); checkQueue.push(lead); } };
let checkWorkers = [];

let flushing = Promise.resolve();
function flushChecks(force = false) { flushing = flushing.then(() => flushChecksNow(force)); return flushing; }
async function flushChecksNow(force = false) {
  while (checkResults.length && (force || checkResults.length >= 25)) {
    const batch = checkResults.splice(0, 50);
    const r = await api('POST', `/api/runner/jobs/${JOB}/checks`, { results: batch });
    checksPosted += batch.length;
    if (r.stop) { stopChecks = true; stopMaps = true; if (r.refused) cancelled = true; }
  }
}
// Real-browser checks are slower, so only a few run at once.
let browserBusy = 0;
const browserWaiters = [];
const browserRoom = () => browserBusy < browserSlotsFor(undefined, undefined, +process.env.BROWSER_CHECKS || 0);
async function withBrowserSlot(fn) {
  while (!browserRoom()) await new Promise(r => { browserWaiters.push(r); setTimeout(r, 2000); });   // the load may have eased meanwhile
  browserBusy++;
  try { return await fn(); } finally { browserBusy--; const w = browserWaiters.shift(); if (w) w(); }
}
async function checkOne([id, website]) {
  const t0 = Date.now();
  try {
    const r = await checkSite(website, checkOpts);
    SM.time('site_check', Date.now() - t0);
    // The browser applies the robot's own rules (visible, fillable form; pop-up forms; contact pages), so whenever it could load
    // the site its verdict wins in every direction: "has a form" then means the robot can actually send. Sites the quick
    // check found no form on get a look too, since many forms are built by JavaScript.
    const loads = r.site === SITE.LOADS || r.site === SITE.SLOW;
    if (checkOpts.form && ([FORM.NEEDS_BROWSER, FORM.OPEN, FORM.CAPTCHA].includes(r.form) || (r.form === FORM.NONE && loads))) {
      try {
        const tq = Date.now();
        // A hard time limit per site: one page that never settles must not stall the whole job.
        const b = await withBrowserSlot(async () => {
          const tb = Date.now(); let t;
          SM.time('browser_wait', tb - tq);
          try { return await Promise.race([browserFormCheck(r.form_url || website), new Promise(res => { t = setTimeout(() => res({ form: FORM.NEEDS_BROWSER }), 60000); })]); }
          finally { clearTimeout(t); SM.time('browser_check', Date.now() - tb); }
        });
        if (b.form !== FORM.NEEDS_BROWSER) Object.assign(r, b);
      } catch (e) { log('browser check failed', e.message); }
    }
    checkResults.push({ id, ...r });
    SM.time('check_total', Date.now() - t0);
    SM.count('site', String(r.site)); if (r.form != null) SM.count('form', String(r.form));
  } catch (e) {
    log('A website check failed:', e.message);
    checkResults.push({ id, site: 3, form: checkOpts.form ? 3 : null });
  }
  if (checkResults.length >= 25) await flushChecks();
}
function startCheckWorkers() {
  checkWorkers = Array.from({ length: CHECK_CONCURRENCY }, async () => {
    while (!stopChecks) {
      const item = checkQueue.shift();
      if (item === undefined) { if (mapsDone) return; await sleep(300); continue; }
      if (item === null) return;
      await checkOne(item);
    }
  });
}
let mapsDone = false;

/* ------------------------------------------------------------ snapshot */
/** The saved snapshot plus what changed since, so only changed leads are read from the database. Null: build it from scratch. */
async function updatedSnapshot() {
  const res = await fetch(`${API}/api/runner/snapshot`, { headers: { authorization: `Bearer ${SECRET}` } });
  if (res.status !== 200) return null;
  const snap = JSON.parse(gunzipSync(Buffer.from(await res.arrayBuffer())).toString());
  const full = +res.headers.get('x-full') || 0;
  if (!full || Date.now() - full > 7 * 864e5 || !Array.isArray(snap.rows) || !snap.seq) return null;   // a fresh one every week
  const byId = new Map(snap.rows.map(r => [r[0], r]));
  // A little overlap: a change that was still being saved when the last snapshot was made is picked up now.
  let since = Math.max(1, snap.seq - 500), changed = 0;
  for (;;) {
    const r = await api('GET', `/api/runner/changes?since=${since}&limit=3000`);
    if (r.reset || r.cols.join() !== snap.cols.join()) return null;
    const del = r.cols.indexOf('deleted');
    for (const x of r.rows) { if (x[del]) byId.delete(x[0]); else byId.set(x[0], x); }
    changed += r.rows.length; since = Math.max(since, r.seq);
    if (!r.more) break;
  }
  return { cols: snap.cols, rows: [...byId.values()].sort((a, b) => a[0] - b[0]), seq: since, full, changed };
}
async function saveSnapshot({ cols, rows, seq, full }) {
  const gz = gzipSync(Buffer.from(JSON.stringify({ cols, rows, seq })));
  await api('PUT', '/api/runner/snapshot', gz, { raw: true, headers: { 'x-seq': String(seq), 'x-count': String(rows.length), 'x-full': String(full), 'content-type': 'application/octet-stream' } });
  return (gz.length / 1024).toFixed(0);
}
async function rebuildSnapshot() {
  const inc = await updatedSnapshot().catch(() => null);
  if (inc) { const kb = await saveSnapshot(inc); log(`Snapshot saved: ${inc.rows.length} leads, ${kb} KB (${inc.changed} changes read).`); return; }
  const rows = [];
  let after = 0, cols = null;
  while (true) {
    const r = await api('GET', `/api/runner/export?after=${after}&limit=3000`);
    cols = r.cols;
    rows.push(...r.rows);
    if (r.rows.length < 3000) break;
    after = r.rows[r.rows.length - 1][0];
  }
  const seqIdx = cols.indexOf('seq');
  const seq = rows.reduce((m, r) => Math.max(m, r[seqIdx] || 0), 0);
  const kb = await saveSnapshot({ cols, rows, seq, full: Date.now() });
  log(`Snapshot saved: ${rows.length} leads, ${kb} KB (built from scratch).`);
}

/* ------------------------------------------------------------ main */
async function main() {
  const job = await api('GET', `/api/runner/jobs/${JOB}`);
  log(`Job ${job.id} (${job.kind}), status ${job.status}`);
  jobParams = job.params || {};
  const start = await api('POST', `/api/runner/jobs/${JOB}/start`, { run_url: process.env.RUN_URL || '' });
  if (!start.proceed) { log(`Nothing to do: job is ${start.status}.`); return; }
  if (job.kind === 'outreach') {
    let cancelled = false, error = null, requeue = [], metrics = null;
    const hb = setInterval(() => api('POST', `/api/runner/jobs/${JOB}/heartbeat`).then(r => { if (r.status === 'cancelled') cancelled = true; }).catch(() => {}), 60000);
    try { ({ requeue, metrics } = await runOutreach({ api, JOB, log, isCancelled: () => cancelled })); }
    catch (e) { error = 'The outreach run failed: ' + String(e.message || e).slice(0, 200); }
    clearInterval(hb);
    await api('POST', `/api/runner/jobs/${JOB}/finish`, { error, requeue, metrics });
    if (error) { log(error); process.exitCode = 1; }
    return;
  }
  checkOpts = { form: (job.params.depth || 0) >= 2, email: !!job.params.emails, signals: Array.isArray(job.params.signals) ? job.params.signals : ['years', 'chat', 'ads'] };
  const wantChecks = (job.params.depth || 0) >= 1 || job.params.emails;
  let error = null;

  // Tell the app we're alive every 30 seconds for the whole job (map searches and website checks), and stop as soon as the
  // search is no longer this run's: cancelled, or resumed (queued again for a new run), or ended some other way.
  const heartbeat = setInterval(() => api('POST', `/api/runner/jobs/${JOB}/heartbeat`).then(r => { if (!stillOurs(r.status)) { cancelled = true; stopChecks = true; stopMaps = true; } }).catch(() => {}), HEARTBEAT_MS);
  if (wantChecks) startCheckWorkers(); else mapsDone = true;

  if (job.kind === 'search') {
    const cells = job.cells;
    const bits = job.done_bits ? Buffer.from(job.done_bits.replace(/-/g, '+').replace(/_/g, '/'), 'base64') : Buffer.alloc(0);
    const isDone = i => (bits[i >> 3] || 0) & (1 << (i & 7));
    const todo = cells.map((_, i) => i).filter(i => !isDone(i));
    log(`${todo.length} of ${cells.length} map searches left.`);
    const dir = await mkdtemp(join(tmpdir(), 'lh-'));
    const countsForms = !!job.limit && !!job.params.form && job.params.form !== 'any';
    let stop = false, next = 0, posted = 0, chain = Promise.resolve();
    await Promise.all(Array.from({ length: MAP_CONCURRENCY }, async (_, w) => {
      while (!stop && !stopMaps && next < todo.length && w < mapLimit) {
        // With a limit that counts leads with a form, don't run far ahead of the website checks: areas searched past the
        // limit are wasted. Without one every area is needed anyway, so the map searches never wait.
        while (wantChecks && countsForms && checkQueue.length > 150 && !stop && !stopMaps) await sleep(500);
        if (stop || stopMaps) break;
        const idx = todo[next++];
        const cell = cells[idx];
        const term = job.params.terms[cell[4]];
        const res = await searchCell(cell, term, dir);
        if (res.blocked) SM.count('blocked', 'yes');
        if (res.blocked) { stop = true; error = 'Google is limiting requests right now. Leads found so far are saved. Press Retry in an hour to continue.'; break; }
        // Post results in order, one at a time, so the server's counters stay exact.
        chain = chain.then(async () => {
          if (stop || stopMaps) return;
          const r = await api('POST', `/api/runner/jobs/${JOB}/cell`, { cell: idx, country: cell[5], places: res.places, extra: res.extra });
          posted++;
          for (const lead of r.new_leads || []) enqueueCheck(lead);
          if (posted % 10 === 0) log(`${posted}/${todo.length} map searches, last: ${res.places.length} results, ${r.new} new.`);
          if (r.stop) { stop = true; if (r.refused) cancelled = true; log(r.refused ? 'Stopping: the search was resumed or ended, so a new run takes over.' : 'Stopping: limit reached or job cancelled.'); }
        }).catch(e => { stop = true; error = 'Could not save results: ' + e.message; });
        await chain;
      }
    }));
    await chain;
    rm(dir, { recursive: true, force: true });
  }

  // Website checks: leads queued during the search plus anything left unchecked (resumed jobs, check jobs).
  // Stopped by you: end here. Don't start the website checks that were still waiting (they could take a long time).
  if (!error && !cancelled) { try { const j = await api('GET', `/api/runner/jobs/${JOB}`); if (!stillOurs(j.status)) cancelled = true; } catch { /* keep going */ } }
  if (cancelled) { stopChecks = true; checkQueue.length = 0; log('Cancelled or resumed elsewhere: skipping the remaining website checks.'); }
  if (wantChecks && !error && !cancelled) {
    const pending = await api('GET', `/api/runner/jobs/${JOB}/pending-checks`);
    for (const l of pending.leads) enqueueCheck(l);
    log(`Checking ${everQueued.size} websites (${checkOpts.form ? 'with' : 'without'} contact forms${checkOpts.email ? ', with emails' : ''}).`);
  }
  mapsDone = true;
  await Promise.all(checkWorkers);
  await flushChecks(true);
  await closeBrowser();
  if (wantChecks) log(`${checksPosted} websites checked.`);

  clearInterval(heartbeat);
  const metrics = SM.toJSON({ checks: checksPosted, form_check: checkOpts.form });
  const st = metrics.stages;
  const sp = SM.counts.split || {};
  if (sp.full || sp.probe_only) log(`Full areas: ${sp.full || 0} split fully, ${sp.probe_only || 0} already covered (1 probe instead of 4 searches).`);
  if (st.map_search) log(`Timing: map search p50 ${(st.map_search.p50 / 1000).toFixed(1)}s, ${st.map_search.n} searches; site check p50 ${st.check_total ? (st.check_total.p50 / 1000).toFixed(1) : '-'}s${st.browser_check ? ` (browser ${(st.browser_check.p50 / 1000).toFixed(1)}s, waiting for a free one ${(st.browser_wait.p50 / 1000).toFixed(1)}s)` : ''}.`);
  const fin = await api('POST', `/api/runner/jobs/${JOB}/finish`, { error, metrics });
  // Resumed meanwhile: the new run saves its own snapshot, so don't hold it up.
  if (fin && fin.superseded) { log('The search was resumed: the new run takes it from here.'); return; }
  try { await rebuildSnapshot(); } catch (e) { log('Snapshot failed (the app still syncs changes):', e.message); }
  if (error) { log(error); process.exitCode = 1; }
}

main().catch(async (e) => {
  console.error(e);
  try { await api('POST', `/api/runner/jobs/${JOB}/finish`, { error: 'The runner crashed: ' + String(e.message || e).slice(0, 200) + '. Press Retry to continue.' }); } catch { /* ignore */ }
  process.exit(1);
});
