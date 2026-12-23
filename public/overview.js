// Overview: the landing page. The numbers that matter, in one look, each linking to the page where you act on them.
// Everything comes from data the app already has (leads in this browser, Search history, Campaigns), so it matches the
// other pages exactly and adds no database writes; the Campaigns data is refreshed every 5 minutes while you're here.
import { overviewStats, compact } from './shared/overview.js';
import { ptClock } from './shared/deck.js';
import { isCleared, clearIt } from './shared/cleared.js';
import { sprintCard, draw as drawSprint } from './sprint.js';

let A, OS = () => ({}), timer = null, lastLoad = 0;
// Campaign numbers come from the server (reads only, no writes); fetched at most every 5 minutes, and only while the tab is
// visible. Leads and searches need no extra requests: the app keeps them up to date already.
const REFRESH_MS = 5 * 60e3;
const fmtPct = x => (x >= 0.1 ? Math.round(x * 100) : Math.round(x * 1000) / 10) + '%';
const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric' });
const wdFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short' });
const timeFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' });

function stats() {
  const o = OS();
  return overviewStats({ leads: A.ST.leads, searches: A.ST.searches, campaigns: o.loaded ? o.campaigns : null, limits: o.loaded ? o.limits : null, manual: o.manual });
}
const greet = () => { const h = ptClock().hour; return h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const n = v => (v === null || v === undefined ? '<span class="ov-wait">—</span>' : compact(v));

/** How much of today's limit is used, as a ring. Round ends only once the arc is longer than they are. */
const RING = 2 * Math.PI * 65;
const ring = p => `<svg viewBox="0 0 148 148" aria-hidden="true"><circle cx="74" cy="74" r="65"/>${p > 0 ? `<circle class="on" cx="74" cy="74" r="65" stroke-linecap="${p > 0.03 && p < 1 ? 'round' : 'butt'}" stroke-dasharray="${(RING * p).toFixed(1)} ${RING.toFixed(1)}" transform="rotate(-90 74 74)"/>` : ''}</svg>`;
/** New leads on each of the last 7 days; today is the strong one. */
function weekBars(s) {
  const v = s.added.slice(-7), at = s.addedDays.slice(-7), top = Math.max(1, ...v);
  return `<div class="ov-wk" role="img" aria-label="New leads a day: ${v.map((x, i) => `${wdFmt.format(at[i] + 432e5)} ${A.fmt(x)}`).join(', ')}">${v.map((x, i) => `<i class="${i === 6 ? 't' : ''}" title="${i === 6 ? 'Today' : dayFmt.format(at[i] + 432e5)}: ${A.fmt(x)}"><u style="height:${x ? Math.max(6, x / top * 100).toFixed(0) : 0}%"></u></i>`).join('')}</div>`;
}
/** Today, in one strip: what went out, what goes next, what came in, and what needs a person. */
function todayStrip(s) {
  const have = s.sentToday !== null, p = have && s.cap ? Math.min(1, s.sentToday / s.cap) : 0;
  const pct = p > 0 && p < 0.01 ? 'Under 1%' : `${Math.floor(p * 100 + 1e-9)}%`;   // never says 100% before it is
  const sending = (s.campaigns || []).some(c => c.sending);
  const cell = (href, label, v, note, cls = '', mid = '') => `<a class="ov-cell ${cls}" href="${href}"><span>${label}</span><b class="num">${v}</b>${mid}${note}</a>`;
  const small = t => `<small>${t}</small>`;
  return `<section class="ov-strip" aria-label="Today">
    <a class="ov-cell main" href="#campaigns"><div class="ov-ring">${ring(p)}<div><b class="num">${have ? A.fmt(s.sentToday) : n(null)}</b><small>sent today</small></div></div>
      <div class="ov-of">${!have ? small('Loading') : s.cap ? `<b class="num">${pct}</b><small>of today's ${A.fmt(s.cap)}</small><small class="lf">${s.cap > s.sentToday ? `${A.fmt(s.cap - s.sentToday)} left` : 'Limit reached'}</small>` : small('No daily limit yet')}${sending ? '<em class="ov-now"><i></i>Sending now</em>' : ''}</div></a>
    ${cell('#campaigns', 'Waiting to send', n(s.waiting), small(s.activeCampaigns === null ? '' : s.activeCampaigns ? `in ${A.fmt(s.activeCampaigns)} active campaign${s.activeCampaigns === 1 ? '' : 's'}` : 'no active campaign'))}
    ${cell('#leads', 'New leads today', compact(s.addedToday), small(`${compact(s.addedWeek)} in the last 7 days`), '', s.addedWeek ? weekBars(s) : '')}
    ${cell('#manual', 'Need you', s.campaigns ? n(s.manual) : n(null), s.manual ? '<em class="btn sm">Open queue</em>' : small('queue is clear'), s.manual ? 'hot' : '')}
  </section>`;
}
/* ---- The bell: what to look at, most urgent first (the Manual queue has its own number above). */
const BELL = { open: false, html: '' };
function news() {
  const o = OS(), out = [];   // { k: key, hot: a problem (counted on the bell), i: icon, t: title, d: detail, href, act }
  if (!o.loaded) return out;
  const say = { pause: ['pause', n => `${n} is paused`], stall: ['clock', n => `${n} is not sending`], job: ['alert', n => `${n}: a run stopped early`] };
  for (const a of (o.alerts || [])) {
    if (a.key === 'manual') continue;
    if (a.kind === 'pause' && o.campaigns.find(c => c.id === a.cid)?.status !== 'paused') continue;   // resumed since
    const [i, t] = say[a.kind] || ['alert', () => a.text];
    out.push({ k: a.key, hot: 1, i, t: t(a.name), d: a.note || '', href: a.cid ? `#campaign/${a.cid}` : a.href || '#campaigns', act: 'Open campaign' });
  }
  const recent = Date.now() - 3 * 86400e3;
  for (const j of (A.ST.searches || []).filter(j => j.kind !== 'outreach' && j.status === 'failed' && (j.finished_at || j.created_at) > recent).slice(0, 2)) out.push({ k: `search-${j.id}-${j.finished_at || ''}`, hot: 1, i: 'alert', t: `Search “${j.name}” stopped early`, d: 'The leads found so far are saved.', href: '#find', act: 'Resume search' });
  if (!o.senders?.length) out.push({ k: 'nosender', hot: 1, i: 'senders', t: 'No sender profile yet', d: 'Campaigns need one to send.', href: '#senders', act: 'Add a profile' });
  const s = stats();
  if (s.campaigns?.length && !s.activeCampaigns) out.push({ k: 'idle', i: 'campaigns', t: 'No campaign is running', d: 'Start or resume one to send today.', href: '#campaigns', act: 'Open campaigns' });
  if (s.ready) out.push({ k: 'ready', i: 'campaigns', t: `${A.fmt(s.ready)} lead${s.ready === 1 ? ' is' : 's are'} ready`, d: 'They have a contact form and are still new.', href: '#leads', act: 'See leads' });
  return out.filter(x => !isCleared(x.k));
}
function bellHTML() {
  const l = news(), hot = l.filter(x => x.hot).length;
  return `<button class="nb-btn" id="nb-btn" aria-expanded="${BELL.open}" aria-controls="nb-pop" aria-label="Notifications${hot ? `, ${hot} need${hot === 1 ? 's' : ''} a look` : ''}">${A.ic('bell', 19)}${hot ? `<em class="num">${hot > 9 ? '9+' : hot}</em>` : ''}</button>
    <section class="nb-pop" id="nb-pop" aria-label="Notifications"${BELL.open ? '' : ' hidden'}><h3>Notifications</h3>${l.map(x => `<div class="nb-it ${x.hot ? 'bad' : ''}"><i aria-hidden="true">${A.ic(x.i, 17)}</i><div><b>${A.esc(x.t)}</b>${x.d ? `<p>${A.esc(x.d)}</p>` : ''}<a href="${x.href}">${x.act}</a></div><button data-nbx="${A.esc(x.k)}" aria-label="Clear">${A.ic('x', 14)}</button></div>`).join('')
      || `<p class="nb-none">${OS().loaded ? `${A.ic('check', 16)}Nothing needs you right now` : 'Loading'}</p>`}</section>`;
}
/** Redraw the bell only when something in it changed, so an open list never jumps or loses focus. */
function drawBell() {
  const el = document.getElementById('nb'); if (!el) return;
  const h = bellHTML(); if (h !== BELL.html || !el.firstChild) { BELL.html = h; el.innerHTML = h; }
}
function bellTo(open, focus) { if (BELL.open === open) return; BELL.open = open; drawBell(); if (open) document.getElementById('nb-pop')?.classList.add('in'); if (focus) document.getElementById('nb-btn')?.focus(); }
document.addEventListener('click', e => {
  const x = e.target.closest?.('[data-nbx]');
  if (x) { clearIt(x.dataset.nbx); drawBell(); A.renderNav?.('overview'); document.querySelector('.nb-pop button, #nb-btn')?.focus(); return; }
  if (e.target.closest?.('#nb-btn')) return bellTo(!BELL.open, true);
  if (BELL.open && (!e.target.closest?.('.nb-pop') || e.target.closest('a'))) bellTo(false);
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && BELL.open) bellTo(false, true); });
function campaignsCard(s) {
  const rows = !s.campaigns ? '<div class="ov-empty">Loading campaigns…</div>'
    : !s.campaigns.length ? '<div class="ov-empty">No campaigns yet. <a class="linkbtn" href="#campaigns">Create one</a></div>'
      : s.campaigns.slice(0, 5).map(c => {
        const [st, lbl] = c.status === 'active' ? (c.sending ? ['live', 'Sending'] : ['ok', 'Active']) : c.status === 'paused' ? ['warn', 'Paused'] : ['idle', 'Draft'];
        const w = v => (c.total ? v / c.total * 100 : 0).toFixed(2), pct = c.total ? Math.round(c.sent / c.total * 100) : 0;
        return `<a class="ov-camp" href="#campaign/${c.id}">
          <div class="ov-cn"><b>${A.esc(c.name)}</b><span class="ov-st ${st}"><i></i>${lbl}</span></div>
          <div class="ov-prog" data-tip="${A.esc(`${A.fmt(c.sent)} contacted, ${A.fmt(c.queued)} waiting, ${A.fmt(c.manual)} need you, of ${A.fmt(c.total)} leads`)}">
            <div class="ov-stack"><i class="d" style="width:${w(c.sent)}%"></i><i class="m" style="width:${w(c.manual)}%"></i></div>
            <small>${c.total ? `<b class="num">${pct}%</b> contacted, ${A.fmt(c.sent)} of ${A.fmt(c.total)}` : 'No leads added yet'}</small></div>
          <div class="ov-ct"><b class="num">${A.fmt(c.today)}</b><small>today</small></div></a>`;
      }).join('');
  return `<section class="card ov-card"><div class="ov-h"><h3>Campaigns</h3><a href="#campaigns">${s.campaigns && s.campaigns.length > 5 ? `All ${A.fmt(s.campaigns.length)}` : 'View all'}</a></div><div class="ov-camps">${rows}</div></section>`;
}
function funnel(s) {
  const rows = [['Found', s.total, 'Leads in your list'], ['With a contact form', s.withForm, 'A contact form was found on their website'], ['Contacted', s.reached, 'Leads you have written to']];
  const max = Math.max(1, s.total);
  return rows.map(([l, v, t], i) => `<div class="ov-frow" data-tip="${A.esc(`${t}: ${A.fmt(v)}${i ? ` (${fmtPct(v / max)} of all leads)` : ''}`)}">
      <div><span>${l}</span><span class="num"><b>${A.fmt(v)}</b>${i ? ` ${fmtPct(v / max)}` : ''}</span></div>
      <div class="ov-fbar"><i style="width:${Math.max(v ? 0.8 : 0, v / max * 100).toFixed(2)}%"></i></div></div>`).join('');
}
/** Searches running now, under the lead numbers they add to. */
function searching(s) {
  const rows = s.searches.slice(0, 3).map(j => `<a class="ov-search" href="#find"><div class="ov-cn"><b>${A.esc(j.name)}</b><span class="num">${Math.round(j.pct * 100)}%</span></div>
    <div class="ov-fbar info"><i style="width:${(Math.min(1, j.pct) * 100).toFixed(1)}%"></i></div><small>${j.status === 'queued' ? 'Starting' : `${A.fmt(j.found || 0)} ${j.form ? 'with a form' : 'new leads'} so far`}</small></a>`).join('');
  return `<div class="ov-h ov-sub"><h3>${rows ? 'Searching now' : 'No search running'}</h3><a href="#find">New search</a></div>${rows ? `<div class="ov-pad">${rows}</div>` : ''}`;
}

function body() {
  const s = stats();
  return `${todayStrip(s)}
  <div class="ov-cols">${campaignsCard(s)}
    <section class="card ov-card"><div class="ov-h"><h3>Your leads</h3></div><div class="ov-pad ov-funnel">${funnel(s)}</div>${searching(s)}</section></div>`;
}

function view() {
  BELL.open = false;
  return `<div class="head"><div><h1>${greet()}</h1></div>
    <div class="ov-top"><span class="ov-live" id="ov-live"><i aria-hidden="true"></i>Live · ${timeFmt.format(new Date())} PT</span><div class="nb" id="nb">${BELL.html = bellHTML()}</div></div></div>
  <div id="sn-wrap">${sprintCard()}</div>
  <div id="ov" class="ov">${body()}</div><div class="ov-tip" id="ov-tip" role="tooltip" hidden></div>`;
}
/** Redraw the numbers in place (no page jump) while the Overview is open. */
export function refreshOverview() {
  const el = A && A.currentView() === 'overview' && document.getElementById('ov'); if (!el) return;
  el.innerHTML = body(); drawSprint(); drawBell();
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
