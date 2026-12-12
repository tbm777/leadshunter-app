// Lead supply test: real Google Maps searches and website checks at volume, the same way the runner does them.
// Prints totals only (no business names, addresses, phones or websites): GitHub logs on a public repo are public.
// Env: GMAPS_BIN, TERMS (comma separated), CITIES (number of cities, max 10), CHECKS (websites to check), MAP_CONCURRENCY.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSite, FORM, SITE } from '../runner/check.mjs';
import { browserFormCheck, closeBrowser, getBrowser } from '../runner/browser.mjs';
import { submitForm } from '../runner/forms/filler.mjs';
import { hoursSummary, detectSignals } from '../runner/lib/signals.mjs';

const GMAPS = process.env.GMAPS_BIN || './gmaps';
const TERMS = (process.env.TERMS || 'plumber,roofing contractor,hvac contractor,electrician,landscaper').split(',').map(s => s.trim()).filter(Boolean);
const CITIES = [[30.2672, -97.7431], [33.4484, -112.074], [39.7392, -104.9903], [33.749, -84.388], [27.9506, -82.4572], [35.2271, -80.8431], [36.1627, -86.7816], [32.7767, -96.797], [32.7157, -117.1611], [39.9612, -82.9988]]
  .slice(0, Math.min(10, +process.env.CITIES || 6));
const CHECKS = Math.min(600, +process.env.CHECKS || 300), MAPC = +process.env.MAP_CONCURRENCY || 4;
const out = []; const say = (s = '') => { console.log(s); out.push(s); };
const q = (v, p) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };

