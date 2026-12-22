// Overview: the landing page. The numbers that matter, in one look, each linking to the page where you act on them.
// Everything comes from data the app already has (leads in this browser, Search history, Campaigns), so it matches the
// other pages exactly and adds no database writes; the Campaigns data is refreshed every 5 minutes while you're here.
import { overviewStats, compact } from './shared/overview.js';
import { ptClock, arcPath } from './shared/deck.js';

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
const n = v => (v === null || v === undefined ? '<span class="ov-wait">—</span>' : compact(v));

/** Today's sending: how much of the daily limit is used, then where it went. */
function todayPanel(s) {
  const have = s.sentToday !== null, p = have && s.cap ? Math.min(1, s.sentToday / s.cap) : 0;
  const sending = (s.campaigns || []).some(c => c.sending);
  return `<section class="card ov-card"><div class="ov-today">
      <div class="ov-tl"><h3>Sent today</h3><span class="ov-state ${sending ? 'live' : ''}">${!s.campaigns ? '' : sending ? '<i></i>Sending now' : 'Not sending right now'}</span></div>
      <div class="ov-tn"><b class="num">${have ? A.fmt(s.sentToday) : n(null)}</b><span>${have ? `of ${A.fmt(s.cap)} forms` : 'forms'}</span></div>
      <div class="ov-tb" role="img" aria-label="${have ? `${Math.round(p * 100)}% of today's limit used` : 'Loading'}"><i style="width:${(p * 100).toFixed(1)}%"></i></div>
    </div><div class="ov-list">${campaignsBlock(s)}</div></section>`;
}
/** What to do next, most urgent first. Empty means the robot has everything it needs. */
function todoPanel(s, o) {
  const items = [];
  for (const a of (o.alerts || [])) if (a.href !== '#manual') items.push([a.level === 'bad' ? 'bad' : 'warn', a.text, a.href || '#campaigns', 'Open']);
  if (s.manual) items.unshift(['hot', `<b class="num">${A.fmt(s.manual)}</b> ${s.manual === 1 ? 'lead' : 'leads'} to contact by hand`, '#manual', 'Open queue', true]);
  const week = Date.now() - 3 * 86400e3;
  for (const j of (A.ST.searches || []).filter(j => j.kind !== 'outreach' && j.status === 'failed' && (j.finished_at || j.created_at) > week).slice(0, 2)) items.push(['bad', `Search “${j.name}” stopped early`, '#find', 'Resume']);
  if (o.loaded && !o.senders?.length) items.push(['warn', 'Add a sender profile so campaigns can send', '#senders', 'Add']);
  if (s.campaigns && !s.activeCampaigns) items.push(['warn', 'No campaign is running', '#campaigns', 'Campaigns']);
  if (s.ready) items.push(['go', `<b class="num">${A.fmt(s.ready)}</b> new leads with a form, not in a campaign yet`, '#leads', 'Leads', true]);
  return `<section class="card ov-card"><div class="card-h"><h3>Next up</h3></div><div class="ov-list">${!o.loaded ? '<div class="ov-empty">Loading…</div>'
    : items.length ? items.slice(0, 6).map(([k, t, href, act, html]) => `<a class="ov-todo ${k}" href="${href}"><i aria-hidden="true"></i><span>${html ? t : A.esc(t)}</span><em>${act}</em></a>`).join('')
      : '<div class="ov-empty">Nothing needs you right now.</div>'}</div></section>`;
}
function funnel(s) {
  const rows = [['Found', s.total, 'Leads in your list'], ['With a form', s.withForm, 'A contact form was found on their website'], ['Reached', s.reached, 'Leads marked Contacted'], ['Replied', s.replied, 'Leads marked Replied']];
  const max = Math.max(1, s.total);
  return rows.map(([l, v, t], i) => {
    const prev = i ? rows[i - 1][1] : 0;
    return `<div class="ov-frow" data-tip="${A.esc(`${t}: ${A.fmt(v)}${i ? ` (${prev ? fmtPct(v / prev) : '0%'} of ${rows[i - 1][0].toLowerCase()})` : ''}`)}">
      <span class="ov-fl">${l}</span><div class="ov-fbar"><i style="width:${Math.max(v ? 0.8 : 0, v / max * 100).toFixed(2)}%"></i></div>
      <b class="num">${compact(v)}</b><small class="num">${i ? (prev ? fmtPct(v / prev) : '–') : ''}</small></div>`;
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
      <span class="ov-dot ${st}" aria-hidden="true"></span><div class="ov-cn"><b>${A.esc(c.name)}</b><small>${lbl}, ${compact(c.sent)} sent so far</small></div>
      <div class="ov-ct" data-tip="${A.esc(c.limit ? `${A.fmt(c.today)} of ${A.fmt(c.limit)} sent today` : `${A.fmt(c.today)} sent today (automatic daily limit)`)}"><b class="num">${compact(c.today)}</b><small>today</small>${c.limit ? `<div class="ov-mini"><i style="width:${(lim * 100).toFixed(1)}%"></i></div>` : ''}</div></a>`;
  }).join('') + (s.campaigns.length > 5 ? `<a class="ov-more" href="#campaigns">All ${A.fmt(s.campaigns.length)} campaigns ${A.ic('arrow', 13)}</a>` : '');
}
function searchesBlock(s) {
  if (!s.searches.length) return `<div class="ov-empty">No search running. <a class="linkbtn" href="#find">Find leads</a></div>`;
  return s.searches.slice(0, 4).map(j => `<a class="ov-search" href="#find">
    <span class="ov-dot live" aria-hidden="true"></span><div class="ov-cn"><b>${A.esc(j.name)}</b><small>${j.status === 'queued' ? 'Starting' : `${compact(j.found || 0)} ${j.form ? 'with a form' : 'new leads'} so far`}</small></div>
    <div class="ov-sp"><div class="ov-mini"><i style="width:${(Math.min(1, j.pct) * 100).toFixed(1)}%"></i></div><small class="num">${Math.round(j.pct * 100)}%</small></div></a>`).join('');
}

function body() {
  const s = stats(), o = OS();
  return `
  <div class="ov-grid lead">${todayPanel(s)}${todoPanel(s, o)}</div>
  <div class="ov-grid lead">
    <section class="card ov-card"><div class="card-h"><div><h3>Leads added</h3><p><b class="num">${compact(s.addedToday)}</b> today, <b class="num">${compact(s.addedWeek)}</b> in the last 7 days</p></div></div>
      <div class="ov-chart">${addedChart(s)}</div></section>
    <section class="card ov-card"><div class="card-h"><h3>From found to reached</h3></div>
      <div class="ov-funnel">${funnel(s)}</div>
      ${s.searches.length ? `<div class="ov-list ov-run">${searchesBlock(s)}</div>` : ''}</section>
  </div>`;
}

function view() {
  return `<div class="head"><div><h1>${greet()}</h1></div>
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
  const el = e.target.closest?.('.ov [data-tip]');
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
