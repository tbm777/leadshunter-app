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
const wdFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short' });
const timeFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' });

function stats() {
  const o = OS();
  return overviewStats({ leads: A.ST.leads, searches: A.ST.searches, campaigns: o.loaded ? o.campaigns : null, limits: o.loaded ? o.limits : null, manual: o.manual });
}
const greet = () => { const h = ptClock().hour; return h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const n = v => (v === null || v === undefined ? '<span class="ov-wait">—</span>' : compact(v));

/** Today, in one strip: what went out, what goes next, what came in, and what needs a person. */
function todayStrip(s) {
  const have = s.sentToday !== null, p = have && s.cap ? Math.min(1, s.sentToday / s.cap) : 0;
  const sending = (s.campaigns || []).some(c => c.sending);
  const cell = (href, label, v, note, cls = '') => `<a class="ov-cell ${cls}" href="${href}"><span>${label}</span><b class="num">${v}</b><small>${note}</small></a>`;
  return `<section class="ov-strip" aria-label="Today">
    <a class="ov-cell main" href="#campaigns"><span>Sent today${sending ? '<em class="ov-now"><i></i>Sending now</em>' : ''}</span>
      <b class="num">${have ? A.fmt(s.sentToday) : n(null)}</b>
      <div class="ov-tb" role="img" aria-label="${have ? `${Math.round(p * 100)}% of today's limit used` : 'Loading'}"><i style="width:${(p * 100).toFixed(1)}%"></i></div>
      <small>${have ? `${A.fmt(Math.max(0, s.cap - s.sentToday))} left of today's ${A.fmt(s.cap)}` : 'Loading'}</small></a>
    ${cell('#campaigns', 'Waiting to send', n(s.waiting), s.activeCampaigns === null ? '' : s.activeCampaigns ? `in ${A.fmt(s.activeCampaigns)} active campaign${s.activeCampaigns === 1 ? '' : 's'}` : 'no active campaign')}
    ${cell('#leads', 'New leads today', compact(s.addedToday), `${compact(s.addedWeek)} in the last 7 days`)}
    ${cell('#manual', 'Need you', s.campaigns ? n(s.manual) : n(null), s.manual ? '<u>Open queue</u>' : 'queue is clear', s.manual ? 'hot' : '')}
  </section>`;
}
/** What to do next, most urgent first, as tiles (the Manual queue is in the strip above). Nothing to do: one quiet line. */
function nextUp(s, o) {
  if (!o.loaded) return '';
  const items = [];   // [kind, icon, title, detail, link, action]
  for (const a of (o.alerts || [])) if (a.href !== '#manual') items.push([a.level === 'bad' ? 'bad' : 'warn', 'alert', a.text, '', a.href || '#campaigns', 'Take a look']);
  const recent = Date.now() - 3 * 86400e3;
  for (const j of (A.ST.searches || []).filter(j => j.kind !== 'outreach' && j.status === 'failed' && (j.finished_at || j.created_at) > recent).slice(0, 2)) items.push(['bad', 'alert', `Search “${j.name}” stopped early`, 'The leads found so far are saved', '#find', 'Resume search']);
  if (!o.senders?.length) items.push(['warn', 'senders', 'No sender profile yet', 'Campaigns need one to send', '#senders', 'Add a profile']);
  if (s.ready) items.push(['go', 'campaigns', `${A.fmt(s.ready)} leads ready for a campaign`, 'They have a contact form and are still new', '#leads', 'See leads']);
  if (s.campaigns?.length && !s.activeCampaigns) items.push(['warn', 'campaigns', 'No campaign is running', 'Start or resume one to send today', '#campaigns', 'Open campaigns']);
  if (!items.length) return s.manual ? '' : `<p class="ov-clear">${A.ic('check', 15)}Nothing needs you right now.</p>`;
  return `<section class="ov-next" aria-label="Next up">${items.slice(0, 4).map(([k, ic, t, d, href, act]) => `<a class="ov-tile ${k}" href="${href}">
    <i aria-hidden="true">${A.ic(ic, 17)}</i><div><b>${A.esc(t)}</b>${d ? `<small>${d}</small>` : ''}</div><em>${act}</em></a>`).join('')}</section>`;
}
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
function addedChart(s) {
  // The last 14 days, or from the first day with leads when the list is younger than that (a week at least): no empty half.
  const from = Math.min(s.added.length - 7, Math.max(0, s.added.findIndex(v => v > 0))), vals = s.added.slice(from), days = s.addedDays.slice(from), max = Math.max(1, ...vals);
  return `<div class="ov-bars" role="img" aria-label="Leads added per day, last ${vals.length} days">${vals.map((v, i) => {
    const at = new Date(days[i] + 12 * 3600e3), today = i === vals.length - 1;
    return `<div class="ov-bar${today ? ' today' : ''}" data-tip="${A.esc(`${dayFmt.format(at)}: ${A.fmt(v)} lead${v === 1 ? '' : 's'} added`)}"><div><small class="num">${v ? compact(v) : ''}</small><i style="height:${v ? Math.max(3, v / max * 100).toFixed(1) : 0}%"></i></div><span>${today ? 'Today' : wdFmt.format(at)}</span></div>`;
  }).join('')}</div>`;
}
/** Searches running now, under the lead numbers they add to. */
function searching(s) {
  const rows = s.searches.slice(0, 3).map(j => `<a class="ov-search" href="#find"><div class="ov-cn"><b>${A.esc(j.name)}</b><span class="num">${Math.round(j.pct * 100)}%</span></div>
    <div class="ov-fbar info"><i style="width:${(Math.min(1, j.pct) * 100).toFixed(1)}%"></i></div><small>${j.status === 'queued' ? 'Starting' : `${A.fmt(j.found || 0)} ${j.form ? 'with a form' : 'new leads'} so far`}</small></a>`).join('');
  return `<div class="ov-h ov-sub"><h3>${rows ? 'Searching now' : 'No search running'}</h3><a href="#find">New search</a></div>${rows ? `<div class="ov-pad">${rows}</div>` : ''}`;
}

function body() {
  const s = stats(), o = OS();
  return `${todayStrip(s)}${nextUp(s, o)}
  <div class="ov-cols">${campaignsCard(s)}
    <section class="card ov-card"><div class="ov-h"><h3>Your leads</h3></div><div class="ov-pad ov-funnel">${funnel(s)}</div>${searching(s)}</section></div>
  <section class="card ov-card"><div class="ov-h"><h3>Leads added</h3><a href="#leads">View leads</a></div><div class="ov-pad">${addedChart(s)}</div></section>`;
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
