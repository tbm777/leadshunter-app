// Overview: the landing page. The numbers that matter, in one look, each linking to the page where you act on them.
// Everything comes from data the app already has (leads in this browser, Search history, Campaigns), so it matches the
// other pages exactly and adds no database writes; the Campaigns data is refreshed every 5 minutes while you're here.
import { overviewStats, compact } from './shared/overview.js';
import { ptClock } from './shared/deck.js';

let A, OS = () => ({}), timer = null, lastLoad = 0;
// Campaign numbers come from the server (reads only, no writes); fetched at most every 5 minutes, and only while the tab is
// visible. Leads and searches need no extra requests: the app keeps them up to date already.
const REFRESH_MS = 5 * 60e3;
const fmtPct = x => (x >= 0.1 ? Math.round(x * 100) : Math.round(x * 1000) / 10) + '%';
const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' });

function stats() {
  const o = OS();
  return overviewStats({ leads: A.ST.leads, searches: A.ST.searches, campaigns: o.loaded ? o.campaigns : null, limits: o.loaded ? o.limits : null, manual: o.manual });
}
const greet = () => { const h = ptClock().hour; return h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const n = v => (v === null || v === undefined ? '<span class="ov-wait">—</span>' : A.fmt(v));

/** Today's forms against the daily cap for all campaigns together. */
function ring(s) {
  const r = 54, C = 2 * Math.PI * r, have = s.sentToday !== null;
  const p = have && s.cap ? Math.min(1, s.sentToday / s.cap) : 0;
  return `<a class="ov-ring" href="#campaigns" data-tip="${have ? `${A.fmt(s.sentToday)} of ${A.fmt(s.cap)} forms sent today (all campaigns, Pacific time)` : 'Loading'}">
    <svg viewBox="0 0 132 132" aria-hidden="true"><defs><linearGradient id="ovRingGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFB07A"/><stop offset="1" stop-color="#EE6420"/></linearGradient></defs>
      <circle cx="66" cy="66" r="${r}" class="ov-ring-bg"/><circle cx="66" cy="66" r="47.5" class="ov-ring-dial"/>${p > 0 ? `<circle cx="66" cy="66" r="${r}" class="ov-ring-fg" stroke-dasharray="${(p * C).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 66 66)"/>` : ''}
      ${[0, 0.25, 0.5, 0.75].map(t => `<line x1="66" y1="6" x2="66" y2="11" class="ov-tick" transform="rotate(${t * 360} 66 66)"/>`).join('')}</svg>
    <div><b class="num">${have ? compact(s.sentToday) : n(null)}</b><span>forms sent today</span><small class="num">${have ? `of ${compact(s.cap)} a day` : ''}</small></div></a>`;
}
function kpi(href, label, value, sub, cls = '', tip = '', icon = '') {
  return `<a class="ov-kpi ${cls}" href="${href}"${tip ? ` data-tip="${A.esc(tip)}"` : ''}><span class="ov-kh">${icon ? `<i class="ov-ki" aria-hidden="true">${A.ic(icon, 14)}</i>` : ''}${label}</span><b class="num">${value}</b><small>${sub}</small></a>`;
}
/** Short number for a tile (1.2k), with the exact one for the hover text. */
const cn = v => (v === null || v === undefined ? '<span class="ov-wait">—</span>' : compact(v));
function funnel(s) {
  const rows = [['Found', s.total, 'Leads in your list'], ['With a form', s.withForm, 'A contact form was found on their website'], ['Reached', s.reached, 'Leads marked Contacted']];
  const max = Math.max(1, s.total);
  return rows.map(([l, v, t], i) => {
    const prev = i ? rows[i - 1][1] : 0;
    return `<div class="ov-frow" data-tip="${A.esc(`${t}: ${A.fmt(v)}${i ? ` (${prev ? fmtPct(v / prev) : '0%'} of ${rows[i - 1][0].toLowerCase()})` : ''}`)}">
      <span class="ov-fl">${l}</span><div class="ov-fbar"><i style="width:${Math.max(v ? 0.8 : 0, v / max * 100).toFixed(2)}%"></i></div>
      <b class="num">${A.fmt(v)}</b><small class="num">${i ? (prev ? fmtPct(v / prev) : '–') : ''}</small></div>`;
  }).join('');
}
function addedChart(s) {
  const max = Math.max(1, ...s.added), W = 100 / s.added.length;
  const bars = s.added.map((v, i) => {
    const h = v / max * 100, d = dayFmt.format(new Date(s.addedDays[i] + 12 * 3600e3));
    return `<div class="ov-bar${i === s.added.length - 1 ? ' today' : ''}" style="width:${W}%" data-tip="${A.esc(`${d}: ${A.fmt(v)} lead${v === 1 ? '' : 's'} added`)}"><i style="height:${v ? Math.max(3, h) : 0}%"></i></div>`;
  }).join('');
  const first = dayFmt.format(new Date(s.addedDays[0] + 12 * 3600e3)).replace(/^\w+, /, '');
  return `<div class="ov-bars" role="img" aria-label="Leads added per day, last ${s.added.length} days">${bars}</div><div class="ov-axis"><span>${first}</span><span>Today</span></div>`;
}
function campaignsBlock(s) {
  if (!s.campaigns) return '<div class="ov-empty">Loading campaigns…</div>';
  if (!s.campaigns.length) return `<div class="ov-empty">No campaigns yet. <a class="linkbtn" href="#campaigns">Create one</a></div>`;
  return s.campaigns.slice(0, 5).map(c => {
    const st = c.status === 'active' ? (c.sending ? 'live' : 'ok') : c.status === 'paused' ? 'warn' : 'idle';
    const lbl = c.status === 'active' ? (c.sending ? 'Sending' : 'Active') : c.status === 'paused' ? 'Paused' : 'Draft';
    const lim = c.limit ? Math.min(1, c.today / c.limit) : 0;
    return `<a class="ov-camp" href="#campaign/${c.id}">
      <span class="ov-dot ${st}" aria-hidden="true"></span><div class="ov-cn"><b>${A.esc(c.name)}</b><small>${lbl} · ${A.fmt(c.sent)} sent</small></div>
      <div class="ov-ct" data-tip="${A.esc(c.limit ? `${A.fmt(c.today)} of ${A.fmt(c.limit)} sent today` : `${A.fmt(c.today)} sent today (automatic daily limit)`)}"><b class="num">${A.fmt(c.today)}</b><small>today</small>${c.limit ? `<div class="ov-mini"><i style="width:${(lim * 100).toFixed(1)}%"></i></div>` : ''}</div></a>`;
  }).join('') + (s.campaigns.length > 5 ? `<a class="ov-more" href="#campaigns">All ${A.fmt(s.campaigns.length)} campaigns ${A.ic('arrow', 13)}</a>` : '');
}
function searchesBlock(s) {
  if (!s.searches.length) return `<div class="ov-empty">No search running. <a class="linkbtn" href="#find">Find leads</a></div>`;
  return s.searches.slice(0, 4).map(j => `<a class="ov-search" href="#find">
    <span class="ov-dot live" aria-hidden="true"></span><div class="ov-cn"><b>${A.esc(j.name)}</b><small>${j.status === 'queued' ? 'Starting' : `${A.fmt(j.found || 0)} ${j.form ? 'with a form' : 'new leads'} so far`}</small></div>
    <div class="ov-sp"><div class="ov-mini"><i style="width:${(Math.min(1, j.pct) * 100).toFixed(1)}%"></i></div><small class="num">${Math.round(j.pct * 100)}%</small></div></a>`).join('');
}

function body() {
  const s = stats(), o = OS();
  return `
  <section class="ov-hero">
    <div class="ov-hh"><span class="ov-eb"><i aria-hidden="true"></i>Today · ${dayFmt.format(new Date())}</span><span class="ov-reset">Daily count resets at midnight PT</span></div>
    ${ring(s)}
    <div class="ov-kpis">
      ${kpi('#leads', 'To contact', cn(s.ready), 'New leads with a form', 'info', `${A.fmt(s.ready)} leads still marked New whose website has a contact form`, 'leads')}
      ${kpi('#manual', 'Need you', cn(o.loaded ? s.manual : null), 'In the Manual queue', s.manual ? 'manual hot' : 'manual', `${o.loaded ? A.fmt(s.manual) + ' forms' : 'Forms'} the robot handed to you (CAPTCHA, a call, or a check)`, 'manual')}
      ${kpi('#leads', 'Reached', cn(s.reached), s.reached ? 'Leads marked Contacted' : 'None reached yet', 'ok', `${A.fmt(s.reached)} leads marked Contacted`, 'check')}
      ${kpi('#campaigns', 'Live campaigns', n(s.activeCampaigns), s.sentAll !== null ? `${compact(s.sentAll)} forms sent in all` : 'Loading', 'teal', s.sentAll !== null ? `${A.fmt(s.activeCampaigns)} active campaigns · ${A.fmt(s.sentAll)} forms sent in all` : 'Active campaigns', 'campaigns')}
    </div>
  </section>
  <div class="ov-grid">
    <section class="card ov-card"><div class="card-h"><div><h3>Pipeline</h3><p>From found to reached, with the share kept at each step</p></div><a class="linkbtn" href="#leads">Leads ${A.ic('arrow', 13)}</a></div>
      <div class="ov-funnel">${funnel(s)}</div></section>
    <section class="card ov-card"><div class="card-h"><div><h3>Leads added</h3><p><b class="num">${A.fmt(s.addedToday)}</b> today · <b class="num">${A.fmt(s.addedWeek)}</b> in the last 7 days</p></div><a class="linkbtn" href="#find">Find leads ${A.ic('arrow', 13)}</a></div>
      <div class="ov-chart">${addedChart(s)}</div></section>
  </div>
  <div class="ov-grid">
    <section class="card ov-card"><div class="card-h"><div><h3>Campaigns</h3><p>Today's sends per campaign</p></div><a class="linkbtn" href="#campaigns">Campaigns ${A.ic('arrow', 13)}</a></div>
      <div class="ov-list">${campaignsBlock(s)}</div></section>
    <section class="card ov-card"><div class="card-h"><div><h3>Lead searches</h3><p>Searching Google Maps right now</p></div><a class="linkbtn" href="#find">Search history ${A.ic('arrow', 13)}</a></div>
      <div class="ov-list">${searchesBlock(s)}</div></section>
  </div>`;
}

function view() {
  return `<div class="head"><div><div class="eyebrow">Workspace</div><h1>Overview</h1><p>${greet()}. Here's where things stand right now.</p></div>
    <span class="ov-live" id="ov-live"><i aria-hidden="true"></i>Live · ${timeFmt.format(new Date())} PT</span></div>
  <div id="ov" class="ov">${body()}</div><div class="ov-tip" id="ov-tip" role="tooltip" hidden></div>`;
}
/** Redraw the numbers in place (no page jump) while the Overview is open. */
export function refreshOverview() {
  const el = A && A.currentView() === 'overview' && document.getElementById('ov'); if (!el) return;
  el.innerHTML = body();
  const lv = document.getElementById('ov-live'); if (lv) lv.innerHTML = `<i aria-hidden="true"></i>Live · ${timeFmt.format(new Date())} PT`;
}
async function reload() {
  lastLoad = Date.now();
  try { await A.loadOutreach(); } catch { /* the page keeps the last numbers */ }
  refreshOverview();
}
function mount() {
  clearInterval(timer);
  // Campaign numbers: fresh on arrival if older than 5 minutes, then every 5 minutes. Leads and searches redraw every 15 s
  // from what the app already keeps up to date (no request).
  // (On first open the app is already loading it, and the page redraws when it arrives.)
  if (OS().loaded && Date.now() - Math.max(lastLoad, OS().loadedAt || 0) > REFRESH_MS) reload();
  timer = setInterval(() => {
    if (A.currentView() !== 'overview') { clearInterval(timer); timer = null; return; }
    if (document.hidden) return;
    if (Date.now() - Math.max(lastLoad, OS().loadedAt || 0) > REFRESH_MS) reload(); else refreshOverview();
  }, 15e3);
}

// One floating tooltip for every mark with data-tip (bars, funnel rows, ring, numbers).
function tip(e) {
  const t = document.getElementById('ov-tip'); if (!t) return;
  const el = e.target.closest?.('.ov [data-tip], .ov-hero [data-tip]');
  if (!el) { t.hidden = true; return; }
  t.textContent = el.dataset.tip; t.hidden = false;
  const r = el.getBoundingClientRect(), w = t.offsetWidth, x = Math.min(window.innerWidth - w - 8, Math.max(8, r.left + r.width / 2 - w / 2));
  t.style.left = x + 'px'; t.style.top = Math.max(8, r.top - t.offsetHeight - 8) + 'px';
}

export function install(ctx, getOS) {
  A = ctx; OS = getOS;
  ctx.V.overview = view;
  ctx.MOUNT.overview = mount;
  ctx.TITLES.overview = 'Overview';
  document.addEventListener('mouseover', tip);
  document.addEventListener('focusin', tip);
  window.addEventListener('scroll', () => { const t = document.getElementById('ov-tip'); if (t) t.hidden = true; }, { passive: true });
}