function search([lat, lon], term, dir) {
  return new Promise(async (resolve) => {
    const id = Math.random().toString(36).slice(2), qf = join(dir, id + '.txt'), of = join(dir, id + '.jsonl');
    await writeFile(qf, term + '\n');
    const t0 = Date.now();
    const child = spawn(GMAPS, ['-fast-mode', '-geo', `${lat},${lon}`, '-zoom', '13', '-radius', '12000', '-depth', '5', '-input', qf, '-results', of, '-json', '-c', '1', '-exit-on-inactivity', '1m'], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = ''; child.stderr.on('data', d => { err = (err + d).slice(-4000); });
    const killer = setTimeout(() => child.kill('SIGKILL'), 150000);
    child.on('close', async () => {
      clearTimeout(killer);
      const places = [];
      try { for (const line of (await readFile(of, 'utf8')).split('\n')) { if (!line.trim()) continue; let v; try { v = JSON.parse(line); } catch { continue; } for (const o of (Array.isArray(v) ? v : [v])) if (o && (o.place_id || o.data_id || o.cid)) places.push({ id: o.place_id || o.data_id || o.cid, site: o.web_site || o.website || null, hours: !!hoursSummary(o.open_hours), rating: +o.review_rating > 0 }); } } catch { /* none */ }
      rm(qf, { force: true }); rm(of, { force: true });
      const blocked = !places.length && /(429|unusual traffic|google\.com\/sorry|recaptcha)/i.test(err);
      resolve({ places, blocked, ms: Date.now() - t0 });
    });
  });
}

const dir = await mkdtemp(join(tmpdir(), 'ls-'));
const jobs = CITIES.flatMap(c => TERMS.map(t => [c, t]));
const leads = new Map(), times = [], counts = [];
let blocked = 0, next = 0, raw = 0, withHours = 0, withRating = 0;
const t0 = Date.now();
await Promise.all(Array.from({ length: MAPC }, async () => {
  while (next < jobs.length) {
    const [c, t] = jobs[next++];
    const r = await search(c, t, dir);
    times.push(r.ms); counts.push(r.places.length); raw += r.places.length;
    if (r.blocked) blocked++;
    for (const p of r.places) if (!leads.has(p.id)) { leads.set(p.id, p.site); if (p.hours) withHours++; if (p.rating) withRating++; }
  }
}));
const mapMin = (Date.now() - t0) / 60000;
rm(dir, { recursive: true, force: true });

// Website checks on a sample of the leads that have a website (same check as a search with "contact form" on).
const sites = [...leads.values()].filter(Boolean).sort(() => Math.random() - 0.5).slice(0, CHECKS);
const openForms = [], captchaForms = [], sig = { read: 0, founded: 0, chat: 0, ads: 0, tagmgr: 0, rules: {}, chats: {}, adp: {} }, sigSites = [];
const tally = { open: 0, captcha: 0, none: 0, down: 0, other: 0 }, ctimes = [];
let ci = 0; const t1 = Date.now();
await Promise.all(Array.from({ length: 16 }, async () => {
  while (ci < sites.length) {
    const url = sites[ci++], s0 = Date.now();
    try {
      const r = await checkSite(url, { form: true, email: false });
      if (r.signals) {
        const g = r.signals; sig.read++; sigSites.push([url, g]);
        if (g.founded) { sig.founded++; sig.rules[g.why] = (sig.rules[g.why] || 0) + 1; }
        if (g.chat) { sig.chat++; sig.chats[g.chat] = (sig.chats[g.chat] || 0) + 1; }
        if (g.ads) { sig.ads++; for (const a of g.ads.split(', ')) sig.adp[a] = (sig.adp[a] || 0) + 1; }
        if (g.tagmgr) sig.tagmgr++;
      }
      if ([FORM.NEEDS_BROWSER, FORM.OPEN, FORM.CAPTCHA].includes(r.form) || (r.form === FORM.NONE && (r.site === SITE.LOADS || r.site === SITE.SLOW))) { try { const b = await browserFormCheck(r.form_url || url); if (b.form !== FORM.NEEDS_BROWSER) Object.assign(r, b); } catch { /* keep */ } }
      if (r.site === SITE.DOWN || r.site === SITE.PARKED || r.site === SITE.BLOCKED) tally.down++;
      else if (r.form === FORM.OPEN) { tally.open++; openForms.push(r.form_url || url); } else if (r.form === FORM.CAPTCHA) { tally.captcha++; captchaForms.push(r.form_url || url); } else if (r.form === FORM.NONE) tally.none++; else tally.other++;
    } catch { tally.other++; }
    ctimes.push(Date.now() - s0);
  }
}));
// Precision: can the robot actually fill the forms the check marked open? Test mode, nothing is submitted.
const sample = openForms.sort(() => Math.random() - 0.5).slice(0, 40), prec = { fillable: 0, captcha: 0, none: 0, other: 0 };
// And the other way: do the sites marked CAPTCHA really show one? (A wrong CAPTCHA label sends a sendable lead to you by hand.)
const capSample = captchaForms.sort(() => Math.random() - 0.5).slice(0, 25), capPrec = { captcha: 0, fillable: 0, other: 0 };
const profile = { firstName: 'Test', lastName: 'Visitor', email: 'test@example.com', phone: '(512) 555-0100', company: 'Example Co', website: 'example.com', city: 'Austin', state: 'TX', stateName: 'Texas', zip: '78701', country: 'United States', address: '100 Congress Ave', subject: 'Quick question', message: 'Hello, this is a test message that is never sent.' };
let pi = 0;
const br = await getBrowser();
await Promise.all(Array.from({ length: 4 }, async () => {
  while (pi < sample.length) {
    const u = sample[pi++], ctx = await br.newContext({ viewport: { width: 1280, height: 900 } }), pg = await ctx.newPage();
    let r; try { r = await Promise.race([submitForm(pg, u, profile, { lead: { name: 'Test' }, dryRun: true }), new Promise((_, rej) => setTimeout(() => rej(new Error('t')), 90000))]); } catch { r = { status: 'failed', reason: 'error' }; }
    if (r.status === 'ready') prec.fillable++; else if (r.reason === 'captcha') prec.captcha++; else if (r.reason === 'no-form') prec.none++; else prec.other++;
    await ctx.close().catch(() => {});
  }
}));
pi = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  while (pi < capSample.length) {
    const u = capSample[pi++], ctx = await br.newContext({ viewport: { width: 1280, height: 900 } }), pg = await ctx.newPage();
    let r; try { r = await Promise.race([submitForm(pg, u, profile, { lead: { name: 'Test' }, dryRun: true }), new Promise((_, rej) => setTimeout(() => rej(new Error('t')), 90000))]); } catch { r = { status: 'failed', reason: 'error' }; }
    if (r.reason === 'captcha') capPrec.captcha++; else if (r.status === 'ready') capPrec.fillable++; else capPrec.other++;
    await ctx.close().catch(() => {});
  }
}));
// Signals check: the quick check reads the page code as downloaded. A real browser also runs the page's scripts, so it sees
// widgets and tags loaded later (by a tag manager, for example). How much does the quick check miss, or wrongly claim?
const sv = sigSites.sort(() => Math.random() - 0.5).slice(0, 40), cmp = { n: 0, chat: [0, 0, 0, 0], ads: [0, 0, 0, 0], yrs: [0, 0, 0, 0] };   // [both, neither, quick only, browser only]
const tick = (a, x, y) => a[x && y ? 0 : !x && !y ? 1 : x ? 2 : 3]++;
pi = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  while (pi < sv.length) {
    const [u, g] = sv[pi++], ctx = await br.newContext({ viewport: { width: 1280, height: 900 } }), pg = await ctx.newPage(), reqs = [];
    pg.on('request', rq => reqs.push(rq.url()));
    try {
      await pg.goto(u, { waitUntil: 'load', timeout: 30000 }); await pg.waitForTimeout(8000);
      const b = detectSignals([{ html: (await pg.content()) + '\n' + reqs.map(x => `<script src="${x}"></script>`).join('\n') }]);
      cmp.n++; tick(cmp.chat, !!g.chat, !!b.chat); tick(cmp.ads, !!g.ads, !!b.ads); tick(cmp.yrs, !!g.founded, !!b.founded);
    } catch { /* site failed in the browser: not counted */ }
    await ctx.close().catch(() => {});
  }
}));
await closeBrowser();
const checkMin = (Date.now() - t1) / 60000;

const withSite = [...leads.values()].filter(Boolean).length, n = sites.length || 1;
const openRate = tally.open / n, siteRate = withSite / Math.max(1, leads.size), usable = openRate * siteRate;
const perSearch = leads.size / jobs.length;
say(`## Lead supply test: ${TERMS.length} trades × ${CITIES.length} cities`);
say('');
say('| Measure | Result |');
say('| --- | --- |');
say(`| Map searches | ${jobs.length} in ${mapMin.toFixed(1)} min (${MAPC} at a time), typical ${(q(times, 0.5) / 1000).toFixed(0)} s, slowest 5% ${(q(times, 0.95) / 1000).toFixed(0)} s |`);
say(`| Google slowdowns (blocked searches) | ${blocked} of ${jobs.length} |`);
say(`| Results | ${raw} total, ${leads.size} unique businesses (${Math.round((1 - leads.size / Math.max(1, raw)) * 100)}% duplicates across searches) |`);
say(`| New businesses per search | ${perSearch.toFixed(0)} |`);
say(`| With a website | ${Math.round(siteRate * 100)}% |`);
say(`| Website checks | ${sites.length} in ${checkMin.toFixed(1)} min, typical ${(q(ctimes, 0.5) / 1000).toFixed(1)} s |`);
say(`| Of checked sites | ${Math.round(tally.open / n * 100)}% open form, ${Math.round(tally.captcha / n * 100)}% CAPTCHA, ${Math.round(tally.none / n * 100)}% no form, ${Math.round(tally.down / n * 100)}% down or parked |`);
say(`| Robot could fill the "open form" sites (test mode, ${sample.length} checked) | ${prec.fillable} (${Math.round(prec.fillable / Math.max(1, sample.length) * 100)}%), ${prec.captcha} CAPTCHA, ${prec.none} no form, ${prec.other} other |`);
say(`| Robot also saw a CAPTCHA on the "CAPTCHA" sites (test mode, ${capSample.length} checked) | ${capPrec.captcha} (${Math.round(capPrec.captcha / Math.max(1, capSample.length) * 100)}%), ${capPrec.fillable} were fillable after all, ${capPrec.other} other |`);
say(`| Usable leads (open form) per business found | ${Math.round(usable * 100)}% |`);
const pc = (a, b) => `${Math.round(a / Math.max(1, b) * 100)}%`, top = o => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ') || 'none';
say('');
say('### Signals for messages');
say('');
say('| Signal | Result |');
say('| --- | --- |');
say(`| Google rating (map listing) | ${pc(withRating, leads.size)} of businesses |`);
say(`| Opening hours (map listing) | ${pc(withHours, leads.size)} of businesses |`);
say(`| Years in business stated on the site | ${pc(sig.founded, sig.read)} of ${sig.read} sites read · how: ${top(sig.rules)} |`);
say(`| Chat widget | ${pc(sig.chat, sig.read)} · ${top(sig.chats)} |`);
say(`| Ad tags | ${pc(sig.ads, sig.read)} · ${top(sig.adp)} · Google Tag Manager on ${pc(sig.tagmgr, sig.read)} (can hide ad tags) |`);
const cmpRow = (k, a) => `| ${k}: quick check vs real browser (${cmp.n} sites) | agree on ${a[0] + a[1]} (${a[0]} found by both), quick check only ${a[2]}, browser only ${a[3]} |`;
say(cmpRow('Chat widget', cmp.chat)); say(cmpRow('Ads', cmp.ads)); say(cmpRow('Years in business', cmp.yrs));
const need = usable ? Math.ceil(1000 / usable) : null, searches = need ? Math.ceil(need / Math.max(1, perSearch)) : null;
const minutes = searches ? Math.ceil(searches / jobs.length * mapMin + need * (checkMin / n)) : null;
say('');
say(need ? `To send 1,000 forms a day: about ${need.toLocaleString('en-US')} new businesses a day, roughly ${searches} map searches (new trade and city areas each day), about ${minutes} runner minutes a day.` : 'Not enough data to project.');
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, out.join('\n') + '\n');
