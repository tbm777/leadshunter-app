// LeadsHunter outreach pages: campaigns, manual queue, messages, sender profiles. Plugs into app.js through install().
import { personalize, TAG_RE, tagParts, isMergeTag, cleanCompanyName, VARIABLES, tagHint, signalTags, hasTag, unknownTags, usesSender } from './shared/personalize.js';
import './shared/taghl.js';
import { checkMessage } from './shared/msgcheck.js';
import { installVarPicker } from './varpick.js';
// Variables: what a message fills in for each business. A chip inserts one at the cursor; typing / in a message box offers the same list.
const varchip = ([label, ins, hint], attr) => `<button type="button" class="vchip" data-${attr}="${ins}" title="${A.esc(hint)}. Inserts ${ins}"><span class="vchip-plus">+</span>${label}</button>`;
const varbar = attr => `<div class="tagbar varbar"><span class="tagbar-l" title="Filled in for each business. The word after | is used when a business doesn't have it, for example [Reviews|many].">Variables</span>${VARIABLES.map(v => varchip(v, attr)).join('')}<span class="tagbar-k">or type <kbd>/</kbd> in the message</span></div>`;
import { render as renderPlain } from './shared/templates/plain.js';
import { dropZone, folderName, MERGE_MS } from './shared/playbook.js';
import { SENDER_FALLBACKS, OTHER_FIELDS, engineProfile, localizeProfile } from './shared/fallbacks.js';
import { normPhone, normEmail, splitName, senderErrors, parseEmailList } from './shared/senders.js';
import { ringSegs, arcPath, ptClock, addSample, evenPace } from './shared/deck.js';

let A;                       // helpers from app.js
const OS = { loaded: false, senders: [], avatars: [], campaigns: [], manual: 0 };
/** The Campaigns data as loaded (read-only use: the Overview page). */
export const outreachState = () => OS;
const CP = {};               // campaign page state, per open campaign
const MQ = { items: [], sel: 0, loading: false };
let pollT = 0;
const stopPoll = () => { clearInterval(pollT); pollT = 0; };

/* ------------------------------------------------------------------ vocabulary */
const ST_LABEL = { queued: 'Queued', sending: 'Sending', sent: 'Sent', submitted: 'Sent', sent_manual: 'Sent by you', manual: 'Needs you', failed: 'Failed', skipped: 'Skipped' };
const ST_COLOR = { queued: 'var(--idle)', sending: 'var(--warn)', sent: 'var(--ok)', submitted: 'var(--ok)', sent_manual: 'var(--ok)', manual: 'var(--manual)', failed: 'var(--bad)', skipped: 'var(--idle)' };
const REASON = {
  captcha: 'The form has a CAPTCHA', 'login-required': 'The form needs a login', 'no-solicitation': 'The business asks not to be pitched through its form', interrupted: 'The run stopped mid-send. Check whether it went through.',
  'no-form': 'No contact form found on the site', 'site-too-slow': 'The site was too slow to load', 'site-unreachable': 'The site could not be reached',
  'page-error': 'The page broke while filling the form', 'no-submit-button': 'The form has no send button', 'fields-still-invalid': 'The form kept rejecting a field',
  'gave-up-after-retries': 'The site kept rejecting the form', 'sent-no-confirmation': 'Sent, but the site showed no confirmation', 'no-response': 'The site did not respond to the send',
  'no-confirmation': 'The site showed no confirmation', 'validation-error': 'The form kept rejecting a field', 'file-type': 'The form only accepts Word files', 'file-required': 'The form requires a file, and this campaign’s attachment is off',
  'blocked-by-spam-check': 'The site’s spam filter turned the robot away', 'site-error': 'The site’s own form is broken (it showed an error when sending)', 'email-only-form': 'The form only opens an email app',
  'unsure-if-sent': 'The robot pressed send but the site never answered. Check whether it went through.', 'submit-not-clickable': 'The send button could not be pressed', 'browser-crashed': 'The robot’s browser stopped working',
  'skipped by you': 'Skipped by you', 'do not contact': 'Marked do not contact', 'already contacted': 'You marked this lead as contacted', 'directory-page': 'The website is a directory or social profile, not their own site', manual: 'Manual campaign: you send this one yourself', 'no-contact-form': 'No contact form found',
};
const SENT = ['sent', 'submitted', 'sent_manual'];
const reasonText = r => REASON[r] || (r ? String(r).replace(/-/g, ' ') : '');
const pill = (st) => `<span class="pill" style="--c:${ST_COLOR[st] || 'var(--idle)'}">${ST_LABEL[st] || st}</span>`;
const CSTATUS = { draft: ['Draft', 'var(--idle)'], active: ['Active', 'var(--ok)'], paused: ['Paused', 'var(--warn)'], archived: ['Archived', 'var(--idle)'] };
const scheduled = c => c.status === 'active' && c.mode !== 'manual' && c.start_at && c.start_at > Date.now();
const modePill = c => c.mode === 'manual' ? '<span class="pill plain modepill">Manual</span>' : '';
// Launched, and nothing left to do: no leads waiting, none being sent, no follow-ups scheduled (manual campaigns: none in the queue).
const finished = c => c.status !== 'draft' && c.status !== 'archived' && c.counts.total > 0 && !c.counts.queued && !c.counts.sending && !(c.counts.scheduled || 0) && !jobActive(c.job) && (c.mode !== 'manual' || !c.counts.manual);
const cpill = c => finished(c) ? '<span class="pill" style="--c:var(--ok)">Finished</span>' : scheduled(c) ? '<span class="pill" style="--c:var(--info)">Scheduled</span>' : `<span class="pill" style="--c:${CSTATUS[c.status][1]}">${CSTATUS[c.status][0]}</span>`;
const startLbl = c => scheduled(c) ? `Starts ${new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(c.start_at))} PT` : '';
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const hourLbl = h => h === 0 || h === 24 ? '12am' : h === 12 ? '12pm' : h < 12 ? `${h}am` : `${h - 12}pm`;
function daysLbl(w) {
  if (w === '0123456') return 'Every day'; if (w === '12345') return 'Mon–Fri';
  return [...w].map(d => DAYS[+d]).join(', ');
}
const schedLbl = c => `${daysLbl(c.weekdays)}, ${hourLbl(c.window_start)}–${hourLbl(c.window_end)} PT`;
const contacted = c => c.counts.sent + c.counts.submitted + c.counts.sent_manual;
const jobActive = j => j && ['queued', 'running'].includes(j.status);
const senderOf = c => OS.senders.find(s => s.id === c.sender_id);
/** Every sender profile the campaign sends as (first one first). Leads are shared evenly between them. */
const campSenderIds = c => (c.senders && c.senders.length ? c.senders : c.sender_id ? [c.sender_id] : []);
const sendersOf = c => campSenderIds(c).map(id => OS.senders.find(s => s.id === id)).filter(Boolean);
/* Message variants: A is the campaign's own message; B–D are extra versions of the first message, each with a sender. */
const MAX_VARIANTS = 26;   // A to Z
const variantsOfC = c => [{ variant: 'A', subject: c.subject, message: c.message, sender_id: c.sender_id }, ...(c.variants || [])];
const vSender = (c, v) => OS.senders.find(s => s.id === ((v && v.sender_id) || c.sender_id));
const itemSender = (it, c) => OS.senders.find(s => s.id === it.sender_id) || it.sender || (c && senderOf(c));   // the lead's own profile, even a removed one
function curVar(c) { const P = cp(c.id), vs = variantsOfC(c); if (!vs.some(v => v.variant === P.variant)) P.variant = 'A'; return vs.find(v => v.variant === P.variant); }
/** The business a campaign sends for (its main profile's), and whether that profile was removed. */
const campBiz = c => { const s = senderOf(c); return s && s.business_id && bizName(s.business_id) ? s.business_id : null; };
const senderGone = c => !!c.sender_id && !senderOf(c);
/* Daily limits: each profile has its own (40 by default); a campaign's is the total of its profiles unless you set one. */
const PROFILE_LIMIT = 40;
const profCap = s => (s && +s.daily_max > 0 ? +s.daily_max : PROFILE_LIMIT);
const autoCap = ids => ids.map(id => OS.senders.find(s => s.id === id)).filter(Boolean).reduce((n, s) => n + profCap(s), 0) || PROFILE_LIMIT;
const campCap = c => (+c.daily_limit > 0 ? +c.daily_limit : autoCap(campSenderIds(c)));
const capLbl = ids => { const ss = ids.map(id => OS.senders.find(s => s.id === id)).filter(Boolean); const same = ss.length && ss.every(s => profCap(s) === profCap(ss[0]));
  return ss.length > 1 ? (same ? `${ss.length} profiles × ${A.fmt(profCap(ss[0]))}` : `total of ${ss.length} profiles`) : ss.length ? `1 profile × ${A.fmt(profCap(ss[0]))}` : 'no profile yet'; };
/** Automatic (its profiles' total) or your own number: one small control, used in the new campaign form and Settings. */
function limitPick(key, ids, val) {
  const auto = !(+val > 0), a = autoCap(ids);
  return `<div class="dlbox" data-dl="${key}"><div class="dlrow">
    <div class="acseg" role="radiogroup" aria-label="Daily limit"><label class="${auto ? 'on' : ''}"><input type="radio" name="dl-${key}" value="auto" ${auto ? 'checked' : ''}>Automatic</label><label class="${auto ? '' : 'on'}"><input type="radio" name="dl-${key}" value="custom" ${auto ? '' : 'checked'}>Custom</label></div>
    <span class="dlin" ${auto ? 'hidden' : ''}><input class="input num" type="number" min="1" max="10000" id="dl-${key}-n" value="${auto ? a : +val}" ${auto ? 'disabled' : ''} aria-label="Forms a day"><small>forms a day</small></span></div>
    <span class="help dlwhy">Automatic is <b class="num" data-dlauto="${key}">${A.fmt(a)}</b> a day: <span data-dlwhy="${key}">${A.esc(capLbl(ids))}</span>. Change a profile’s limit on Sender profiles.</span></div>`;
}
const limitVal = key => (A.$(`[name="dl-${key}"][value="custom"]`)?.checked ? Math.max(1, +A.$(`#dl-${key}-n`).value || 1) : 0);
function limitRefresh(key, ids) { const a = A.$(`[data-dlauto="${key}"]`), w = A.$(`[data-dlwhy="${key}"]`); if (a) a.textContent = A.fmt(autoCap(ids)); if (w) w.textContent = capLbl(ids);
  const n = A.$(`#dl-${key}-n`); if (n && n.disabled) n.value = autoCap(ids); }   // while Automatic is picked, Custom starts from the same number
const senderNames = c => [...new Set([...sendersOf(c), ...(c.variants || []).map(v => v.sender_id && OS.senders.find(s => s.id === v.sender_id))].map(s => s?.label).filter(Boolean))];
/** Who a variant goes out as, short: a first name, or “2 profiles” when it shares the campaign's profiles. */
const vWho = (c, v) => (v.sender_id || sendersOf(c).length < 2 ? firstName(vSender(c, v)) : `${sendersOf(c).length} profiles`);
/** “ · variant B · as Maria Lopez” for a manual-queue task (who it goes out as). */
const asWho = (it, c) => { const snd = itemSender(it, c); return `${c && (c.variants || []).length ? ` · variant ${it.variant || 'A'}` : ''}${snd ? ` · as ${snd.first_name} ${snd.last_name}` : ''}`; };
const firstName = snd => snd ? (snd.first_name || snd.label) : 'No sender';
const domain = u => String(u || '').replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, '');
const initials = s => ((s.first_name || '?')[0] + ((s.last_name || '')[0] || '')).toUpperCase();
/* Avatars: a person a business sends as, with several emails (each email is its own profile, with the avatar's name). */
const avatarsOf = bid => (OS.avatars || []).filter(a => a.business_id === bid);
const avName = a => [a.first_name, a.last_name].filter(Boolean).join(' ');
const avById = id => (OS.avatars || []).find(a => a.id === id) || null;

function leadFor(it) {
  const L = A.ST.byId.get(it.lead_id);
  const ind = A.ST.industries.find(d => d.id === (L?.industry_id ?? it.industry_id));
  return { name: it.name || L?.name, short_name: (L ? L.short_name : it.short_name) || null, city: it.city || L?.city, state: it.region || L?.region, industry: ind?.name || '', website: it.website || L?.website,
    category: L?.category ?? it.category, platform: L?.platform ?? it.platform, site_ms: L?.site_ms ?? it.site_ms, site_status: L?.site_status ?? it.site_status,
    rating: L?.rating ?? it.rating, reviews: L?.reviews ?? it.reviews, founded: L?.founded ?? it.founded, hours: L?.hours ?? it.hours, chat: L?.chat ?? it.chat, ads: L?.ads ?? it.ads };
}
const SAMPLE = { name: 'Summit Roofing Co. - #1 Roofer in Austin', city: 'Austin', state: 'TX', industry: 'Roofing', category: 'Roofing contractor', website: 'https://www.summitroofingatx.com/', platform: 'Wix', site_ms: 4200, site_status: 1, rating: 4.8, reviews: 212, founded: 2009, hours: 'Mon–Fri 7 AM–6 PM, Sat 8 AM–2 PM, Sun closed', chat: '', ads: 'Google Ads' };

/* ------------------------------------------------------------------ data */
export async function loadOutreach() {
  try {
    const r = await A.api('GET', '/api/outreach');
    // Results per variant come only with a campaign's own page: keep the ones already loaded.
    for (const c of r.campaigns) { const was = OS.campaigns.find(x => x.id === c.id); if (was?.vstats && !Object.keys(c.vstats || {}).length) c.vstats = was.vstats; }
    OS.businesses = r.businesses || []; OS.senders = r.senders; OS.avatars = r.avatars || []; OS.campaigns = r.campaigns; OS.manual = r.manual; OS.limits = r.limits || null; OS.alerts = r.alerts || []; OS.loaded = true; OS.loadedAt = Date.now();
    A.renderNav(A.currentView());
    A.onOutreach?.();
  } catch (e) { if (e.status !== 401) console.warn('Outreach unavailable', e); }
}
function upsertCampaign(c) { const i = OS.campaigns.findIndex(x => x.id === c.id); if (i >= 0 && !Object.keys(c.vstats || {}).length) c.vstats = OS.campaigns[i].vstats; if (i >= 0) OS.campaigns[i] = c; else OS.campaigns.unshift(c); }

/* ------------------------------------------------------------------ campaigns list */
/** Tool-wide sending limit: the daily cap across all campaigns. */
function alertsHTML() {
  const al = (OS.alerts || []).filter(a => !dismissedAlert(a.key));
  if (!al.length) return '';
  return `<div class="alerts">${al.map(a => `<div class="alert ${a.level}">${A.ic('alert', 15)}<span>${A.esc(a.text)}</span>${a.href && a.href !== '#campaigns' ? `<a class="linkbtn" href="${a.href}">Open</a>` : ''}<button class="iconbtn sm" data-alertx="${A.esc(a.key)}" aria-label="Dismiss">${A.ic('x', 13)}</button></div>`).join('')}</div>`;
}
const dismissedAlert = (k) => { try { return (JSON.parse(sessionStorage.getItem('lh-alerts-x') || '[]')).includes(k); } catch { return false; } };
document.addEventListener('click', (e) => {
  const x = e.target.closest('[data-alertx]'); if (!x) return;
  try { const l = JSON.parse(sessionStorage.getItem('lh-alerts-x') || '[]'); l.push(x.dataset.alertx); sessionStorage.setItem('lh-alerts-x', JSON.stringify(l)); } catch { /* ignore */ }
  x.closest('.alert')?.remove();
  if (A && A.renderNav) { const v = A.currentView(); A.renderNav(A.NAV_ACTIVE[v] || v); }
});
function limitsBar() {
  const L = OS.limits; if (!L) return '';
  const pct = Math.min(100, Math.round(L.tool.today / Math.max(1, L.tool.cap) * 100));
  const busy = L.senders.filter(x => x.today).map(x => { const sd = OS.senders.find(y => y.id === x.id); return sd ? `<span class="lim-chip"><b>${A.esc(sd.label)}</b><span>${A.fmt(x.today)} of ${A.fmt(x.cap)} today</span></span>` : ''; }).filter(Boolean);
  return `<div class="limbar">
    <div class="lim-main"><span class="lim-ic">${A.ic('shield', 15)}</span><div><b>All campaigns today</b><span><span class="num">${A.fmt(L.tool.today)}</span> of <span class="num">${A.fmt(L.tool.cap)}</span> forms</span></div><div class="lim-meter"><i style="width:${pct}%"></i></div></div>
    <div class="lim-side">${busy.slice(0, 4).join('')}<button class="btn sm ghost" data-o="limitsedit">Change</button></div>
  </div>`;
}
function limitsModal() {
  const L = OS.limits;
  A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal" data-stop role="dialog" aria-label="Daily limit for all campaigns" style="max-width:480px">
    <div class="card-h"><div><h2>Daily limit for all campaigns</h2><p>A safety net on top of each campaign’s and each profile’s own limit.</p></div><button class="btn ghost sm" data-act="close" aria-label="Close">${A.ic('x')}</button></div>
    <div class="card-b" style="display:flex;flex-direction:column;gap:14px">
      <div class="field"><label for="lim-cap">Most forms a day, all campaigns together</label><div class="sset-suffix"><input class="input big" id="lim-cap" type="number" min="1" max="10000" value="${L.tool.cap}"><span>a day</span></div><span class="help">Resets at midnight Pacific. ${A.fmt(L.tool.today)} sent so far today.</span></div>
      <div class="help" id="lim-err" style="color:var(--bad)"></div></div>
    <div class="card-h" style="border-top:1px solid var(--line);border-bottom:0;justify-content:flex-end"><button class="btn" data-act="close">Cancel</button><button class="btn primary" data-o="limitssave">Save</button></div></div></div>`;
}
function campaignsView() {
  if (!OS.loaded) { loadOutreach().then(() => A.currentView() === 'campaigns' && A.render()); return loading(); }
  const cs = OS.campaigns;
  const today = cs.reduce((a, c) => a + c.today, 0), all = cs.reduce((a, c) => a + contacted(c), 0), queued = cs.reduce((a, c) => a + c.counts.queued, 0);
  return `<div class="head"><div><h1>Campaigns</h1></div>
    <div class="row"><button class="btn primary" data-o="newcamp">${A.ic('plus')}New campaign</button></div></div>
  ${!OS.senders.length ? `<div class="note">${A.ic('alert')}<div><b>Start with a sender profile.</b> Forms ask for your name, email and phone, so the campaign needs them before it can send. <button class="linkbtn" data-o="newsender">Create sender profile</button></div></div>` : ''}
  ${cs.length ? `<div class="card ministats ostats">
    <div><span>Sent today</span><b class="num">${A.fmt(today)}${OS.limits ? ` <small>/ ${A.fmt(OS.limits.tool.cap)}</small>` : ''}</b></div><div><span>Sent all time</span><b class="num">${A.fmt(all)}</b></div>
    <div><span>Queued</span><b class="num">${A.fmt(queued)}</b></div><a href="#manual" class="${OS.manual ? 'hot' : ''}"><span>Needs you</span><b class="num">${A.fmt(OS.manual)}</b></a></div>
  ${alertsHTML()}
  ${limitsBar()}
  <div class="card camps">${cs.map(campRow).join('')}</div>` : emptyCampaigns()}`;
}
function campRow(c) {
  const n = c.counts, done = contacted(c), tot = n.total || 0, s = senderOf(c);
  const seg = (v, col) => v ? `<i style="width:${(v / Math.max(1, tot) * 100).toFixed(2)}%;background:${col}"></i>` : '';
  const live = jobActive(c.job);
  return `<a class="camp" href="#campaign/${c.id}">
    <div><h4>${A.esc(c.name)}</h4><div class="meta">${cpill(c)}${modePill(c)}${scheduled(c) ? `<span style="color:var(--info)">${startLbl(c)}</span>` : ''}${campBiz(c) ? `<span class="cbiz sm"><i class="bizav">${A.esc(bizInitials(bizName(campBiz(c))))}</i>${A.esc(bizName(campBiz(c)))}</span>` : ''}<span>${s ? A.esc(s.label) : '<span style="color:var(--warn)">No sender</span>'}</span>${c.mode === 'manual' ? '<span>You send from the Manual queue</span>' : `<span>${A.fmt(campCap(c))}/day</span><span>${schedLbl(c)}</span>`}</div></div>
    <div class="prog"><div class="t"><span><b class="num" style="color:var(--ink)">${A.fmt(done)}</b> of ${A.fmt(tot)} contacted</span>${n.manual ? `<span style="color:var(--manual)">${A.fmt(n.manual)} need you</span>` : ''}</div>
      <div class="seg">${seg(done, 'var(--ok)')}${seg(n.manual, 'var(--manual)')}${seg(n.failed + n.skipped, 'var(--bad)')}${seg(n.sending, 'var(--warn)')}</div></div>
    <div class="ctoday">${live ? `<span class="okline" style="color:var(--warn)"><span class="spin"></span>${c.job.mode === 'test' ? 'Testing' : 'Sending'} ${c.job.done}/${c.job.total}</span>` : `<b class="num">${A.fmt(c.today)}</b><span> / ${A.fmt(campCap(c))} today</span>`}</div></a>`;
}
function emptyCampaigns() {
  const step = (n, t, d, on) => `<div class="ostep ${on ? 'on' : ''}"><i>${n}</i><div><b>${t}</b><span>${d}</span></div></div>`;
  return `<div class="card"><div class="empty" style="padding:36px 20px 28px"><b>No campaigns yet</b>Three steps and you're sending.</div>
    <div class="osteps">${step(1, 'Sender profile', 'Your name, email and phone for the forms.', !OS.senders.length)}${step(2, 'Write the message', 'Subject and message, with the company name filled in.', OS.senders.length)}${step(3, 'Add leads and start', 'Pick leads on the Leads page, test, then start.', false)}</div>
    <div class="row" style="justify-content:center;padding:0 0 28px">${OS.senders.length ? `<button class="btn primary" data-o="newcamp">${A.ic('plus')}New campaign</button>` : `<button class="btn primary" data-o="newsender">${A.ic('plus')}Create sender profile</button>`}</div></div>`;
}
/** Spread (the default): small runs at irregular times through the sending hours. Fast: everything at once. */
const PACE_HELP = { spread: 'Recommended. Forms go out in small runs at irregular times, every 20 to 60 minutes, businesses that are open right now first (East before West), and the sender profiles take turns. A lead that another campaign of the same business reached in the last 7 days waits; your businesses don’t hold each other up. What’s ready today finishes before the window closes, so the traffic looks like people filling forms.', fast: 'The day’s forms go out right away, many robots at once. Bursts like this are more likely to be blocked by spam filters.' };
/** Plain-English plan for "Spread through the day", from the same rules as src/pacing.js (planRun). */
function spreadPlan(limit, startH, endH) {
  const span = endH - startH;
  const head = 'Spread: the app sends a small run every 20 to 60 minutes, at random times, each run’s forms one by one at uneven gaps. Before every run it works out what’s left for today (the leads that are ready and every daily limit) and sends a share of it, more from 9 to 11 AM and 1 to 4 PM in the leads’ time zone, less at lunch and in the evening. Adding leads, a pause or a late start never causes a burst: the rest of the day is simply planned again. ';
  if (!(span > 0) || !(limit > 0)) return head;
  const runs = Math.max(1, Math.round(span * 60 / 40)), per = Math.ceil(limit / runs);
  return `${head}With ${A.fmt(limit)} ready from ${hourLbl(startH)} to ${hourLbl(endH)}: about ${A.fmt(runs)} runs of ~${A.fmt(per)} forms${per > 15 ? ' (runs come every 20 minutes or so to keep them small)' : ''}. Fewer leads than the limit: the leads are spread instead. Fast: all of them go out at once.`;
}
const paceTip = c => { const t = spreadPlan(+c.daily_limit > 0 ? +c.daily_limit : autoCap(campSenderIds(c)), c.window_start, c.window_end); return `<span class="finfo" id="pace-tip" tabindex="0" role="img" aria-label="${A.esc(t)}" title="${A.esc(t)}">?</span>`; };
function paceOpts(cur) {
  cur = cur === 'fast' ? 'fast' : 'spread';
  return `<div class="acseg" role="radiogroup" aria-label="Pace">${[['spread', 'Spread through the day'], ['fast', 'As fast as possible']].map(([v, l]) => `<label class="${cur === v ? 'on' : ''}"><input type="radio" name="pace" value="${v}" ${cur === v ? 'checked' : ''}>${l}</label>`).join('')}</div><span class="help" id="pace-help">${PACE_HELP[cur]}</span>`;
}
function modeOpts(cur, name) {
  return `<div class="modeopts">${[['auto', 'Automatic', 'The robot sends each form. CAPTCHAs come to you.'], ['manual', 'Manual', 'You send each one from the Manual queue.']].map(([v, t, d]) => `<label class="opt sm ${cur === v ? 'on' : ''}"><input type="radio" name="${name}" value="${v}" ${cur === v ? 'checked' : ''}><div><b>${t}</b><span>${d}</span></div></label>`).join('')}</div>`;
}
/** The business a picker shows: the one chosen, else the business of the first ticked profile, else the first business. */
function pickerBiz(sel, chosen) {
  const opts = byBusiness(OS.senders).filter(g => g.items.length || g.id != null);
  const has = v => opts.some(g => String(g.id) === String(v));
  if (chosen !== undefined && has(chosen)) return chosen;
  const first = OS.senders.find(s => s.id === sel[0]);
  if (first) return first.business_id && bizName(first.business_id) ? first.business_id : null;
  return opts.find(g => g.items.length)?.id ?? opts[0]?.id ?? null;
}
/** Pick a business, then one or more of its sender profiles. key says where it lives ('nc' or 'settings'). */
function senderPicker(sel, key, chosenBiz) {
  const groups = byBusiness(OS.senders).filter(g => g.items.length || g.id != null);
  const biz = pickerBiz(sel, chosenBiz), g = groups.find(x => String(x.id) === String(biz)) || { id: null, items: [] };
  const bizRow = groups.length > 1 || !groups.length ? `<div class="bizpick" role="radiogroup" aria-label="Business">${groups.map(x => { const on = String(x.id) === String(biz); return `<button type="button" role="radio" aria-checked="${on}" class="bizopt ${on ? 'on' : ''}" data-pickbiz="${key}:${x.id ?? ''}"><i class="bizav">${A.esc(x.id == null ? '–' : bizInitials(x.name))}</i><span><b>${A.esc(x.name)}</b><small>${x.items.length ? `${x.items.length} profile${x.items.length === 1 ? '' : 's'}` : 'No profiles yet'}</small></span></button>`; }).join('')}<button type="button" class="bizopt add" data-o="newbiz">${A.ic('plus', 14)}<span><b>Add business</b></span></button></div>` : '';
  const many = g.items.length > 6, nOn = sel.filter(id => g.items.some(s => s.id === id)).length;
  // With many profiles, each avatar's emails come together under its name, with Pick all for that avatar.
  const avs = many && g.id != null ? avatarsOf(g.id).filter(a => g.items.some(s => s.avatar_id === a.id)) : [];
  const avKey = s => (avs.some(a => a.id === s.avatar_id) ? s.avatar_id : 0);
  const chip = s => { const on = sel.includes(s.id); return `<label class="spchip ${on ? 'on' : ''}" data-av="${avKey(s)}" title="${A.esc(`${s.label} · ${s.email}`)}"><input type="checkbox" value="${s.id}" ${on ? 'checked' : ''}>${many ? '<i class="spbox-ck" aria-hidden="true"></i>' : ''}<span class="spav">${A.esc(initials(s))}</span><span class="sptx"><b>${A.esc(s.label)}</b><small>${A.esc(s.email)}</small></span>${many ? '' : `<i class="spck">${A.ic('check', 11)}</i>`}</label>`; };
  const grp = (aid, name, list) => `<div class="spgrp" data-spgrp="${aid}"><b>${A.esc(name)}</b><small>${list.length} email${list.length === 1 ? '' : 's'}</small><button type="button" class="linkbtn muted" data-spav="${key}:${aid}">${list.every(x => sel.includes(x.id)) ? 'Clear' : 'Pick all'}</button></div>`;
  const rest = g.items.filter(s => !avKey(s));
  const chips = !avs.length ? g.items.map(chip).join('')
    : [...avs.map(a => { const its = g.items.filter(s => s.avatar_id === a.id); return grp(a.id, avName(a), its) + its.map(chip).join(''); }), rest.length ? grp(0, 'Not in an avatar', rest) + rest.map(chip).join('') : ''].join('');
  const addBtn = `data-o="newsender" ${g.id ? `data-bid="${g.id}"` : ''}`, addLbl = `New ${g.id ? A.esc(bizName(g.id)) + ' ' : ''}profile`;
  const help = `<span class="help" data-spickhelp="${key}">${g.items.length ? spickHelp(nOn) : 'This business has no sender profile yet. Forms need a name, email and phone.'}</span>`;
  if (!many) return `${bizRow}<div class="spick" data-spick="${key}" data-spbiz="${g.id ?? ''}" role="group" aria-label="Sender profiles">${chips}<button type="button" class="spchip spadd" ${addBtn}>${A.ic('plus', 14)}<span class="sptx"><b>${addLbl}</b></span></button></div>${help}`;
  // Many profiles: a list with search, a picked/not picked filter and select all, so 60+ profiles stay easy to scan.
  const show = [['all', 'All'], ['on', 'Picked'], ['off', 'Not picked']];
  return `${bizRow}<div class="sppanel">
    <div class="sptools"><div class="lsearch">${A.ic('find', 14)}<input data-spq="${key}" placeholder="Search ${g.items.length} profiles by name or email" autocomplete="off" aria-label="Search profiles"></div>
      <div class="seg-c spshow" role="group" aria-label="Show">${show.map(([v, l], i) => `<button type="button" class="${i ? '' : 'on'}" data-spshow="${key}:${v}" aria-pressed="${!i}">${l}</button>`).join('')}</div></div>
    <div class="spbar"><span class="spcount" data-spcount="${key}"><b>${nOn}</b> of ${g.items.length} picked</span><span class="spbar-r"><button type="button" class="linkbtn muted" data-spall="${key}:1">Select all</button><button type="button" class="linkbtn muted" data-spall="${key}:0">Clear</button></span></div>
    <div class="spick many" data-spick="${key}" data-spbiz="${g.id ?? ''}" data-show="all" role="group" aria-label="Sender profiles">${chips}<p class="spnone" data-spnone="${key}" hidden>No profiles match.</p></div>
    <div class="spfoot"><button type="button" class="btn ghost sm" ${addBtn}>${A.ic('plus', 13)}${addLbl}</button>${help}</div></div>`;
}
/** Shows the profiles that match the search and the All / Picked / Not picked filter (ticked ones stay ticked while hidden). */
function spFilter(key) {
  const box = A.$(`[data-spick="${key}"]`); if (!box) return;
  const q = (A.$(`[data-spq="${key}"]`)?.value || '').trim().toLowerCase(), show = box.dataset.show || 'all';
  let n = 0;
  box.querySelectorAll('label.spchip').forEach(l => { const on = l.querySelector('input').checked;
    const vis = (!q || l.textContent.toLowerCase().includes(q)) && (show === 'all' || (show === 'on') === on); l.hidden = !vis; n += vis; });
  const none = A.$(`[data-spnone="${key}"]`); if (none) none.hidden = n > 0;
  spGrpRefresh(key);
}
/** Avatar headings in a profile list: hidden when none of their emails show; Pick all or Clear for the ones on show. */
function spGrpRefresh(key) {
  const box = A.$(`[data-spick="${key}"]`); if (!box) return;
  box.querySelectorAll('[data-spgrp]').forEach(h => {
    const ls = [...box.querySelectorAll(`label.spchip[data-av="${h.dataset.spgrp}"]`)].filter(l => !l.hidden);
    h.hidden = !ls.length;
    const b = h.querySelector('[data-spav]'); if (b) b.textContent = ls.length && ls.every(l => l.querySelector('input').checked) ? 'Clear' : 'Pick all';
  });
}
/** Tick or untick some of a picker's profiles, then save (campaign settings) or update the New campaign form. */
function spTickAll(key, labels, on) {
  const c = curCampaign(), rows = [...document.querySelectorAll(`[data-spick="${key}"] label.spchip`)], tick = (l, v) => { l.querySelector('input').checked = v; l.classList.toggle('on', v); };
  labels.forEach(l => tick(l, on));
  if (key === 'settings' && rows.length && !rows.some(l => l.querySelector('input').checked)) tick(rows[0], true);   // a campaign keeps at least one profile
  spFilter(key);
  if (key === 'nc') { NC.order = pickedSenders('nc', NC.order); spickRefresh('nc', NC.order.length); limitRefresh('nc', NC.order); ncSum(); }
  else if (c) { const next = pickedSenders('settings', campSenderIds(c)); spickRefresh('settings', next.length); limitRefresh('settings', next); saveSetting(c, { senders: next }).then(() => refreshCampaignChrome(curCampaign())); }
}
/** After ticking: the help line and the "n of m picked" count. */
function spickRefresh(key, n) {
  const h = A.$(`[data-spickhelp="${key}"]`); if (h) h.textContent = spickHelp(n);
  const ct = A.$(`[data-spcount="${key}"]`); if (ct) ct.innerHTML = `<b>${n}</b> of ${document.querySelectorAll(`[data-spick="${key}"] input`).length} picked`;
  spGrpRefresh(key);
}
const spickHelp = n => (n > 1 ? `Leads are shared evenly between the ${n} profiles, so no single profile sends too many.` : 'Pick more than one to share the leads between them, so no single profile sends too many.');
/** The ticked profiles, keeping the order they had (the first one is the main profile) and adding new ticks at the end. */
function pickedSenders(key, before = []) {
  const on = [...document.querySelectorAll(`[data-spick="${key}"] input:checked`)].map(x => +x.value);
  return [...before.filter(x => on.includes(x)), ...on.filter(x => !before.includes(x))];
}
const hourOpts = (sel, from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i).map(h => `<option value="${h}" ${h === sel ? 'selected' : ''}>${hourLbl(h)}</option>`).join('');
/** New campaign: name, business and who it sends as, then when it sends. The message comes next. */
function newCampaignModal(then, st = {}) {
  NC.biz = pickerBiz(st.senders || [], st.biz);
  const inBizSenders = OS.senders.filter(s => String(s.business_id && bizName(s.business_id) ? s.business_id : null) === String(NC.biz));
  const sel = st.senders ? st.senders.filter(id => inBizSenders.some(s => s.id === id)) : (inBizSenders[0] ? [inBizSenders[0].id] : []);
  const days = st.weekdays ?? '12345';
  NC.order = [...sel];
  const step = (n, title, sub) => `<div class="ncm-step"><span>${n}</span><div><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}</div></div>`;
  A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal ncm" data-stop role="dialog" aria-label="New campaign">
    <div class="card-h"><div><h2>New campaign</h2><p>Three quick choices. Next you write the message and add leads.</p></div><button class="btn ghost sm" data-act="close" aria-label="Close">${A.ic('x')}</button></div>
    <div class="card-b ncm-b">
      <section class="ncm-sec">${step(1, 'Name it')}<input class="input big" id="nc-name" placeholder="e.g. Painters in Texas, missed calls" autocomplete="off" value="${A.esc(st.name || '')}" aria-label="Campaign name"></section>
      <section class="ncm-sec">${step(2, 'Who it’s from', 'Pick the business, then one or more of its profiles')}<div id="nc-who">${senderPicker(sel, 'nc', NC.biz)}</div></section>
      <section class="ncm-sec">${step(3, 'When it sends', 'Pacific time. It sends as soon as its limits allow within these hours.')}
        <div class="ncm-when">
          <div class="field ncm-lim"><label>Daily limit</label>${limitPick('nc', sel, st.daily_limit ?? 0)}</div>
          <div class="field"><label>Hours</label><div class="sset-inline"><select class="input" id="nc-from" aria-label="From">${hourOpts(st.window_start ?? 8, 0, 23)}</select><span class="help">to</span><select class="input" id="nc-until" aria-label="Until">${hourOpts(st.window_end ?? 17, 1, 24)}</select></div></div>
        </div>
        <div class="field"><label>Days</label><div class="days" role="group" id="nc-days">${[1, 2, 3, 4, 5, 6, 0].map(d => `<button type="button" class="${days.includes(String(d)) ? 'on' : ''}" data-ncday="${d}" aria-pressed="${days.includes(String(d))}">${DAYS[d]}</button>`).join('')}</div></div>
      </section>
      <div class="help" id="nc-err" style="color:var(--bad)"></div></div>
    <div class="ncm-foot"><span class="ncm-sum" id="nc-sum">${ncSummary()}</span><button class="btn" data-act="close">Cancel</button><button class="btn primary" data-o="newcampok">Create campaign ${A.ic('arrow', 13)}</button></div></div></div>`;
  newCampaignModal.then = then;
  setTimeout(() => (st.name ? null : A.$('#nc-name')?.focus()), 0);
}
const ncSum = () => { const el = A.$('#nc-sum'); if (el) el.innerHTML = ncSummary(); };
/** One line under the form: who, how many a day, when. */
function ncSummary() {
  const st = A.$('#nc-from') ? ncState() : { senders: NC.order, daily_limit: 0, window_start: 8, window_end: 17, weekdays: '12345' };
  const who = st.senders.map(id => OS.senders.find(s => s.id === id)).filter(Boolean);
  return `${who.length ? `Sends as <b>${who.length > 3 ? `${who.length} profiles` : A.esc(who.map(s => s.first_name + ' ' + s.last_name).join(', '))}</b>` : 'No profile picked yet'}${NC.biz ? ` · ${A.esc(bizName(NC.biz))}` : ''} · ${A.fmt(st.daily_limit || autoCap(st.senders))} a day · ${A.esc(schedLbl({ weekdays: st.weekdays, window_start: st.window_start, window_end: st.window_end }))}`;
}
/** What's typed in the New campaign form, so it can be shown again after making a sender profile. */
function ncState() {
  return { name: A.$('#nc-name').value, biz: NC.biz, senders: pickedSenders('nc', NC.order), daily_limit: limitVal('nc'), window_start: +A.$('#nc-from').value, window_end: +A.$('#nc-until').value,
    weekdays: [...document.querySelectorAll('[data-ncday].on')].map(x => x.dataset.ncday).sort().join('') };
}
const NC = { order: [] };
const DEFAULT_SUBJECT = 'Quick question about [Company Name]';
async function createCampaign() {
  const st = ncState(), name = st.name.trim(), btn = document.querySelector('[data-o="newcampok"]'), err = t => { A.$('#nc-err').textContent = t; };
  if (!name) { err('Give it a name.'); A.$('#nc-name').focus(); return; }
  if (OS.senders.length && !st.senders.length) { err('Pick at least one sender profile.'); return; }
  if (st.window_end <= st.window_start) { err('The sending hours end before they start.'); return; }
  if (!st.weekdays) { err('Pick at least one sending day.'); return; }
  btn.disabled = true;
  try {
    const r = await A.api('POST', '/api/campaigns', { name, senders: st.senders, daily_limit: st.daily_limit, window_start: st.window_start, window_end: st.window_end, weekdays: st.weekdays, subject: DEFAULT_SUBJECT, message: '', mode: 'auto' });
    upsertCampaign(r.campaign); A.closeOverlay(); NC.order = [];
    if (newCampaignModal.then) { const f = newCampaignModal.then; newCampaignModal.then = null; f(r.campaign); }
    else { cp(r.campaign.id).tab = 'message'; location.hash = `#campaign/${r.campaign.id}`; }
  } catch (e) { err(e.message); btn.disabled = false; }
}

/* ------------------------------------------------------------------ campaign page */
const cp = id => (CP[id] ||= { tab: 'leads', filter: 'all', items: null, more: false, prevJob: null, previewIdx: 0, previewMode: 'text' });
function campaignView(arg) {
  // Profiles and businesses come with the overview: wait for it, so a campaign never looks like its profile was removed.
  if (!OS.loaded) { loadOutreach().then(() => A.currentView() === 'campaign' && A.render()); return loading(); }
  const id = +arg, c = OS.campaigns.find(x => x.id === id);
  if (!c) { A.api('GET', `/api/campaigns/${id}`).then(r => { upsertCampaign(r.campaign); A.render(); }).catch(() => { location.hash = '#campaigns'; }); return loading(); }
  const P = cp(id);
  return `<div class="chead">
      <div><a class="back" href="#campaigns">${A.ic('back', 14)}Campaigns</a>${campBiz(c) ? `<div class="cbiz"><i class="bizav">${A.esc(bizInitials(bizName(campBiz(c))))}</i>${A.esc(bizName(campBiz(c)))}</div>` : ''}<h1>${A.esc(c.name)}</h1><div class="meta">${cmeta(c)}</div></div>
      <div class="row" id="c-actions">${actionsHTML(c)}</div></div>
    <div id="c-banner">${bannerHTML(c)}</div>
    ${senderGone(c) ? `<div class="jbanner bad">${A.ic('alert', 16)}<div><b>This campaign’s sender profile was removed</b><span>It won’t send until you pick a profile. Choose a business and profile in Settings.</span></div><button class="btn sm" data-ctab="settings">Open Settings</button></div>` : ''}
    ${c.status === 'draft' ? `<div id="c-ready">${readyHTML(c)}</div>` : ''}
    <div id="c-over">${overviewHTML(c)}</div>
    <div class="ctabs" role="tablist">${[['message', c.steps && c.steps.length ? `Message <span class="n num">${c.steps.length + 1} steps</span>` : 'Message'], ['leads', 'Leads', c.counts.total], ['settings', 'Settings']].map(([k, l, n]) => `<button role="tab" aria-selected="${P.tab === k}" class="${P.tab === k ? 'on' : ''}" data-ctab="${k}">${l}${n != null ? ` <span class="n num">${A.fmt(n)}</span>` : ''}</button>`).join('')}</div>
    <div id="c-tab">${tabHTML(c)}</div>`;
}
function cmeta(c) {
  const who = senderNames(c);
  return `${cpill(c)}${c.mode === 'manual' ? modePill(c) : ''}${scheduled(c) ? `<span style="color:var(--info);font-weight:550">${startLbl(c)}</span>` : ''}<span>${who.length ? `Sends as ${A.esc(who.length > 2 ? `${who[0]} +${who.length - 1} more` : who.join(', '))}` : 'No sender yet'}${(c.variants || []).length ? ` · ${1 + c.variants.length} variants` : ''}</span>${c.mode === 'manual' ? '' : `<span>${A.esc(schedLbl(c))}</span>`}`;
}
function actionsHTML(c) {
  // Done: offer the next useful step, not a Pause or Resume that would do nothing.
  if (finished(c)) return `${c.counts.manual ? `<a class="btn" href="#manual">${A.ic('manual', 14)}Manual queue <span class="n num">${A.fmt(c.counts.manual)}</span></a>` : ''}<button class="btn" data-o="dupcamp">${A.ic('copy', 13)}Duplicate</button><button class="btn primary" data-o="addleads">${A.ic('plus', 13)}Add leads</button>`;
  if (c.mode === 'manual') {
    return `${c.status === 'active' ? `<a class="btn" href="#manual" data-o="toqueue">${A.ic('manual', 14)}Open Manual queue${c.counts.manual ? ` <span class="n num">${A.fmt(c.counts.manual)}</span>` : ''}</a><button class="btn" data-o="pause">Pause</button>` : `<button class="btn primary" data-o="launchmanual">${A.ic('play', 13)}${c.status === 'paused' ? 'Resume' : 'Launch campaign'}</button>`}`;
  }
  const live = jobActive(c.job), left = Math.max(0, campCap(c) - c.today), canTest = !live && c.counts.queued > 0;
  // Only show what can be used right now: no greyed-out buttons.
  if (c.status === 'active') {
    if (scheduled(c)) return `<button class="btn" data-o="pause">Cancel schedule</button>`;
    const items = [canTest && left ? ['sendnow', A.ic('campaigns', 14), 'Send now', `Up to ${A.fmt(Math.min(left, c.counts.queued))} forms, even outside the sending hours`] : null,
      canTest ? ['test', A.ic('check', 14), 'Test run', 'Fills up to 10 forms without sending'] : null].filter(Boolean);
    return `${items.length ? `<div class="kebab cmenu"><button class="iconbtn" data-o="cmenu" aria-label="More actions" aria-haspopup="menu">⋯</button>${CMENU.open ? `<div class="menu" role="menu">${items.map(([a, ic, t, d]) => `<button role="menuitem" data-o="${a}">${ic}<span><b>${t}</b><small>${d}</small></span></button>`).join('')}</div>` : ''}</div>` : ''}<button class="btn" data-o="pause">Pause</button>`;
  }
  return `${canTest ? `<button class="btn" data-o="test" title="Fills up to 10 forms and stops before pressing send">${A.ic('check', 14)}Test run</button>` : ''}<button class="btn primary" data-o="start">${A.ic('play', 13)}${c.status === 'paused' ? 'Resume' : 'Start campaign'}</button>`;
}
const CMENU = { open: false };
/** Today's sending for an automatic campaign: loaded once when the page opens (and after a run or a settings change). */
async function loadToday(id) {
  try { cp(id).today = await A.api('GET', `/api/campaigns/${id}/today`); } catch { return; }
  const c = OS.campaigns.find(x => x.id === id), el = A.$('#c-over');
  if (c && el && +A.currentArg() === id) { el.innerHTML = overviewHTML(c); const bn = A.$('#c-banner'); if (bn) bn.innerHTML = bannerHTML(c); }
}
/** The campaign at a glance, as a dashboard: the status of every lead around a core ring, today's sending on
 *  the right, and below them today's pace, each profile's load and how each variant does. Everything comes from what the
 *  page already loads (the campaign, its Today numbers): the deck adds no request and no database read. */
function overviewHTML(c) {
  const n = c.counts, tot = n.total || 0;
  if (!tot && c.status === 'draft') return '';   // the setup card covers a new campaign
  const T = cp(c.id).today, auto = (c.mode || 'auto') !== 'manual';
  const row2 = [auto && T && c.status !== 'draft' ? paceHTML(c, T) : '', auto && T && (T.senders || []).length ? profilesHTML(T) : ''].filter(Boolean);
  const vars = variantsHTML(c);
  return `<section class="deck" aria-label="Campaign dashboard">
    <div class="dk-row1">${teleHTML(c)}${coreHTML(c)}${coverSide(c)}</div>
    ${row2.length ? `<div class="dk-row2 ${row2.length === 1 ? 'one' : ''}">${row2.join('')}</div>` : ''}
    ${vars}</section>`;
}
const pctOf = (v, tot) => tot ? Math.round(v / tot * 100) : 0;
const dkHead = (k, extra = '') => `<div class="dk-h"><span class="dk-k">${k}</span>${extra}</div>`;
/** Left: where every lead stands, one row each. */
function teleHTML(c) {
  const n = c.counts, tot = n.total || 0, f = A.fmt, done = contacted(c), bad = n.failed + n.skipped, queued = n.queued + n.sending;
  const kpi = (col, label, v, extra = '') => `<div class="dk-kpi" style="--c:${col}"><div class="dk-kt"><span class="dk-kl"><i></i>${label}</span><b class="num">${f(v)}</b><em class="num">${pctOf(v, tot)}%</em></div>
    <div class="dk-kb"><i style="width:${tot ? Math.max(v ? 1.5 : 0, v / tot * 100).toFixed(1) : 0}%"></i></div>${extra ? `<div class="dk-kx">${extra}</div>` : ''}</div>`;
  return `<div class="dk-panel dk-tele">${dkHead('Lead status', `<span class="dk-sub num">${f(tot)} total</span>`)}
    ${kpi('var(--ok)', 'Contacted', done, n.submitted ? `<button class="linkbtn muted cov-x" data-o="reviewnoconf">${f(n.submitted)} unconfirmed · Review</button>` : '')}
    ${kpi('var(--manual)', 'Need you', n.manual, n.manual && c.status === 'active' ? `<a class="linkbtn muted cov-x" href="#manual" data-o="toqueue">Open queue</a>` : '')}
    ${kpi('var(--info)', 'Queued', queued)}
    ${kpi('var(--bad)', 'Skipped or failed', bad)}
    ${(c.steps || []).length ? kpi('var(--accent)', 'Replied', n.replied || 0, n.scheduled ? `<span class="cov-x">${f(n.scheduled)} follow-up${n.scheduled === 1 ? '' : 's'} scheduled</span>` : '') : ''}</div>`;
}
/** Centre: the core ring. Its outer band splits every lead by status; the number in the middle is the share contacted. */
function coreHTML(c) {
  const n = c.counts, tot = n.total || 0, f = A.fmt, done = contacted(c), bad = n.failed + n.skipped, queued = n.queued + n.sending;
  const R = 84, circ = 2 * Math.PI * R;
  const parts = [[done, 'var(--ok)'], [n.manual, 'var(--manual)'], [queued, 'var(--info)'], [bad, 'var(--bad)']];
  const segs = ringSegs(parts.map(p => p[0]), circ, 3);
  const arcs = segs.map((s, i) => s.len ? `<circle class="dk-seg" cx="120" cy="120" r="${R}" style="color:${parts[i][1]}" stroke="currentColor" stroke-dasharray="${s.len.toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-s.off).toFixed(2)}"/>` : '').join('');
  const live = jobActive(c.job), sending = c.status === 'active' && !finished(c) && (live || (cp(c.id).today || {}).in_window);
  const state = finished(c) ? 'Finished' : live ? (c.job.mode === 'test' ? 'Test run' : 'Sending now') : scheduled(c) ? 'Scheduled' : c.status === 'active' ? (sending ? 'Live' : 'Waiting for sending hours') : CSTATUS[c.status][0];
  const label = tot ? `${pctOf(done, tot)}% of leads contacted: ${f(done)} of ${f(tot)}` : 'No leads yet';
  return `<div class="dk-panel dk-core ${sending ? 'is-live' : ''}">
    <div class="dk-ringwrap" role="img" aria-label="${A.esc(label)}">
      <svg class="dk-ring" viewBox="0 0 240 240" aria-hidden="true">
        <circle class="dk-ticks" cx="120" cy="120" r="108" stroke-dasharray="1.2 10.11"/>
        <g transform="rotate(-90 120 120)"><circle class="dk-track" cx="120" cy="120" r="${R}"/>${arcs}</g>
        <circle class="dk-inner" cx="120" cy="120" r="72"/>
      </svg>
      <div class="dk-mid">${tot ? `<b class="dk-pct num">${pctOf(done, tot)}<small>%</small></b><span>contacted</span><em class="num">${f(done)} / ${f(tot)}</em>` : `<b class="dk-pct">0</b><span>No leads yet</span>`}</div>
    </div>
    <div class="dk-state"><i></i>${A.esc(state)}</div>
    ${tot ? '' : `<button class="btn sm" data-o="addleads">${A.ic('plus', 13)}Add leads</button>`}</div>`;
}
/** When the last waiting leads should be out (the end of that day's sending hours), in your own time: "today 7 AM",
 *  "tomorrow 7 AM" or "Fri, Dec 18, 7 AM". The sending hours are Pacific, so the day can differ from Pacific's. */
function doneByLbl(at) {
  const d = new Date(at), day = x => new Date(x).toDateString(), time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (day(at) === day(Date.now())) return `today ${time}`;
  if (day(at) === day(Date.now() + 864e5)) return `tomorrow ${time}`;
  return `${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}, ${time}`;
}
/** A 270° gauge: the share of a limit used. */
function gaugeSVG(pct, warn) {
  const a1 = -135 + 270 * Math.min(1, Math.max(0, pct)), track = arcPath(80, 80, 64, -135, 135);
  return `<svg class="dk-gauge ${warn ? 'warn' : ''}" viewBox="0 0 160 160" aria-hidden="true"><path class="dk-gt" d="${track}"/><path class="dk-gticks" d="${arcPath(80, 80, 74, -135, 135)}"/>
    ${pct > 0.004 ? `<path class="dk-gv" d="${arcPath(80, 80, 64, -135, a1)}"/>` : ''}</svg>`;
}
/** Right side: what goes out today, the daily limit and how it's set, and when the waiting leads should be done. */
function coverSide(c) {
  const T = cp(c.id).today, f = A.fmt;
  if ((c.mode || 'auto') === 'manual') return `<div class="dk-panel dk-today">${dkHead('Today')}<div class="dk-gaugewrap">${gaugeSVG(0)}<div class="dk-gmid"><b class="num">${f(c.today)}</b><span>sent by you</span></div></div>
    <p class="cov-note">You send each form from the Manual queue. ${c.counts.manual ? `${f(c.counts.manual)} waiting.` : 'Nothing waiting.'}</p></div>`;
  const cap = T ? T.daily_limit : campCap(c), sent = c.today, pct = sent / Math.max(1, cap);
  const auto = !(+c.daily_limit > 0);
  const note = c.status === 'draft' ? 'Sends once you start the campaign.' : c.status === 'paused' ? 'Paused. Nothing goes out until you resume.'
    : !T ? '' : T.can_today === 0 ? (T.limit_by === 'campaign' ? 'Today’s limit is reached. More tomorrow.' : T.limit_by === 'tool' ? 'The daily limit for all campaigns is reached.' : 'Its profiles have sent their daily limit.')
    : !T.in_window ? `${f(T.can_today)} more can go out in the next sending hours.` : `${f(T.can_today)} more can go out today${T.limit_by === 'senders' ? ' (profiles’ limit)' : T.limit_by === 'tool' ? ' (all campaigns limit)' : ''}.`;
  const when = T && T.queued ? (c.status === 'active' && T.finish ? `Done by <b>${doneByLbl(T.finish + (T.window_end || 24) * 36e5)}</b>` : `About <b>${T.send_days || 1} sending day${(T.send_days || 1) === 1 ? '' : 's'}</b> for ${f(T.queued)} waiting`) : '';
  return `<div class="dk-panel dk-today">${dkHead('Today', `<span class="dk-sub num">${Math.round(Math.min(1, pct) * 100)}% of limit</span>`)}
    <div class="dk-gaugewrap" role="img" aria-label="${A.esc(`${f(sent)} of ${f(cap)} sent today`)}">${gaugeSVG(pct, T && T.can_today === 0 && c.status === 'active')}<div class="dk-gmid"><b class="num">${f(sent)}</b><span>of ${f(cap)} sent</span></div></div>
    ${note ? `<p class="cov-note">${note}</p>` : ''}
    <div class="cov-rows">
      <div class="cov-r"><span>Daily limit</span><b class="num">${f(cap)}</b><small>${auto ? `Automatic · ${A.esc(capLbl(campSenderIds(c)))}` : 'Custom'}</small><button class="linkbtn" data-ctab="settings">Change</button></div>
      ${when ? `<div class="cov-r"><span>Finish</span><b>${when}</b></div>` : ''}
    </div>
    <button class="linkbtn muted cov-how" data-o="limitsinfo">How limits work</button></div>`;
}
/** Today's pace: sends so far against an even pace through the sending hours (Pacific). The "Sent" line is drawn from
 *  what this screen has seen today, kept in this browser only, so it fills in while the page is open. */
function paceHTML(c, T) {
  const { hour, day } = ptClock(), s = c.window_start, e = c.window_end, sent = c.today, f = A.fmt;
  const key = `lh-pace-${c.id}`;
  let store = {}; try { store = JSON.parse(localStorage.getItem(key) || '{}'); } catch { /* fresh */ }
  const pts = addSample(store.day === day ? store.pts : [], hour, sent);
  try { localStorage.setItem(key, JSON.stringify({ day, pts })); } catch { /* full or blocked: the chart still draws */ }
  const sendDay = String(c.weekdays || '').includes(String(new Date(`${day}T12:00:00Z`).getUTCDay())) || T.in_window;
  const target = Math.max(sent, sent + (T.in_window || hour < s ? T.can_today : 0));
  const x0 = Math.min(s, Math.floor(pts[0]?.[0] ?? s)), x1 = Math.max(e, Math.ceil(hour)), ymax = Math.max(1, target, ...pts.map(p => p[1]));
  const W = 600, H = 170, P = { l: 6, r: 6, t: 14, b: 4 };
  const X = h => (P.l + (h - x0) / Math.max(1, x1 - x0) * (W - P.l - P.r)).toFixed(1), Y = v => (H - P.b - v / ymax * (H - P.t - P.b)).toFixed(1);
  const even = target > 0 && e > s ? `M${X(x0)} ${Y(0)}L${X(s)} ${Y(0)}L${X(e)} ${Y(target)}L${X(x1)} ${Y(target)}` : '';
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[0])} ${Y(p[1])}`).join('');
  const area = pts.length > 1 ? `${line}L${X(pts[pts.length - 1][0])} ${Y(0)}L${X(pts[0][0])} ${Y(0)}Z` : '';
  const grid = [0.25, 0.5, 0.75, 1].map(g => `<line x1="0" x2="${W}" y1="${Y(ymax * g)}" y2="${Y(ymax * g)}"/>`).join('');
  const nowIn = hour >= x0 && hour <= x1, ahead = sent - evenPace(target, s, e, hour);
  const ticks = []; const step = x1 - x0 > 12 ? 3 : x1 - x0 > 6 ? 2 : 1;
  for (let h = Math.ceil(x0 / step) * step; h <= x1; h += step) ticks.push(`<span style="left:${(X(h) / W * 100).toFixed(2)}%">${hourLbl(h % 24)}</span>`);
  const sub = !sendDay ? 'No sending today' : c.status !== 'active' ? 'Not sending' : !T.in_window ? (hour < s ? `Starts ${hourLbl(s)} PT` : 'Sending hours are over') : !target ? 'Limit reached' : ahead >= 0 ? `${f(ahead)} ahead of an even pace` : `${f(-ahead)} behind an even pace`;
  return `<div class="dk-panel dk-pace">${dkHead('Today’s pace', `<span class="dk-sub">${A.esc(sub)}</span>`)}
    <div class="dk-chart" role="img" aria-label="${A.esc(`${f(sent)} sent so far today, target ${f(target)} by ${hourLbl(e)} Pacific`)}">
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="dkarea" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="var(--accent)" stop-opacity=".35"/><stop offset="1" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs>
        <rect class="dk-win" x="${X(s)}" y="0" width="${(X(e) - X(s)).toFixed(1)}" height="${H}"/>
        <g class="dk-grid">${grid}</g>
        ${even ? `<path class="dk-even" d="${even}"/>` : ''}
        ${area ? `<path class="dk-area" d="${area}"/>` : ''}${line ? `<path class="dk-line" d="${line}"/>` : ''}
        ${nowIn ? `<line class="dk-now" x1="${X(hour)}" x2="${X(hour)}" y1="0" y2="${H}"/>` : ''}
      </svg>
      ${nowIn ? `<i class="dk-dot" style="left:${(X(hour) / W * 100).toFixed(2)}%;top:${(Y(sent) / H * 100).toFixed(2)}%"></i>` : ''}
      <span class="dk-ymax num">${f(ymax)}</span>
    </div>
    <div class="dk-axis">${ticks.join('')}</div>
    <div class="dk-legend"><span class="lg-sent">Sent <b class="num">${f(sent)}</b></span><span class="lg-even">Even pace to <b class="num">${f(target)}</b></span><span class="lg-win">Sending hours ${hourLbl(s)}–${hourLbl(e)} PT</span></div></div>`;
}
/** Each sender profile's sends today against its own daily limit: one column per profile. */
function profilesHTML(T) {
  const ss = T.senders, full = ss.filter(x => x.sent >= x.cap).length, sent = ss.reduce((a, x) => a + x.sent, 0), cap = ss.reduce((a, x) => a + x.cap, 0), f = A.fmt;
  const cols = ss.map(x => { const p = Math.min(1, x.sent / Math.max(1, x.cap)); return `<i class="${x.sent >= x.cap ? 'full' : ''}" title="${A.esc(`${x.name}: ${f(x.sent)} of ${f(x.cap)} today`)}"><u style="height:${(p * 100).toFixed(1)}%"></u></i>`; }).join('');
  return `<div class="dk-panel dk-prof">${dkHead(`Profiles today`, `<span class="dk-sub num">${full ? `${f(full)} of ${f(ss.length)} at their limit` : `${f(ss.length)} profile${ss.length === 1 ? '' : 's'}`}</span>`)}
    <div class="dk-cols ${ss.length > 24 ? 'dense' : ''}" role="img" aria-label="${A.esc(`${f(ss.length)} profiles sent ${f(sent)} of ${f(cap)} today${full ? `, ${f(full)} at their limit` : ''}`)}">${cols}</div>
    <div class="dk-legend"><span class="lg-sent">Sent <b class="num">${f(sent)}</b> of ${f(cap)}</span>${full ? '<span class="lg-full">At limit</span>' : ''}<button class="linkbtn muted" data-o="limitsinfo">Each profile</button></div></div>`;
}
/** A/B variants: first messages sent and replies, per variant. Only for campaigns with more than one variant. */
const VAR_SHOWN = 6;   // past this many variants the panel shows the top few and a "Show all" button
function variantsHTML(c) {
  const vs = variantsOfC(c); if (vs.length < 2) return '';
  const S = c.vstats || {}, f = A.fmt, max = Math.max(1, ...vs.map(v => (S[v.variant] || {}).sent || 0));
  const rate = v => { const st = S[v.variant] || {}; return st.sent ? (st.replied || 0) / st.sent : 0; };
  const ranked = vs.some(v => (S[v.variant] || {}).sent) && (c.steps || []).length;
  // With replies to compare, best first (more sent breaks a tie); otherwise A to Z.
  const list = ranked ? [...vs].sort((x, y) => rate(y) - rate(x) || ((S[y.variant] || {}).sent || 0) - ((S[x.variant] || {}).sent || 0)) : vs;
  const best = ranked && rate(list[0]) > 0 ? list[0].variant : null;
  const all = cp(c.id).allVars, many = list.length > VAR_SHOWN, shown = many && !all ? list.slice(0, VAR_SHOWN) : list;
  const row = v => { const st = S[v.variant] || {}, sent = st.sent || 0, rep = st.replied || 0;
    return `<div class="dk-var ${best === v.variant ? 'lead' : ''}"><b class="dk-vl">${v.variant}</b><span class="dk-vn" title="${A.esc(v.subject || c.subject || '')}">${A.esc(v.subject || c.subject || 'No subject')}</span>
      <div class="dk-kb"><i style="width:${(sent / max * 100).toFixed(1)}%"></i></div><span class="num dk-vs">${f(sent)} sent</span><span class="num dk-vr">${sent ? `${f(rep)} repl${rep === 1 ? 'y' : 'ies'} · ${(rep / sent * 100).toFixed(1)}%` : `${f(st.leads || 0)} leads`}</span></div>`; };
  const sub = best ? `Variant ${best} leads on replies` : `${vs.length} variants`;
  const more = many ? `<button class="linkbtn muted dk-varmore" data-o="varsall">${all ? 'Show fewer' : `Show all ${vs.length} variants`}</button>` : '';
  return `<div class="dk-panel dk-vars">${dkHead(many && !all ? `Variants <span class="dk-kn">${ranked ? 'top' : 'first'} ${VAR_SHOWN} of ${vs.length}</span>` : 'Variants', `<span class="dk-sub">${sub}</span>`)}<div class="dk-varlist">${shown.map(row).join('')}</div>${more}</div>`;
}
function limitsInfoModal() {
  const c = curCampaign(), T = c && cp(c.id).today, f = A.fmt;
  const row = (name, sent, cap, note) => `<div class="li-r"><span>${name}</span><span class="li-m"><i style="width:${Math.min(100, sent / Math.max(1, cap) * 100).toFixed(1)}%"></i></span><b class="num">${f(sent)} of ${f(cap)}</b><small>${note}</small></div>`;
  A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal" data-stop role="dialog" aria-label="How limits work" style="max-width:600px">
    <div class="card-h"><div><h2>How limits work</h2><p>Three limits apply at once. The lowest one decides how many go out today.</p></div><button class="btn ghost sm" data-act="close" aria-label="Close">${A.ic('x')}</button></div>
    <div class="card-b limits-info">
      ${T ? `<div class="li-rows"><h6>Today for this campaign</h6>${row('This campaign', T.campaign_sent, T.daily_limit, T.auto ? 'Automatic' : 'Custom')}${T.senders.map(x => row(A.esc(x.name), x.sent, x.cap, 'Profile limit')).join('')}${row('All campaigns', T.tool.sent, T.tool.cap, 'Safety net')}</div>` : ''}
      <div><b>1. Each sender profile</b><span>Sends up to its own daily limit, 40 by default, counted across every campaign it’s in. Change it on Sender profiles.</span></div>
      <div><b>2. The campaign</b><span>Automatic by default: the total of its profiles’ limits, so adding a profile raises it. Set your own number in the campaign’s Settings.</span></div>
      <div><b>3. All campaigns together</b><span>A safety net for the whole tool. Change it on the Campaigns page.</span></div>
      <div><b>Timing</b><span>Spread (the default): today’s forms go out in small runs at irregular times (every 20 to 60 minutes), busier in business hours in the leads’ time zone, with the sender profiles taking turns, and they finish before the window closes. Fast: everything today's limits allow goes out right away, several robots at once (about 400 forms in 10 minutes), which spam filters are more likely to block. Change it in the campaign’s Settings.</span></div>
    </div>
    <div class="card-h" style="border-top:1px solid var(--line);border-bottom:0;justify-content:flex-end"><button class="btn primary" data-act="close">Got it</button></div></div></div>`;
}
function readyHTML(c) {
  const steps = [
    [variantsOfC(c).every(v => vSender(c, v)), 'Sender profile', senderOf(c) ? `Sends as ${senderNames(c).join(', ')}` : 'Who the message is from', 'data-ctab="settings"', 'Choose'],
    [!!c.subject.trim() && variantsOfC(c).every(v => v.message.trim().length >= 20), 'Subject and message', variantsOfC(c).every(v => v.message.trim().length >= 20) ? ((c.variants || []).length ? `${1 + c.variants.length} variants written` : 'Written') : c.message.trim().length >= 20 ? 'A variant is still empty' : 'What businesses will read', 'data-ctab="message"', 'Write'],
    [c.counts.total > 0, 'Leads', c.counts.total ? `${A.fmt(c.counts.total)} added` : 'Who to contact', 'data-o="addleads"', 'Add leads'],
  ];
  const done = steps.filter(x => x[0]).length, next = steps.findIndex(x => !x[0]);
  return `<div class="card rdy2"><div class="rdy2-h"><div><b>${done === 3 ? 'Ready to go' : 'Set up your campaign'}</b><span>${done === 3 ? 'Try a test run first: it fills real forms without sending.' : `${done} of 3 done`}</span></div><div class="rdy2-bar"><i style="width:${done / 3 * 100}%"></i></div></div>
    <div class="rdy2-steps">${steps.map(([ok, t, sub, act, lbl], i) => `<button class="rdy2-s ${ok ? 'ok' : ''} ${i === next ? 'next' : ''}" ${act}><i>${ok ? A.ic('check', 13) : i + 1}</i><span><b>${t}</b><small>${A.esc(sub)}</small></span>${ok ? '' : `<em>${lbl} ${A.ic('arrow', 12)}</em>`}</button>`).join('')}</div></div>`;
}
/** A running campaign with no form going out: why, and when the next ones go. Empty while it's sending. */
function idleHTML(c) {
  if (c.status !== 'active' || (c.mode || 'auto') === 'manual' || finished(c) || scheduled(c) || jobActive(c.job) || senderGone(c)) return '';
  const T = cp(c.id).today, f = A.fmt; if (!T) return '';
  const say = (t, d, btn = '') => `<div class="jbanner idle">${A.ic('clock', 16)}<div><b>${t}</b><span>${d}</span></div>${btn}</div>`;
  if (!c.counts.queued) return '';   // only follow-ups are left: the dashboard shows when they're due
  if (T.can_today === 0) return say('Not sending: today’s limit is reached', T.limit_by === 'campaign' ? `${f(T.campaign_sent)} went out today and the daily limit is ${f(T.daily_limit)}. It starts again ${nextWindowLbl(c, true)}.` : T.limit_by === 'tool' ? `All campaigns together have sent ${f(T.tool.sent)} of ${f(T.tool.cap)} forms today. It starts again ${nextWindowLbl(c, true)}.` : `Its sender profiles have sent all they may today. It starts again ${nextWindowLbl(c, true)}.`);
  if (!inWindowNow(c)) return say(`Not sending: outside its sending hours`, `It sends ${schedLbl(c)}. The next forms go out ${nextWindowLbl(c)}.`, '<button class="btn sm" data-o="sendnow">Send now anyway</button>');
  if (T.ready === 0) return say('Not sending: its waiting leads are in a batch on hold', 'Start that batch in the Leads tab, or add more leads.');
  if (T.next_at > Date.now()) return say(`Next forms go out around ${new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' }).format(new Date(T.next_at + 5 * 6e4))} PT`, 'Forms go out in small runs through the day, so short waits are normal.');
  return say('Starting soon', 'The app checks for forms to send every 10 minutes.');
}
/** Settings can't change under a campaign that's sending: pause it first. */
const locked = c => c.status === 'active' && !finished(c) && !scheduled(c);
function bannerHTML(c) {
  const j = c.job; if (!j) return idleHTML(c);
  const pct = j.total ? Math.round(j.done / j.total * 100) : 0;
  if (jobActive(j)) return `<div class="jbanner live"><span class="spin"></span><div><b>${j.mode === 'test' ? 'Test run' : 'Sending'}: ${A.fmt(j.done)} of ${A.fmt(j.total)}${j.runners > 1 ? ` · ${j.runners} robots at once` : ''}</b><span>${j.status === 'queued' ? 'Starting on GitHub, usually within a minute.' : j.mode === 'test' ? 'Filling forms without sending.' : 'Results appear below as each form is sent.'}</span><div class="bar"><i style="width:${pct}%"></i></div></div>${j.run_url ? `<a class="btn ghost sm" href="${A.esc(j.run_url)}" target="_blank" rel="noopener">Run log ${A.ic('ext', 12)}</a>` : ''}</div>`;
  if (idleHTML(c) && j.status !== 'failed' && j.mode !== 'test') return idleHTML(c);
  if (Date.now() - (j.finished_at || 0) > 6 * 3600e3) return idleHTML(c);
  if (j.status === 'failed') return `<div class="jbanner bad">${A.ic('alert', 16)}<div><b>The last run stopped early</b><span>${/stopped responding|did not start|crashed/i.test(j.error || '') ? "Nothing is lost: leads it hadn't reached went back to the queue, and a form that was mid-send is in the Manual queue so you can check it. The rest go out on the next check, within 10 minutes." : A.esc(j.error || 'Unknown error')}</span></div><button class="btn ghost sm" data-o="dismissbanner">Dismiss</button></div>`;
  if (j.mode === 'test' && j.status === 'done') {
    const its = (cp(c.id).items || []).filter(i => i.test_status);
    const ready = its.filter(i => i.test_status === 'ready').length, man = its.filter(i => i.test_status === 'manual').length, bad = its.filter(i => i.test_status === 'failed').length;
    return `<div class="jbanner ok">${A.ic('check', 16)}<div><b>Test run finished: ${ready} ready${man ? `, ${man} need you` : ''}${bad ? `, ${bad} failed` : ''}</b><span>Nothing was sent. Check what the robot did: it takes about 20 seconds per form and makes the engine more accurate.</span></div><button class="btn sm" data-o="testreview">Review results</button><button class="btn ghost sm" data-o="dismissbanner">Dismiss</button></div>`;
  }
  return '';
}
function tabHTML(c) {
  const P = cp(c.id);
  if (P.tab === 'message') return sequenceTab(c);
  if (P.tab === 'settings') return settingsTab(c);
  return leadsTab(c);
}

/* leads tab */
const FILTERS = [['all', 'All', null], ['queued', 'Queued', 'queued,sending'], ['sent', 'Sent', 'sent,submitted,sent_manual'], ['noconf', 'No confirmation', 'submitted'], ['manual', 'Needs you', 'manual'], ['failed', 'Failed', 'failed'], ['skipped', 'Skipped', 'skipped']];
function leadsTab(c) {
  const P = cp(c.id), n = c.counts;
  const cnt = { all: n.total, queued: n.queued + n.sending, sent: contacted(c), noconf: n.submitted, manual: n.manual, failed: n.failed, skipped: n.skipped };
  if (!n.total) return `<div class="card"><div class="empty"><b>No leads in this campaign yet</b>Add leads from one of your searches or lists. You can add more later, each time choosing when they start.<div style="margin-top:14px"><button class="btn primary" data-o="addleads">${A.ic('plus', 14)}Add leads</button></div></div></div>`;
  return `<div class="card">
    <div class="card-h ofilters"><div class="tabs">${FILTERS.filter(([k]) => k !== 'noconf' || cnt.noconf).map(([k, l]) => `<button class="${P.filter === k ? 'on' : ''}" data-ofilter="${k}">${l}<span class="n">${A.fmt(cnt[k])}</span></button>`).join('')}</div><button class="btn ghost sm" data-o="addleads">${A.ic('plus', 13)}Add leads</button></div>
    <div id="c-items">${itemsHTML(c)}</div></div>
    <div id="c-batches">${batchesHTML(c)}</div>
    ${(c.counts.to_review || 0) ? `<div class="rvbar">${A.ic('check', 14)}<span><b class="num">${A.fmt(c.counts.to_review)}</b> test result${c.counts.to_review === 1 ? '' : 's'} waiting for your check</span><button class="btn sm" data-o="testreview">Review now</button></div>` : ''}`;
}
function selBar(c) {
  const P = cp(c.id), n = P.sel ? P.sel.size : 0;
  if (P.filter !== 'sent' || !(P.items || []).length) return '';
  return `<div class="osel">${n ? `<b class="num">${A.fmt(n)} selected</b><button class="btn sm" data-o="unsendsel">${A.ic('retry', 13)}Mark not sent</button><button class="linkbtn muted" data-o="selnone">Clear</button>` : `<span class="help">Marked sent by mistake? Select leads, then Mark not sent. They go back to waiting, or their follow-up step is due again.</span><button class="linkbtn muted" data-o="selall">Select all shown</button>`}</div>`;
}
function itemsHTML(c) {
  const P = cp(c.id);
  if (!P.items) { if (!P.req || P.reqDone === P.req) loadItems(c.id); return `<div class="empty"><span class="spin"></span></div>`; }
  if (!P.items.length) return `<div class="empty"><b>Nothing here</b>No leads match this filter.</div>`;
  const noTest = !P.items.some(i => i.test_status);
  return `<div id="o-sel">${selBar(c)}</div><div class="oitems ${noTest ? 'notest' : ''}"><div class="oi oi-h"><div>Business</div><div>Result</div><div>Test run</div><div>When</div><div></div></div>${P.items.map(it => itemRow(it)).join('')}</div>
    ${P.more ? `<div class="omore" id="o-more"><button class="btn ghost sm" data-o="moreitems">Show more</button></div>` : ''}`;
}
function itemRow(it, withCampaign = false) {
  const reason = it.status === 'manual' && it.reason === 'manual' ? '' : it.status === 'sent' ? it.evidence : it.status === 'submitted' ? reasonText(it.reason || 'sent-no-confirmation') : ['manual', 'failed', 'skipped'].includes(it.status) ? reasonText(it.reason) : '';
  const test = it.test_status ? `<span class="dtag ${it.test_status === 'ready' ? 'okt' : it.test_status === 'manual' ? 'mant' : 'badt'}" title="${A.esc(reasonText(it.test_reason) || it.evidence || '')}">${it.test_status === 'ready' ? 'Ready' : it.test_status === 'manual' ? 'Needs you' : 'Failed'}</span>${it.test_reason ? `<small>${A.esc(reasonText(it.test_reason))}</small>` : ''}` : '<span class="faint">—</span>';
  const when = it.sent_at || it.updated_at;
  const form = it.form_url || it.website;
  const cc = OS.campaigns.find(x => x.id === it.campaign_id), total = 1 + ((cc && cc.steps) || []).length;
  const seq = total > 1 && SENT.concat('manual', 'sending').includes(it.status) ? (it.lead_status === 4 ? '<small class="seqp rep">Replied · sequence stopped</small>' : it.next_at ? `<small class="seqp">Step ${it.step} of ${total} next · ${A.esc(A.whenPT(it.next_at).replace(' PT', ''))}</small>` : it.step >= total && SENT.includes(it.status) ? `<small class="seqp done">All ${total} steps done</small>` : it.step > 1 ? `<small class="seqp">Step ${it.step} of ${total}</small>` : '') : '';
  return `<div class="oi oi-click" data-oid="${it.id}" data-olead="${it.lead_id}" data-camp="${it.campaign_id}" title="Show lead details and what was sent">
    <div class="oi-b"><b>${cc && cp(cc.id).filter === 'sent' && SENT.includes(it.status) ? `<span class="cb ${cp(cc.id).sel?.has(it.id) ? 'on' : ''}" data-osel="${it.id}" role="checkbox" aria-checked="${!!cp(cc.id).sel?.has(it.id)}" aria-label="Select"></span>` : ''}${cc && (cc.variants || []).length ? `<i class="vtag" title="Variant ${it.variant || 'A'} · sends as ${A.esc(itemSender(it, cc)?.label || '')}">${it.variant || 'A'}</i>` : ''}${A.esc(it.name)}</b><span>${A.esc(domain(it.website))}${withCampaign ? ` · ${A.esc(it.campaign)}` : ''}</span></div>
    <div class="oi-r">${pill(it.status)}${reason ? `<small title="${A.esc(reason)}">${A.esc(reason)}</small>` : ''}${seq}</div>
    <div class="oi-t">${test}</div>
    <div class="oi-w num">${when ? A.esc(A.whenPT(when).replace(' PT', '')) : ''}</div>
    <div class="oi-a">${form ? `<a class="iconbtn sm" href="${A.esc(form)}" target="_blank" rel="noopener" title="Open the form" aria-label="Open the form">${A.ic('ext', 14)}</a>` : ''}
      <div class="kebab"><button class="iconbtn sm" data-o="kebab" aria-label="More actions">⋯</button></div></div></div>`;
}
function kebabMenu(it) {
  const acts = [];
  if (['manual', 'failed', 'skipped'].includes(it.status)) acts.push(['retry', A.ic('retry', 14) + 'Try again']);
  if (['manual', 'failed', 'queued'].includes(it.status)) acts.push(['sent', A.ic('check', 14) + 'Mark as sent']);
  if (['manual', 'failed', 'queued'].includes(it.status)) acts.push(['skip', A.ic('x', 14) + 'Skip']);
  if (['queued', 'manual', 'failed', 'skipped'].includes(it.status)) acts.push(['remove', A.ic('trash', 14) + 'Remove from campaign']);
  if (SENT.includes(it.status)) acts.push(['unsend', A.ic('retry', 14) + 'Mark not sent']);
  if (SENT.concat('manual').includes(it.status) && it.lead_status !== 4) acts.push(['replied', A.ic('messages', 14) + 'Mark replied (stops follow-ups)']);
  acts.push(['dnc', A.ic('shield', 14) + 'Do not contact', 'danger']);
  return `<div class="menu" role="menu">${acts.map(([a, l, cls]) => `<button role="menuitem" class="${cls || ''}" data-oact="${a}">${l}</button>`).join('')}</div>`;
}
// The campaign's lead list loads 50 at a time; the next page comes in as you scroll near the end.
let moreObs = null;
function watchMore(id) {
  moreObs?.disconnect();
  const el = A.$('#o-more'); if (!el || !('IntersectionObserver' in window)) return;
  moreObs = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { const P = cp(id); if (P.more && P.reqDone === P.req) { moreObs.disconnect(); loadItems(id, true); } } }, { rootMargin: '400px' });
  moreObs.observe(el);
}
async function loadItems(id, append = false) {
  const P = cp(id), tok = P.req = (P.req || 0) + 1;   // only the newest request's answer is used
  const f = FILTERS.find(x => x[0] === P.filter)[2];
  try {
    const r = await A.api('GET', `/api/outreach/items?campaign=${id}${f ? '&status=' + f : ''}&limit=50&offset=${append ? (P.items || []).length : 0}`);
    if (tok !== P.req) return;
    P.reqDone = tok;
    P.items = append ? [...(P.items || []), ...r.items] : r.items; P.more = r.more;
    const el = A.$('#c-items'); const c = OS.campaigns.find(x => x.id === id);
    if (el && c) { el.innerHTML = itemsHTML(c); watchMore(id); }
    if (c && A.$('#c-banner')) A.$('#c-banner').innerHTML = bannerHTML(c);
    if (P.tab === 'message' && A.$('#pv')) renderPreview(c);
  } catch (e) { if (tok === P.req) A.toast(e.message, 'alert'); } finally { if (tok === P.req) P.reqDone = tok; }
}

/** Spam-risk advice for a subject and message (shown under the editor; never blocks sending). */
/** For each signal tag in the text: how many of the campaign's leads have it, and what the rest get instead. */
function coverage(c, text) {
  const tags = signalTags(text); if (!tags.length) return [];
  const P = c ? cp(c.id) : {}, its = P.items || [], leads = its.map(leadFor), of = P.more ? `the first ${A.fmt(leads.length)}` : A.fmt(leads.length);
  return tags.map(t => {
    const n = leads.filter(l => hasTag(t.key, l)).length, miss = leads.length - n;
    const only = ['Chat tool', 'Ad platform', 'All ad platforms', 'Years in business'].includes(t.label) ? ', or add only leads that have it (Signals filters in Leads)' : '';
    const rest = t.fallback ? `get “${t.fallback}” instead` : `get nothing there. Check the sentence still reads well, add a fallback like [${t.label}|…]${only}`;
    return { level: miss || !leads.length ? 'info' : 'ok', text: leads.length ? (miss ? `${t.label} is known for ${A.fmt(n)} of ${of} leads. The other ${A.fmt(miss)} ${rest}.` : `${t.label} is known for ${P.more ? of : `all ${of}`} leads.`)
      : `${t.label}: leads without it ${rest}.` };
  });
}
/** [Sender Name]: whose first names it becomes, and a warning when a profile has none (the tag would be left out). */
function senderCheck(c, text) {
  if (!c || !usesSender(text)) return [];
  const ss = [...new Map([...sendersOf(c), ...(c.variants || []).map(v => vSender(c, v))].filter(Boolean).map(x => [x.id, x])).values()];
  if (!ss.length) return [{ level: 'warn', text: 'Sender first name needs a sender profile on this campaign. Pick one in its settings.' }];
  const blank = ss.filter(x => !String(x.first_name || '').trim());
  if (blank.length) return [{ level: 'warn', text: `${blank.map(x => x.label).join(', ')} ${blank.length === 1 ? 'has' : 'have'} no first name, so Sender first name would be left out. Add one in Sender profiles, or write a fallback like [Sender First Name|Alex].` }];
  const names = [...new Set(ss.map(x => x.first_name.trim().split(/\s+/)[0]))];
  return [{ level: 'ok', text: names.length > 1 ? `Sender first name is filled in with the first name of the profile each lead goes out as: ${names.join(', ')}.` : `Sender first name is filled in as ${names[0]}.` }];
}
function checkHTML(subject, message, c) {
  const r = checkMessage({ subject, message }).filter(x => x.level === 'warn');   // only real problems; tips stay out of the way
  r.push(...coverage(c, `${subject || ''}\n${message || ''}`));
  r.push(...senderCheck(c, `${subject || ''}\n${message || ''}`));
  if (!r.length) return '';
  return `<div class="mcheck">${r.map(x => `<div class="mc-row ${x.level}">${A.ic(x.level === 'warn' ? 'alert' : x.level === 'ok' ? 'check' : 'messages', 14)}<span>${A.esc(x.text)}</span></div>`).join('')}</div>`;
}
/* message tab */
function variantTabs(c) {
  const vs = variantsOfC(c), cur = curVar(c), multi = vs.length > 1;
  const stat = v => {
    const st = (c.vstats || {})[v.variant];
    if (st && st.sent) return `${A.fmt(st.sent)} sent · ${A.fmt(st.replied)} ${st.replied === 1 ? 'reply' : 'replies'} (${Math.round(st.replied / st.sent * 100)}%)`;
    if (multi && st && st.leads) return `${A.fmt(st.leads)} leads · not sent yet`;
    return multi ? 'Not sent yet' : 'Main message';
  };
  return `<div class="vtabs" role="tablist" aria-label="Message variants">${vs.map(v => `<button class="vtab ${v.variant === cur.variant ? 'on' : ''}" role="tab" aria-selected="${v.variant === cur.variant}" data-vtab="${v.variant}"><i>${v.variant}</i><span><b>${A.esc(vWho(c, v))}</b><small>${stat(v)}</small></span></button>`).join('')}
    ${vs.length < MAX_VARIANTS ? `<button class="vtab add" data-o="addvariant" title="Write another version of the message: leads are split evenly between all versions">${A.ic('plus', 14)}<span><b>Add variant</b><small>${multi ? `${vs.length} of ${MAX_VARIANTS}` : 'A/B test'}</small></span></button>` : ''}</div>`;
}
function messageTab(c) {
  const P = cp(c.id), v = curVar(c), isA = v.variant === 'A', multi = variantsOfC(c).length > 1;
  return `<div class="msgrid">
    <div class="card mcomp"><div class="card-h varhead"><div><h3>Message${multi ? ` ${v.variant}` : ''}</h3></div>
      <div class="st-head-r"><span class="help" id="m-save"></span>${variantsOfC(c).length < MAX_VARIANTS ? `<button class="btn ghost sm" data-o="dupvariant" title="A new variant that starts as a copy of this one">${A.ic('copy', 13)}Duplicate</button>` : ''}${isA ? '' : `<button class="iconbtn sm st-rm" data-o="rmvariant" title="Remove variant ${v.variant}" aria-label="Remove variant ${v.variant}">${A.ic('trash', 14)}</button>`}</div></div>
      ${variantTabs(c)}
      <div class="mfields">
        <div class="mrow">${isA && sendersOf(c).length > 1
          ? `<span class="mrow-l">From</span><div class="mrow-r"><span class="mfrom" title="${A.esc(sendersOf(c).map(x => x.label).join(', '))}"><b>${sendersOf(c).length} profiles</b> sharing the leads evenly</span><button class="btn ghost sm" data-ctab="settings">Change</button></div>`
          : `<label class="mrow-l" for="m-sender">From</label><div class="mrow-r"><select class="input mrow-in" id="m-sender">${isA ? '<option value="">Choose a sender profile</option>' : `<option value="">Same as the campaign${sendersOf(c).length ? ` (${A.esc(sendersOf(c).map(x => x.label).join(', '))})` : ''}</option>`}${OS.senders.map(s => `<option value="${s.id}" ${s.id === (isA ? c.sender_id : v.sender_id) ? 'selected' : ''}>${A.esc(s.label)} · ${A.esc(s.email)}</option>`).join('')}</select><button class="btn ghost sm" data-o="newsender">${A.ic('plus', 13)}New</button></div>`}</div>
        <div class="mrow"><label class="mrow-l" for="m-subj">Subject</label><input class="input mrow-in" id="m-subj" data-msave value="${A.esc(v.subject)}" maxlength="200" placeholder="${isA ? 'Quick question about [Company Name]' : A.esc(c.subject ? `Same as A: ${c.subject}` : 'Same as variant A')}"></div>
      </div>
      <textarea class="input mbody mbare" id="m-body" data-msave maxlength="5000" aria-label="Message" placeholder="Hi [Company Name] team,&#10;&#10;…&#10;&#10;Best,&#10;Your name&#10;Your company">${A.esc(v.message)}</textarea>
      <div class="mtools">${varbar('tag')}<span class="help num mcount" id="m-count">${v.message.length} characters</span></div>
      <div id="m-warn" class="mwarn">${checkHTML(v.subject || c.subject, v.message, c)}</div>
    </div>
    <div class="card pvcard"><div class="card-h"><div class="pvtitle"><h3>Preview</h3><div class="seg-c"><button class="${P.previewMode === 'text' ? 'on' : ''}" data-pvmode="text">Form text</button><button class="${P.previewMode === 'file' ? 'on' : ''}" data-pvmode="file">File</button></div></div>
      <div class="row pvnav"><button class="iconbtn sm" data-pvnav="-1" aria-label="Previous lead">${A.ic('back', 14)}</button><span id="pv-who" class="help"></span><button class="iconbtn sm" data-pvnav="1" aria-label="Next lead">${A.ic('arrow', 14)}</button></div></div>
      <div id="pv" class="card-b"></div></div></div>`;
}
/** Leads to preview a campaign's message with, each with the sender profile it goes out as (_snd), for [Sender Name]. */
function previewLeads(c) {
  const P = cp(c.id), all = P.items || [], mine = P.step > 1 || !(c.variants || []).length ? all : all.filter(i => (i.variant || 'A') === (P.variant || 'A')), its = mine.length ? mine : all;
  if (its.length) return its.slice(0, 50).map(it => ({ ...leadFor(it), _snd: itemSender(it, c) }));
  return [{ ...SAMPLE, _sample: true, _snd: P.step > 1 ? senderOf(c) : vSender(c, curVar(c)) }];
}
function renderPreview(c) {
  const P = cp(c.id), el = A.$('#pv'); if (!el) return;
  const leads = previewLeads(c); P.previewIdx = ((P.previewIdx % leads.length) + leads.length) % leads.length;
  const lead = leads[P.previewIdx];
  const subj = (A.$('#m-subj') || A.$('#st-subj'))?.value || c.subject, body = (A.$('#m-body') || A.$('#st-body'))?.value ?? c.message;
  const from = usesSender(`${subj} ${body}`) && lead._snd?.first_name ? ` · from ${lead._snd.first_name}` : '';
  A.$('#pv-who').textContent = (lead._sample ? 'Sample business' : `${cleanCompanyName(lead.name, lead)}${leads.length > 1 ? ` · ${P.previewIdx + 1}/${leads.length}` : ''}`) + from;
  const s = personalize(subj, lead, lead._snd), m = personalize(body, lead, lead._snd);
  if (P.previewMode === 'file') {
    if (fileTpl(c.file_template) === 'none') { el.innerHTML = `<div class="empty" style="padding:28px 10px"><b>Attachment is off</b>No file is sent. A form that requires one goes to your Manual queue. Turn it on in Settings.</div>`; return; }
    el.innerHTML = `<div class="pvfile" data-pages="1"><div class="pvscale"><iframe title="File preview" sandbox="allow-scripts" id="pv-frame"></iframe></div></div><p class="help" style="margin:10px 0 0">Uploaded only when a form requires a file. Image-only forms get it as an image.</p>`;
    const snd = lead._snd || senderOf(c);
    A.$('#pv-frame').srcdoc = renderPlain({ subject: s, message: m, website: snd ? engineProfile(snd).website : '' });
    scalePreview();
  } else {
    const snd = A.$('#m-body') ? vSender(c, curVar(c)) : senderOf(c);
    el.innerHTML = `<div class="pvform"><div class="mock-bar">${A.esc(domain(lead.website) || 'their-website.com')}/contact</div><div class="mock-body">
      <div class="mock-2"><div class="mock-f"><span>First name</span><div class="mock-i">${A.esc(snd?.first_name || '—')}</div></div><div class="mock-f"><span>Last name</span><div class="mock-i">${A.esc(snd?.last_name || '—')}</div></div></div>
      <div class="mock-2"><div class="mock-f"><span>Email</span><div class="mock-i">${A.esc(snd?.email || '—')}</div></div><div class="mock-f"><span>Phone</span><div class="mock-i">${A.esc(snd?.phone || '—')}</div></div></div>
      <div class="mock-f"><span>Subject</span><div class="mock-i ${s ? '' : 'empty'}">${A.esc(s || 'Subject')}</div></div>
      <div class="mock-f"><span>Message</span><div class="mock-i big pvmsg ${m ? '' : 'empty'}">${A.esc(m || 'Write the message on the left to see it here')}</div></div>
      <span class="mock-btn">Send</span></div></div>`;
  }
}
function scalePreview() {
  const box = document.querySelector('.pvfile'), sc = document.querySelector('.pvscale'); if (!box || !sc) return;
  const k = box.clientWidth / 816, h = 1056 * (+box.dataset.pages || 2); sc.style.transform = `scale(${k})`; box.style.height = (h * k) + 'px';
}
window.addEventListener('resize', () => scalePreview());
let saveT = 0, pendingSave = null;
function queueSave(c) {
  clearTimeout(saveT); A.$('#m-save').textContent = 'Saving…';
  const v = curVar(c), subject = A.$('#m-subj').value, message = A.$('#m-body').value;
  if (v.variant === 'A') pendingSave = { id: c.id, subject, message };
  else { const x = c.variants.find(y => y.variant === v.variant); x.subject = subject; x.message = message; pendingSave = { id: c.id, variants: true }; }
  saveT = setTimeout(flushSave, 700);
}
const variantsBody = c => ({ variants: (c.variants || []).map(v => ({ variant: v.variant, subject: v.subject, message: v.message, sender_id: v.sender_id })) });
async function flushSave() {
  clearTimeout(saveT);
  const ps = pendingSave; if (!ps) return; pendingSave = null;
  const c = OS.campaigns.find(x => x.id === ps.id); if (!c) return;
  try {
    const r = ps.variants ? await A.api('PUT', `/api/campaigns/${c.id}/variants`, variantsBody(c)) : await A.api('PUT', `/api/campaigns/${c.id}`, { subject: ps.subject, message: ps.message });
    upsertCampaign(r.campaign); savedMark('#m-save');
    const rd = A.$('#c-ready'); if (rd) rd.innerHTML = readyHTML(r.campaign);
    const vt = document.querySelector('.vtabs'); if (vt) vt.outerHTML = variantTabs(r.campaign);
  } catch (e) { const sv = A.$('#m-save'); if (sv) sv.innerHTML = `<span style="color:var(--bad)">${A.esc(e.message)}</span>`; else A.toast(e.message, 'alert'); }
}
function savedMark(sel) { const sv = A.$(sel); if (sv) sv.innerHTML = `<span class="okline">${A.ic('check', 12)}Saved</span>`; }
/** Variant actions: add (a copy of A to edit), remove, change the sender. */
async function variantOp(c, op, arg) {
  await flushSave();
  const P = cp(c.id), before = (c.variants || []).map(v => v.variant);
  let body;
  if (op === 'add') body = { variants: [...variantsBody(c).variants, { subject: '', message: c.message, sender_id: null }] };
  else if (op === 'dup') { const v = curVar(c); body = { variants: [...variantsBody(c).variants, { subject: v.variant === 'A' ? '' : v.subject, message: v.message, sender_id: v.variant === 'A' ? null : v.sender_id }] }; }
  else if (op === 'remove') body = { variants: variantsBody(c).variants.filter(v => v.variant !== P.variant) };
  else if (op === 'sender') {
    if (P.variant === 'A') { await saveSetting(c, { sender_id: arg }); A.$('#c-tab').innerHTML = tabHTML(curCampaign()); renderPreview(curCampaign()); return; }
    body = { variants: variantsBody(c).variants.map(v => v.variant === P.variant ? { ...v, sender_id: arg } : v) };
  }
  try {
    const r = await A.api('PUT', `/api/campaigns/${c.id}/variants`, body); upsertCampaign(r.campaign);
    if (op === 'add' || op === 'dup') P.variant = (r.campaign.variants.find(v => !before.includes(v.variant)) || {}).variant || 'A';
    if (op === 'remove') { A.toast(`Variant ${P.variant} removed. Its leads moved to the other variants.`); P.variant = 'A'; }
    refreshCampaignChrome(r.campaign); A.$('#c-tab').innerHTML = tabHTML(r.campaign); renderPreview(r.campaign);
    if (op === 'add' || op === 'dup') setTimeout(() => A.$('#m-body')?.focus(), 0);
    if (op === 'sender') savedMark('#m-save');
  } catch (e) { A.toast(e.message, 'alert'); }
}

/* sequence tab: step 1 is the campaign message; follow-ups are steps 2 and 3 */
const stepText = (c, n, variant) => { if (!n || n <= 1) { const v = (c.variants || []).find(x => x.variant === variant); return v ? { channel: 'form', subject: v.subject || c.subject, message: v.message } : { channel: 'form', subject: c.subject, message: c.message }; } const st = (c.steps || []).find(x => x.step === n); return st ? { channel: st.channel, subject: st.subject || c.subject, message: st.message, delay_days: st.delay_days } : { channel: 'form', subject: c.subject, message: c.message }; };
// Step types, in menu order. Only 'form' is sent by the robot; the rest become tasks in your Manual queue.
const CH = {
  form: { label: 'Contact form', title: 'Follow-up', icon: 'messages', body: 'Message', ph: 'Hi [Company Name] team,&#10;&#10;Just following up on my note from last week…&#10;&#10;Best,&#10;Alfred' },
  email: { label: 'Email', title: 'Email', icon: 'mail', body: 'Email', subject: true, ph: 'Hi [Company Name] team,&#10;&#10;I sent a note through your website last week…' },
  call: { label: 'Call', title: 'Call', icon: 'phone', body: 'Call script', ph: 'Hi, this is Alfred from The Bat Marketing. I sent a note through your website about…' },
  voicedrop: { label: 'Voice drop', title: 'Voice drop', icon: 'phone', body: 'Voicemail script', ph: 'Hi, this is Alfred from The Bat Marketing, following up on my note…' },
  sms: { label: 'SMS', title: 'SMS', icon: 'messages', body: 'Text message', ph: 'Hi, Alfred here from The Bat Marketing. Following up on my note about [Company Name]…' },
};
const chOf = k => CH[k] || CH.form;
const TASKS = ['call', 'email', 'sms', 'voicedrop'];
function seqBar(c) {
  const P = cp(c.id), steps = c.steps || [];
  const chip = (n, ch, day) => `<button class="seqstep ${P.step === n ? 'on' : ''}" data-seqstep="${n}" aria-pressed="${P.step === n}">
    <span class="seqic">${A.ic(chOf(ch).icon, 15)}</span>
    <span class="seqtx"><small>Step ${n} · Day ${day}</small><b>${n === 1 ? 'First message' : chOf(ch).title}</b></span></button>`;
  let day = 0;
  return `<div class="card seqbar"><div class="seqtrack">${chip(1, 'form', 0)}${steps.map(x => { day += x.delay_days; return `<span class="seqlink"><em>+${x.delay_days} day${x.delay_days === 1 ? '' : 's'}</em></span>${chip(x.step, x.channel, day)}`; }).join('')}
    ${steps.length < 2 ? `<span class="seqlink ghost"></span><button class="seqadd" data-o="addstep">${A.ic('plus', 14)}Add step</button>` : ''}</div>
    <span class="seqnote" title="Replies arrive in your inbox. Mark the lead Replied (lead details, the lead's ⋯ menu, or They replied in the Manual queue) and its remaining steps stop.">${A.ic('check', 13)}${steps.length ? 'Stops when you mark a lead Replied' : 'Follow-ups stop when you mark a lead Replied'}</span></div>`;
}
function sequenceTab(c) {
  const P = cp(c.id); P.step ||= 1;
  if (P.step > 1 && !(c.steps || []).some(x => x.step === P.step)) P.step = 1;
  return `${seqBar(c)}${P.step === 1 ? messageTab(c) : stepEditor(c, (c.steps || []).find(x => x.step === P.step))}`;
}
function stepEditor(c, st) {
  const ch = chOf(st.channel), task = st.channel !== 'form', lead = previewLeads(c)[0];
  const showSubj = st.channel === 'form' || st.channel === 'email';
  const contact = st.channel === 'email' ? `${A.ic('mail', 15)}${A.esc(lead.email || 'office@' + (domain(lead.website) || 'their-website.com'))}` : `${A.ic('phone', 15)}(512) 555-0142`;
  return `<div class="msgrid">
    <div class="card mcomp"><div class="card-h st-head"><div><h3>Step ${st.step} · ${ch.title}</h3></div><div class="st-head-r"><span class="help" id="st-save"></span><button class="iconbtn sm st-rm" data-o="rmstep" title="Remove this step" aria-label="Remove this step">${A.ic('trash', 14)}</button></div></div>
      <div class="mfields">
        <div class="mrow"><label class="mrow-l" for="st-ch">Type</label><div class="mrow-r"><select class="input mrow-in" id="st-ch">${Object.entries(CH).map(([k, v]) => `<option value="${k}" ${k === (st.channel || 'form') ? 'selected' : ''}>${v.label}${k === 'form' ? '' : ' (manual)'}</option>`).join('')}</select></div></div>
        <div class="mrow"><label class="mrow-l" for="st-delay">Wait</label><div class="mrow-r"><div class="sset-suffix"><input class="input" id="st-delay" type="number" min="1" max="30" value="${st.delay_days}"><span>business days after the last step</span></div></div></div>
        ${showSubj ? `<div class="mrow"><label class="mrow-l" for="st-subj">Subject</label><input class="input mrow-in" id="st-subj" value="${A.esc(st.subject)}" maxlength="200" placeholder="Same as step 1"></div>` : ''}
      </div>
      <textarea class="input mbody mbare${st.channel === 'sms' ? ' sms' : ''}" id="st-body" aria-label="${ch.body}" maxlength="${st.channel === 'sms' ? 480 : 5000}" placeholder="${ch.ph}">${A.esc(st.message)}</textarea>
      <div class="mtools">${varbar('tag')}
        <span class="mcount"><button class="linkbtn muted" data-o="frombook">${A.ic('playbook', 13)} Use from Playbook</button>${st.channel === 'sms' ? `<span class="help num" id="st-count">${(st.message || '').length} / 160 characters (one text)</span>` : ''}</span></div>
      ${showSubj ? `<div id="st-warn" class="mwarn">${checkHTML(st.subject || c.subject, st.message, c)}</div>` : ''}
    </div>
    ${task ? `<div class="card pvcard"><div class="card-h"><h3>How it looks in your queue</h3></div><div class="card-b"><div class="callprev"><span class="pill" style="--c:var(--info)">${ch.label}</span><b>${A.esc(cleanCompanyName(lead.name, lead))}</b><a class="callnum">${contact}</a>${st.channel === 'email' ? `<p><b>${A.esc(personalize(st.subject || c.subject, lead, lead._snd))}</b></p>` : ''}<p>${A.esc(personalize(st.message || 'Your text appears here.', lead, lead._snd))}</p><div class="row" style="gap:6px">${st.channel === 'call' ? '<span class="btn sm">Talked</span><span class="btn sm">Voicemail</span><span class="btn sm">No answer</span>' : `<span class="btn sm">${st.channel === 'email' ? 'Mark sent' : st.channel === 'sms' ? 'Mark texted' : 'Mark dropped'}</span>`}<span class="btn sm">They replied</span></div></div></div></div>`
      : `<div class="card pvcard"><div class="card-h"><div class="seg-c"><button class="${cp(c.id).previewMode === 'text' ? 'on' : ''}" data-pvmode="text">Form text</button><button class="${cp(c.id).previewMode === 'file' ? 'on' : ''}" data-pvmode="file">File</button></div>
      <div class="row pvnav"><button class="iconbtn sm" data-pvnav="-1" aria-label="Previous lead">${A.ic('back', 14)}</button><span id="pv-who" class="help"></span><button class="iconbtn sm" data-pvnav="1" aria-label="Next lead">${A.ic('arrow', 14)}</button></div></div><div id="pv" class="card-b"></div></div>`}
  </div>`;
}
let stT = 0, stPendingC = null;
function flushSteps() { if (stT) { clearTimeout(stT); stT = 0; if (stPendingC) saveSteps(stPendingC); } }
function queueSteps(c, immediate) {
  stPendingC = c;
  const P = cp(c.id), st = (c.steps || []).find(x => x.step === P.step);
  if (st && A.$('#st-body')) { st.message = A.$('#st-body').value; if (A.$('#st-subj')) st.subject = A.$('#st-subj').value; st.delay_days = Math.max(1, Math.min(30, +A.$('#st-delay').value || 3)); }
  const sv = A.$('#st-save'); if (sv) sv.textContent = 'Saving…';
  clearTimeout(stT); stT = setTimeout(() => { stT = 0; saveSteps(c); }, immediate ? 0 : 700);
}
async function saveSteps(c) {
  try { const r = await A.api('PUT', `/api/campaigns/${c.id}/steps`, { steps: (c.steps || []).map(x => ({ channel: x.channel, delay_days: x.delay_days, subject: x.subject, message: x.message })) }); upsertCampaign(r.campaign); const sv = A.$('#st-save'); if (sv) sv.innerHTML = `<span class="okline">${A.ic('check', 12)}Saved</span>`; const bar = document.querySelector('.seqbar'); if (bar) bar.outerHTML = seqBar(r.campaign); }
  catch (e) { const sv = A.$('#st-save'); if (sv) sv.innerHTML = `<span style="color:var(--bad)">${A.esc(e.message)}</span>`; else A.toast(e.message, 'alert'); }
}
async function playbookPicker(c) {
  if (!NT.loaded) await loadNotes();
  A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal" data-stop role="dialog" aria-label="Use from Playbook">
    <div class="card-h"><div><h2>Use from Playbook</h2><p>Copies the note's subject and message into this step.</p></div><button class="btn ghost sm" data-act="close" aria-label="Close">${A.ic('x')}</button></div>
    <div class="card-b" style="display:flex;flex-direction:column;gap:8px;max-height:60vh;overflow-y:auto">${noteOnly().length ? noteOnly().map(n => noteVars(n).map((v, i, all) => `<button class="opt sm pbpick" data-pbnote="${n.id}" data-pbvar="${i}"><div style="text-align:left"><b>${A.esc(n.title || 'Untitled')}${all.length > 1 ? ` · variation ${vLetter(i)}` : ''}</b><span>${folderOf(n) ? `${A.esc(noteLabel(folderOf(n)))} · ` : ''}${A.esc((v.subject || v.body || '').replace(/\s+/g, ' ').slice(0, 90))}</span></div></button>`).join('')).join('') : '<p class="help" style="margin:0">Your Playbook is empty. Write notes there first.</p>'}</div></div></div>`;
}

/* settings tab */
// The file for forms that require one: a plain document (no branding, just the message), or none.
const FILE_OPTS = [['plain', 'Plain document', 'The subject, your message for that business, and your website at the bottom. No logo, colors or offer.'],
  ['none', 'Off', 'No file is sent. A form that requires one goes to your Manual queue instead.']];
const fileTpl = t => (FILE_OPTS.some(x => x[0] === t) ? t : 'plain');
function fileOpts(cur) {
  cur = fileTpl(cur);
  return `<div class="field"><div class="acseg" role="radiogroup" aria-label="Attachment">${FILE_OPTS.map(([v, l]) => `<label class="${cur === v ? 'on' : ''}"><input type="radio" name="ftpl" value="${v}" ${cur === v ? 'checked' : ''}>${l}</label>`).join('')}</div>
    <span class="help" id="ftpl-help">${FILE_OPTS.find(x => x[0] === cur)[2]}</span></div>
    ${cur === 'none' ? '' : `<div><button class="btn sm" data-o="previewfile">${A.ic('copy', 13)}Preview the file</button></div>`}`;
}
function settingsTab(c) {
  const hours = (sel, from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i).map(h => `<option value="${h}" ${h === sel ? 'selected' : ''}>${hourLbl(h)}</option>`).join('');
  const auto = c.mode !== 'manual', ids = campSenderIds(c), nProf = ids.filter(id => OS.senders.some(s => s.id === id)).length;
  // One card per subject, with a short list of the sections beside them to jump to (it sits on top on narrow screens).
  const card = (id, icon, title, desc, body, cls = '') => `<section class="card scard ${cls}" id="ss-${id}"><div class="scard-h"><span class="scard-ic">${A.ic(icon, 16)}</span><h3>${title}</h3></div><div class="scard-b">${body}</div></section>`;
  const secs = [['basics', 'Basics'], ['senders', 'Sender profiles'], ['sending', 'Sending'], ...(auto ? [['schedule', 'Schedule']] : []), ['file', 'Attachment'], ['manage', 'Manage']];
  return `<div class="sset2">
    <nav class="snav" aria-label="Settings sections">${secs.map(([k, l], i) => `<button type="button" class="${i ? '' : 'on'}" data-sjump="${k}">${l}</button>`).join('')}
      <div class="snav-save"><span class="help">${locked(c) ? 'Pause to make changes' : 'Changes save automatically'}</span><span class="help" id="s-save"></span></div></nav>
    <div class="sstack">
    ${locked(c) ? `<div class="jbanner idle">${A.ic('shield', 16)}<div><b>This campaign is running, so its settings are locked</b><span>Pause it, make your changes, then resume. New settings apply as soon as you resume.</span></div><button class="btn sm primary" data-o="pause">Pause to edit</button></div>` : ''}
    <div class="sset-lock ${locked(c) ? 'on' : ''}" ${locked(c) ? 'inert' : ''}>
    ${card('basics', 'edit', 'Basics', 'What you call this campaign. Only you see the name.', `
      <div class="field"><label for="s-name">Campaign name</label><input class="input" id="s-name" data-ssave="name" value="${A.esc(c.name)}" maxlength="80"></div>`)}
    ${card('senders', 'senders', 'Sender profiles', `Who the forms come from. ${nProf > 1 ? `Leads are split evenly between the ${nProf} profiles you pick.` : 'Pick more than one to share the leads between them.'}`, `
      <div id="set-who">${senderPicker(ids, 'settings', cp(c.id).biz)}</div>`)}
    ${card('sending', 'campaigns', 'Sending', auto ? 'How forms go out and how many a day.' : 'How forms go out.', `
      <div class="field"><span class="flabel">How it sends</span>${modeOpts(c.mode || 'auto', 'smode')}</div>
      ${auto ? `<div class="field"><label>Pace${paceTip(c)}</label>${paceOpts(c.pace)}</div>
      <div class="field"><label>Daily limit</label>${limitPick('settings', ids, c.daily_limit)}</div>` : ''}`)}
    ${auto ? card('schedule', 'clock', 'Schedule', 'Pacific time. Daily limits reset at midnight.', `
      <div class="sgrid">
        <div class="field"><label>Sending hours <span class="flabel-x">Pacific time</span></label><div class="sset-inline"><select class="input" data-ssave="window_start" aria-label="From">${hours(c.window_start, 0, 23)}</select><span class="help">to</span><select class="input" data-ssave="window_end" aria-label="Until">${hours(c.window_end, 1, 24)}</select></div></div>
        <div class="field"><label>Sending days</label><div class="days" role="group">${[1, 2, 3, 4, 5, 6, 0].map(d => `<button class="${c.weekdays.includes(String(d)) ? 'on' : ''}" data-day="${d}" aria-pressed="${c.weekdays.includes(String(d))}">${DAYS[d]}</button>`).join('')}</div></div>
      </div>`) : ''}
    ${card('file', 'folder', 'Attachment', 'Only for forms that require a file. Forms that don’t ask for one never get it.', fileOpts(c.file_template))}
    </div>
    ${card('manage', 'dots', 'Manage', 'Copy or remove this campaign.', `
      <div class="srow"><div><b>Duplicate campaign</b><span>A new draft with the same message, follow-ups, variants, sender profiles and schedule.</span></div><button class="btn" data-o="dupcamp">${A.ic('copy', 14)}Duplicate</button></div>
      <div class="srow sset-danger"><div><b>Delete campaign</b><span>Removes the campaign and its results. This can’t be undone.</span></div><button class="btn danger-out" data-o="delcamp">${A.ic('trash', 14)}Delete</button></div>`)}
    </div></div>`;
}
async function saveSetting(c, patch) {
  const sv = A.$('#s-save'); if (sv) sv.textContent = 'Saving…';
  try { const r = await A.api('PUT', `/api/campaigns/${c.id}`, patch); upsertCampaign(r.campaign); refreshCampaignChrome(r.campaign); const pt = A.$('#pace-tip'); if (pt) pt.outerHTML = paceTip(r.campaign); loadToday(c.id); const s2 = A.$('#s-save'); if (s2) s2.innerHTML = `<span class="okline">${A.ic('check', 12)}Saved</span>`; }
  catch (e) { const s2 = A.$('#s-save'); if (s2) s2.innerHTML = `<span style="color:var(--bad)">${A.esc(e.message)}</span>`; }
}
function refreshCampaignChrome(c) {
  const set = (sel, html) => { const el = A.$(sel); if (el) el.innerHTML = html; };
  set('#c-actions', actionsHTML(c)); set('#c-banner', bannerHTML(c)); set('#c-over', overviewHTML(c)); set('#c-ready', readyHTML(c));
  const meta = document.querySelector('.chead .meta'); if (meta) meta.innerHTML = cmeta(c);
  const h = document.querySelector('.chead h1'); if (h) h.textContent = c.name;
  document.querySelectorAll('.ctabs [data-ctab="leads"] .n').forEach(n => { n.textContent = A.fmt(c.counts.total); });
  const fl = document.querySelector('.ofilters .tabs');
  if (fl) { const n = c.counts, cnt = { all: n.total, queued: n.queued + n.sending, sent: contacted(c), noconf: n.submitted, manual: n.manual, failed: n.failed, skipped: n.skipped }; fl.querySelectorAll('[data-ofilter]').forEach(b => { b.querySelector('.n').textContent = A.fmt(cnt[b.dataset.ofilter]); }); }
}

/* polling while a run is active */
async function refreshCampaign(id, { items = true } = {}) {
  // Results per variant read every lead of the campaign: at most every 10 minutes and after a run, never on each refresh.
  const P = cp(id), full = !(P.vsAt > Date.now() - 6e5);
  const r = await A.api('GET', `/api/campaigns/${id}${full ? '' : '?lite=1'}`); const c = r.campaign; upsertCampaign(c); if (full) P.vsAt = Date.now();
  const was = P.prevJob;
  P.prevJob = c.job ? { id: c.job.id, status: c.job.status, done: c.job.done } : null;
  if (A.currentView() !== 'campaign' || +A.currentArg() !== id) return c;
  refreshCampaignChrome(c);
  const changed = !was || !P.prevJob || was.done !== P.prevJob.done || was.status !== P.prevJob.status;
  if (items && changed && P.tab === 'leads') loadItems(id);
  if (was && jobActive(was) && c.job && !jobActive(c.job)) {
    P.vsAt = 0; stopPoll(); loadItems(id); loadBatches(id); A.sync(); loadOutreach(); loadToday(id);
    A.toast(c.job.status === 'failed' ? 'The run failed. See the banner for details.' : c.job.mode === 'test' ? 'Test run finished. Nothing was sent.' : `Run finished: ${contacted(c)} sent in total`, c.job.status === 'failed' ? 'alert' : 'check');
  }
  // Today's numbers follow the sends: read them again when the count moves (at most once a minute).
  if (c.today !== P.prevToday && Date.now() - (P.todayAt || 0) > 60e3) { P.prevToday = c.today; P.todayAt = Date.now(); loadToday(id); }
  // Every 8 seconds while a run sends; every 30 while an automatic campaign is live between runs, so a new run (one every
  // 10 minutes when sends are spread through the day) shows without reloading. No polling while the tab is in the background.
  const every = jobActive(c.job) ? 8000 : c.status === 'active' && (c.mode || 'auto') !== 'manual' ? 30000 : 0;
  if (every !== P.pollEvery) { stopPoll(); P.pollEvery = 0; }
  if (every && !pollT) { P.pollEvery = every; pollT = setInterval(() => { if (!document.hidden) refreshCampaign(id).catch(() => {}); }, every); }
  return c;
}
function mountCampaign(arg) {
  const id = +arg, c = OS.campaigns.find(x => x.id === id); if (!c) return;
  // Show what's already loaded straight away and refresh quietly: coming back to a campaign shouldn't flash or reset.
  const P = cp(id); P.prevJob = c.job ? { id: c.job.id, status: c.job.status, done: c.job.done } : null;
  { const P = cp(id); if (!(P.req && P.reqDone !== P.req)) loadItems(id); }   // the list may already be loading from the first render
  if (P.tab === 'message') renderPreview(c);
  // Batch counts cost one row read per lead, so they're kept for 10 minutes and reloaded after a change or a finished run.
  if (c.counts.total && !(P.batchesAt > Date.now() - 6e5)) loadBatches(id);
  refreshCampaign(id, { items: false }).catch(() => {});
  loadToday(id);
}

/* ------------------------------------------------------------------ add leads (from Leads, or from the campaign page) */
// Each add makes a batch. From the campaign page you pick where the leads come from (a search, a list, or what's selected
// on the Leads page) and how many; from the Leads page you pick the campaign. Either way you choose when the batch sends.
const AC = { ids: [], cid: null, includeContacted: false, summary: null, fixed: false, src: null, limitOn: false, limit: 200, when: 'now', date: '', time: '', name: '', pre: null };
/** Searches and lists that hold leads, newest first, with how many each has (read from the leads already in the browser). */
function leadSources() {
  const n = new Map(), bump = k => n.set(k, (n.get(k) || 0) + 1);
  for (const L of A.ST.leads) { bump(L.search_id); const ls = A.ST.leadLists.get(L.id); if (ls) for (const id of ls) bump('l' + id); }
  const sel = A.selection ? A.selection().length : 0;
  return [
    ...(sel ? [{ v: 'sel', name: 'Selected on the Leads page', n: sel }] : []),
    ...A.ST.lists.filter(l => n.get('l' + l.id)).map(l => ({ v: 'l' + l.id, name: l.name, n: n.get('l' + l.id), kind: 'List' })),
    ...[...n.keys()].filter(k => typeof k === 'number').sort((a, z) => z - a).map(id => ({ v: id, name: A.ST.searches.find(x => x.id === id)?.name || A.ST.hiddenNames?.[id] || `Search #${id}`, n: n.get(id), kind: 'Search' })),
  ];
}
/** The leads of a source, minus the ones a campaign can't take anyway (counted here, so the server reads fewer rows).
 *  Contacted leads go to the server: it knows whether this business or another of yours contacted them. */
function sourceLeads(v) {
  const all = v === 'sel' ? A.selection().map(id => A.ST.byId.get(id)).filter(Boolean)
    : typeof v === 'string' && v[0] === 'l' ? A.ST.leads.filter(L => A.ST.leadLists.get(L.id)?.has(+v.slice(1)))
    : A.ST.leads.filter(L => L.search_id === v);
  const pre = { dnc: 0, noWebsite: 0, contacted: 0 }, ids = [];
  for (const L of all) { if (L.status === 3) pre.dnc++; else if (!AC.includeContacted && L.status === 4) pre.contacted++; else if (!L.website) pre.noWebsite++; else ids.push(L.id); }
  return { ids, pre };
}
function pickSource(v) {
  const src = leadSources().find(x => String(x.v) === String(v)); AC.src = src ? src.v : null;
  const r = AC.src != null ? sourceLeads(AC.src) : { ids: [], pre: null };
  AC.ids = r.ids; AC.pre = r.pre; AC.name = src && src.v !== 'sel' ? src.name : '';
}
export function addToCampaign(ids) {
  Object.assign(AC, { ids, summary: null, includeContacted: false, fixed: false, src: 'sel', pre: null, limitOn: false, when: 'now', name: '' });
  if (!OS.loaded) { loadOutreach().then(() => addToCampaign(ids)); return; }
  const live = OS.campaigns.filter(c => c.status !== 'archived');
  AC.cid = live.find(c => c.id === AC.cid)?.id ?? live[0]?.id ?? null;
  acModal();
  if (AC.cid) acSummary();
}
/** "Add leads" on a campaign page: stays on the page. */
function addLeadsFor(c) {
  Object.assign(AC, { cid: c.id, fixed: true, summary: null, includeContacted: false, limitOn: false, when: 'now' });
  const srcs = leadSources();
  pickSource(srcs[0]?.v ?? null);
  acModal();
  if (AC.ids.length) acSummary();
}
function acSumHTML() {
  let s = AC.summary; const c = OS.campaigns.find(x => x.id === AC.cid);
  if (!AC.cid || (AC.fixed && !AC.ids.length && !(AC.pre && (AC.pre.dnc + AC.pre.noWebsite + AC.pre.contacted)))) return '';
  if (!s) return `<span class="spin"></span> Checking these leads…`;
  s = capped(s);
  const skipped = { ...s.skipped }; if (AC.pre) for (const k in AC.pre) skipped[k] += AC.pre[k];
  const sk = Object.entries({ already: 'already in this campaign', contacted: 'already contacted by this business', dnc: 'do not contact', noWebsite: 'no website' }).filter(([k]) => skipped[k]).map(([k, l]) => `${A.fmt(skipped[k])} ${l}`);
  return `${s.mode === 'manual' ? `<div class="acline man"><b class="num">${A.fmt(s.manual)}</b> go to your Manual queue for you to send (manual campaign)</div>` : `${s.add ? `<div class="acline ok"><b class="num">${A.fmt(s.add)}</b> sent by the robot through their contact form</div>` : ''}
    ${s.manual ? `<div class="acline man"><b class="num">${A.fmt(s.manual)}</b> go to the Manual queue for your team: ${Object.entries({ captcha: 'CAPTCHA', noForm: 'no contact form found', profile: 'directory or social page instead of a website' }).filter(([k]) => s.why?.[k]).map(([k, l]) => `${A.fmt(s.why[k])} ${l}`).join(', ') || 'their form has a CAPTCHA'}</div>` : ''}`}
    ${s.limited ? `<div class="acline skip"><b class="num">${A.fmt(s.limited)}</b> more aren’t added. Leads with a contact form the robot can fill come first.</div>` : ''}
    ${sk.length ? `<div class="acline skip"><b class="num">${A.fmt(Object.values(skipped).reduce((a, b) => a + b, 0))}</b> skipped: ${sk.join(', ')}</div>` : ''}
    ${skipped.contacted || AC.includeContacted ? `<label class="ck"><input type="checkbox" id="ac-inc" ${AC.includeContacted ? 'checked' : ''}> Include leads this business already contacted</label>` : ''}`;
}
/** The dry run is asked once per set of leads; "Only N" is applied here the way the server applies it (open forms first). */
function capped(s) {
  if (!s || !AC.limitOn) return s;
  const add = Math.min(s.add, AC.limit), manual = Math.min(s.manual, AC.limit - add);
  return { ...s, add, manual, limited: s.add + s.manual - add - manual, why: manual === s.manual ? s.why : {} };
}
function acGoLabel() { const s = capped(AC.summary), total = s ? s.add + s.manual : 0; return s ? `Add ${A.fmt(total)} lead${total === 1 ? '' : 's'}` : 'Add leads'; }
function acModal() {
  const live = OS.campaigns.filter(c => c.status !== 'archived'), c = OS.campaigns.find(x => x.id === AC.cid);
  const srcs = AC.fixed ? leadSources() : [];
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
  if (!AC.date) AC.date = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date(Date.now() + 864e5));
  if (!AC.time) AC.time = `${String(c?.window_start ?? 8).padStart(2, '0')}:00`;
  const n = AC.ids.length;
  const seg = (name, items, cur) => `<div class="acseg" role="radiogroup">${items.map(([v, l]) => `<label class="${cur === v ? 'on' : ''}"><input type="radio" name="${name}" value="${v}" ${cur === v ? 'checked' : ''}>${l}</label>`).join('')}</div>`;
  // Each campaign as a card: its state, and what it still needs before it can send.
  const card = x => {
    const needs = !String(x.message || '').trim() ? 'No message yet' : x.status === 'draft' ? 'Not started' : x.status === 'paused' ? 'Paused' : '';
    return `<label class="acc ${AC.cid === x.id ? 'on' : ''}"><input type="radio" name="accamp" value="${x.id}" ${AC.cid === x.id ? 'checked' : ''}>
      <span class="acc-dot" style="--c:${CSTATUS[x.status][1]}"></span>
      <span class="acc-t"><b>${A.esc(x.name)}</b><small>${CSTATUS[x.status][0]}${x.mode === 'manual' ? ' · Manual' : ''} · ${A.fmt(x.counts.total)} lead${x.counts.total === 1 ? '' : 's'} · ${A.fmt(contacted(x))} sent${needs && needs !== 'Not started' && needs !== 'Paused' ? ` · <em>${needs}</em>` : ''}</small></span>
      <span class="acc-ck">${A.ic('check', 13)}</span></label>`;
  };
  // What "with the campaign" means right now, in plain words.
  const withTxt = !c ? '' : c.status === 'active' ? (scheduled(c) ? `When the campaign starts, ${fmtWhen(c.start_at)}.` : 'Right away, within the campaign’s sending hours and daily limits.') : c.status === 'paused' ? 'When you resume the campaign.' : 'As soon as you start the campaign.';
  const whenHelp = AC.when === 'later' ? 'Not before this time, even if the campaign is already sending.' : AC.when === 'hold' ? 'They wait in the campaign until you release them on its page (Leads tab).' : withTxt;
  const note = !c ? '' : !String(c.message || '').trim() ? `<div class="acnote warn">${A.ic('alert', 14)}<span><b>${A.esc(c.name)}</b> has no message yet. Add the leads now, then write the message and start it.</span></div>`
    : c.status === 'draft' ? `<div class="acnote">${A.ic('clock', 14)}<span>This campaign hasn’t started. Nothing is sent until you press <b>Start</b> on its page.</span></div>`
    : c.status === 'paused' ? `<div class="acnote">${A.ic('clock', 14)}<span>This campaign is paused. Nothing is sent until you resume it.</span></div>` : '';
  A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal acm" data-stop role="dialog" aria-label="Add to campaign">
    <div class="card-h"><div><h2>${AC.fixed ? `Add leads to “${A.esc(c?.name || 'campaign')}”` : `Add ${A.fmt(n)} lead${n === 1 ? '' : 's'} to a campaign`}</h2></div><button class="btn ghost sm" data-act="close" aria-label="Close">${A.ic('x')}</button></div>
    <div class="card-b acm-b">
      ${AC.fixed ? (srcs.length ? `<section class="acm-sec"><span class="flabel">Leads from</span><select class="input" id="ac-src">${srcs.map(x => `<option value="${A.esc(String(x.v))}" ${String(x.v) === String(AC.src) ? 'selected' : ''}>${x.kind ? `${x.kind}: ` : ''}${A.esc(x.name)} · ${A.fmt(x.n)} lead${x.n === 1 ? '' : 's'}</option>`).join('')}</select><span class="help">Or select leads on the <a href="#leads" data-act="close">Leads page</a>, then come back here.</span></section>`
        : `<p style="margin:0;color:var(--muted)">No leads yet. Run a search on the Find leads page first.</p>`)
      : `<section class="acm-sec"><div class="acm-head"><span class="flabel">Campaign</span><button type="button" class="btn sm" data-o="acnew">${A.ic('plus', 13)}New campaign</button></div>
          ${live.length ? `<div class="acpick">${live.map(card).join('')}</div>` : `<button type="button" class="acc acc-new" data-o="acnew"><span class="acc-plus">${A.ic('plus', 14)}</span><span class="acc-t"><b>Create your first campaign</b><small>Name it and pick who it’s from. You write the message after.</small></span></button>`}</section>`}
      ${note}
      ${AC.cid && (!AC.fixed || srcs.length) ? `
      ${n > 1 || AC.fixed ? `<section class="acm-sec"><span class="flabel">How many</span><div class="acm-row">${seg('aclim', [['all', `All ${n ? A.fmt(n) : ''}`.trim()], ['some', 'Only some']], AC.limitOn ? 'some' : 'all')}
        ${AC.limitOn ? `<label class="acm-n"><input class="input num" id="ac-limit" type="number" min="1" max="20000" value="${AC.limit}" aria-label="How many leads"><span>leads</span></label>` : ''}</div>
        ${AC.limitOn ? '<span class="help">Leads with a form the robot can fill go first.</span>' : ''}</section>` : ''}
      ${c && c.mode !== 'manual' ? `<section class="acm-sec"><span class="flabel">When they go out</span>${seg('acwhen', [['now', 'With the campaign'], ['later', 'From a date'], ['hold', 'Hold']], AC.when)}
        ${AC.when === 'later' ? `<div class="st-pick"><input class="input" type="date" id="ac-date" min="${today}" value="${AC.date}" aria-label="Start date"><select class="input" id="ac-time" aria-label="Start time">${timeOpts(AC.time)}</select><span class="st-tz">Los Angeles time</span></div>` : ''}
        <span class="help">${whenHelp}</span></section>` : ''}
      <div class="acsum" id="ac-sum">${acSumHTML()}</div>` : ''}
      <div class="help" id="ac-err" style="color:var(--bad)"></div></div>
    <div class="card-h" style="border-top:1px solid var(--line);border-bottom:0;justify-content:flex-end"><button class="btn" data-act="close">Cancel</button><button class="btn primary" data-o="acgo" ${capped(AC.summary) && capped(AC.summary).add + capped(AC.summary).manual ? '' : 'disabled'}>${acGoLabel()}</button></div></div></div>`;
}
const timeOpts = sel => { const out = []; for (let h = 0; h < 24; h++) for (const m of [0, 30]) { const t = `${String(h).padStart(2, '0')}:${m ? '30' : '00'}`; out.push(`<option value="${t}" ${t === sel ? 'selected' : ''}>${h % 12 || 12}:${m ? '30' : '00'} ${h < 12 ? 'AM' : 'PM'}</option>`); } return out.join(''); };
function acRefreshSum() {
  const el = A.$('#ac-sum'); if (el) el.innerHTML = acSumHTML();
  const s = capped(AC.summary), go = document.querySelector('[data-o="acgo"]'); if (go) { go.disabled = !(s && s.add + s.manual); go.textContent = acGoLabel(); }
}
let acReq = 0;
async function acSummary() {
  const me = ++acReq; AC.summary = null;
  if (!document.querySelector('[aria-label="Add to campaign"]')) acModal(); else acRefreshSum();
  if (!AC.ids.length) { if (AC.pre) AC.summary = { add: 0, manual: 0, why: {}, mode: OS.campaigns.find(x => x.id === AC.cid)?.mode || 'auto', skipped: { already: 0, dnc: 0, contacted: 0, noWebsite: 0 }, limited: 0 }; acRefreshSum(); return; }
  try {
    const r = await A.api('POST', `/api/campaigns/${AC.cid}/leads`, { ids: AC.ids, dry: true, includeContacted: AC.includeContacted });
    if (me === acReq) AC.summary = r;
  } catch (e) { A.toast(e.message, 'alert'); }
  if (me === acReq) acRefreshSum();
}
async function acGo() {
  const btn = document.querySelector('[data-o="acgo"]'); btn.disabled = true;
  let batch = { name: AC.name.trim(), when: AC.when };   // named after where the leads came from
  if (AC.when === 'later') { batch.start_at = ptToMs(AC.date, AC.time); if (!batch.start_at || batch.start_at < Date.now()) { A.$('#ac-err').textContent = 'Pick a date and time in the future.'; btn.disabled = false; return; } }
  try {
    const r = await A.api('POST', `/api/campaigns/${AC.cid}/leads`, { ids: AC.ids, includeContacted: AC.includeContacted, limit: AC.limitOn ? AC.limit : null, batch });
    A.closeOverlay(); if (AC.src === 'sel') A.clearSelection(); A.sync(); await loadOutreach();
    const c = OS.campaigns.find(x => x.id === AC.cid);
    A.toast(`${A.fmt(r.add + r.manual)} leads added to ${c?.name || 'the campaign'}${AC.when === 'hold' ? ', on hold' : AC.when === 'later' ? `, starting ${fmtWhen(batch.start_at)}` : ''}`);
    if (AC.fixed && curCampaign()?.id === AC.cid) { const P = cp(AC.cid); P.items = null; A.render(); loadBatches(AC.cid); }
    else showOpenLink(AC.cid);
  } catch (e) { A.$('#ac-err').textContent = e.message; btn.disabled = false; }
}
const fmtWhen = t => `${new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(t))} PT`;

/* ------------------------------------------------------------------ batches on the campaign page */
async function loadBatches(id) {
  try { const r = await A.api('GET', `/api/campaigns/${id}/batches`); cp(id).batches = r.batches; cp(id).batchesAt = Date.now(); } catch { return; }
  const c = curCampaign(); if (c && c.id === id && A.$('#c-batches')) A.$('#c-batches').innerHTML = batchesHTML(c);
}
const bSent = n => (n.sent || 0) + (n.submitted || 0) + (n.sent_manual || 0);
const bWaiting = n => (n.queued || 0) + (n.sending || 0);
function batchState(c, bt) {
  const n = bt.counts, waiting = bWaiting(n);
  if (c.mode === 'manual') return ['In your Manual queue', 'var(--manual)'];
  if (!waiting) return [bSent(n) ? 'Done' : 'Nothing waiting', 'var(--ok)'];
  if (bt.held) return ['On hold', 'var(--idle)'];
  if (bt.start_at && bt.start_at > Date.now()) return [`Starts ${fmtWhen(bt.start_at)}`, 'var(--info)'];
  return c.status === 'active' ? ['Sending', 'var(--ok)'] : ['Ready', 'var(--idle)'];
}
/** Leads on hold or starting on a later date. Leads that go out with the campaign need no card of their own. */
function batchesHTML(c) {
  const P = cp(c.id), now = Date.now();
  const bs = (P.batches || []).filter(bt => c.mode !== 'manual' && bWaiting(bt.counts) && (bt.held || (bt.start_at && bt.start_at > now)));
  if (!bs.length) return '';
  const row = bt => {
    const n = bt.counts, waiting = bWaiting(n), [st, col] = batchState(c, bt), left = Object.values(n).reduce((a, b) => a + b, 0) - bSent(n);
    const menu = P.btMenu === bt.id ? `<div class="menu" role="menu"><button role="menuitem" data-o="btsched" data-bid="${bt.id}">${bt.held ? 'Start on a date' : 'Change the date'}</button>${bt.held ? '' : `<button role="menuitem" data-o="bthold" data-bid="${bt.id}">Hold</button>`}${left ? `<button role="menuitem" class="danger" data-o="btremove" data-bid="${bt.id}">${A.ic('trash', 14)}Remove these leads</button>` : ''}</div>` : '';
    return `<div class="btrow"><div class="bt-main"><b>${A.fmt(waiting)} lead${waiting === 1 ? '' : 's'}</b><span class="help">${A.esc(bt.name)} · added ${new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric' }).format(new Date(bt.created_at))}</span></div>
      <span class="pill" style="--c:${col}">${st}</span><div class="bt-acts"><button class="btn sm" data-o="btstart" data-bid="${bt.id}">${A.ic('play', 12)}Start now</button><div class="kebab"><button class="iconbtn sm" data-o="btmenu" data-bid="${bt.id}" aria-label="More actions" aria-haspopup="menu">⋯</button>${menu}</div></div></div>`;
  };
  return `<div class="card btcard"><div class="card-h"><div><h3>Waiting to start</h3><p class="help" style="margin:2px 0 0">Leads you added on hold or for a later date. Everything else goes out with the campaign.</p></div></div>${bs.map(row).join('')}</div>`;
}
async function batchOp(c, bid, payload, msg) {
  try { const r = await A.api('PUT', `/api/campaigns/${c.id}/batches/${bid}`, payload), P = cp(c.id); P.batches = (P.batches || []).map(x => x.id === r.batch.id ? { ...r.batch, counts: x.counts } : x); P.btMenu = null; A.$('#c-batches').innerHTML = batchesHTML(c); if (msg) A.toast(msg); return true; }
  catch (e) { A.toast(e.message, 'alert'); return false; }
}
function batchSchedModal(c, bt) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
  const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date(Date.now() + 864e5));
  A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal" data-stop role="dialog" aria-label="Schedule batch" style="width:min(460px,100%)">
    <div class="card-h"><div><h2>Start “${A.esc(bt.name)}” later</h2><p>Nothing in this batch goes out before this time. The campaign’s hours and daily limit still apply.</p></div><button class="btn ghost sm" data-act="close" aria-label="Close">${A.ic('x')}</button></div>
    <div class="card-b"><div class="st-pick"><input class="input" type="date" id="bs-date" min="${today}" value="${tomorrow}" aria-label="Start date"><select class="input" id="bs-time" aria-label="Start time">${timeOpts(`${String(c.window_start).padStart(2, '0')}:00`)}</select><span class="st-tz">Los Angeles time</span></div><div class="help" id="bs-err" style="color:var(--bad)"></div></div>
    <div class="card-h" style="border-top:1px solid var(--line);border-bottom:0;justify-content:flex-end"><button class="btn" data-act="close">Cancel</button><button class="btn primary" data-o="btschedok" data-bid="${bt.id}">Schedule</button></div></div></div>`;
}
function batchRenameModal(bt) {
  A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal" data-stop role="dialog" aria-label="Rename batch" style="width:min(420px,100%)">
    <div class="card-h"><div><h2>Rename batch</h2></div><button class="btn ghost sm" data-act="close" aria-label="Close">${A.ic('x')}</button></div>
    <div class="card-b"><input class="input big" id="br-name" maxlength="80" value="${A.esc(bt.name)}" aria-label="Batch name"></div>
    <div class="card-h" style="border-top:1px solid var(--line);border-bottom:0;justify-content:flex-end"><button class="btn" data-act="close">Cancel</button><button class="btn primary" data-o="btrenameok" data-bid="${bt.id}">Save</button></div></div></div>`;
  setTimeout(() => A.$('#br-name')?.select(), 0);
}
function batchRemoveModal(bt) {
  const n = bt.counts, left = Object.values(n).reduce((a, b) => a + b, 0) - bSent(n) - (n.sending || 0);
  A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal" data-stop role="dialog" aria-label="Remove batch" style="width:min(460px,100%)">
    <div class="card-h"><div><h2>Remove ${A.fmt(left)} unsent lead${left === 1 ? '' : 's'}?</h2><p>They leave “${A.esc(bt.name)}” and go back to New, unless another campaign has them. Leads already contacted and their follow-ups stay.</p></div></div>
    <div class="card-h" style="border-top:1px solid var(--line);border-bottom:0;justify-content:flex-end"><button class="btn" data-act="close">Cancel</button><button class="btn primary danger-btn" data-o="btremoveok" data-bid="${bt.id}">${A.ic('trash', 14)}Remove</button></div></div></div>`;
}

/* ------------------------------------------------------------------ duplicate a campaign */
function duplicateModal(c) {
  A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal" data-stop role="dialog" aria-label="Duplicate campaign" style="width:min(460px,100%)">
    <div class="card-h"><div><h2>Duplicate “${A.esc(c.name)}”</h2><p>A new draft with the same message, follow-ups, variants, sender profiles and schedule. Leads and results aren’t copied.</p></div><button class="btn ghost sm" data-act="close" aria-label="Close">${A.ic('x')}</button></div>
    <div class="card-b"><div class="field"><label for="dp-name">Name</label><input class="input big" id="dp-name" maxlength="80" value="${A.esc(`${c.name} (copy)`.slice(0, 80))}"></div><div class="help" id="dp-err" style="color:var(--bad)"></div></div>
    <div class="card-h" style="border-top:1px solid var(--line);border-bottom:0;justify-content:flex-end"><button class="btn" data-act="close">Cancel</button><button class="btn primary" data-o="dupok" data-cid="${c.id}">${A.ic('copy', 14)}Duplicate</button></div></div></div>`;
  setTimeout(() => A.$('#dp-name')?.select(), 0);
}
async function duplicate(fromId, name) {
  const r = await A.api('POST', `/api/campaigns/${fromId}/duplicate`, { name });
  upsertCampaign(r.campaign); A.closeOverlay(); cp(r.campaign.id).tab = 'leads';
  location.hash = `#campaign/${r.campaign.id}`; A.toast('Copied. Add leads, then start it.');
  return r.campaign;
}
function showOpenLink(id) {
  const t = A.$('#toast'); if (!t) return;
  t.insertAdjacentHTML('beforeend', ` <a href="#campaign/${id}" style="color:inherit;font-weight:600;margin-left:6px">Open</a>`);
}

/* ------------------------------------------------------------------ manual queue */
const hasExt = () => !!document.documentElement.dataset.lhExt;
// The newest extension version (1.6.0 leaves sums and codes to you and skips more spam traps; 1.5.0 keeps sent marks in the browser while LeadsHunter is over its daily limit; older ones still fill).
const EXT_LATEST = '1.6.0';
const extOld = () => { const v = document.documentElement.dataset.lhExt; if (!v) return false; const a = v.split('.').map(Number), b = EXT_LATEST.split('.').map(Number); for (let i = 0; i < 3; i++) { if ((a[i] || 0) !== b[i]) return (a[i] || 0) < b[i]; } return false; };
function b64url(str) { return btoa(unescape(encodeURIComponent(str))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function fillUrl(it, c, snd, url, subject, message) {
  const payload = { v: 1, api: location.origin, oid: it.id, token: it.fill_token, ...(snd ? localizeProfile(engineProfile(snd), snd, { city: it.city, state: it.region, zip: it.postal, country: it.country }) : {}), subject, message, leadCompany: cleanCompanyName(it.name, it), variant: c && (c.variants || []).length ? (it.variant || 'A') : null, campaign: c ? c.name : '' };
  return url.replace(/#.*$/, '') + '#lh-fill=' + b64url(JSON.stringify(payload));
}
function extGuide() {
  A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal" data-stop role="dialog" aria-label="Install the extension">
    <div class="card-h"><div><h2>Install the form filler</h2><p>Works in Opera, Chrome and Edge. Takes about two minutes, once.</p></div><button class="btn ghost sm" data-act="close" aria-label="Close">${A.ic('x')}</button></div>
    <div class="card-b"><ol class="extsteps">
      <li><a class="btn sm primary" href="/leadshunter-extension.zip" download>${A.ic('download', 13)}Download the extension</a> and unzip it.</li>
      <li>Open <code>opera://extensions</code> in a new tab (in Chrome: <code>chrome://extensions</code>).</li>
      <li>Turn on <b>Developer mode</b> (top right).</li>
      <li>Click <b>Load unpacked</b> and choose the <b>leadshunter-extension</b> folder that contains <code>manifest.json</code>.</li>
      <li>Come back here and reload the page. The button changes to <b>Fill form</b>.</li></ol>
      <p class="help" style="margin:12px 0 0">Updating: download again, replace the folder's files, then click the reload icon on the extension in <code>opera://extensions</code>. The extension only acts on pages you open with Fill form, and it never solves CAPTCHAs.</p></div>
    <div class="card-h" style="border-top:1px solid var(--line);border-bottom:0;justify-content:flex-end"><button class="btn" data-act="close">Done</button></div></div></div>`;
}
const MQ_REASONS = [['all', 'All'], ['call', 'Calls & messages'], ['followup', 'Follow-ups'], ['manual', 'Manual campaigns'], ['captcha', 'CAPTCHA'], ['interrupted', 'Interrupted'], ['login-required', 'Login'], ['other', 'Robot couldn’t send']];
const mqGroup = r => ['email', 'sms', 'voicedrop'].includes(r) ? 'call' : ['call', 'followup', 'manual', 'captcha', 'interrupted', 'login-required'].includes(r) ? r : 'other';
const ageLbl = t => { const m = Math.round((Date.now() - t) / 60000); return m < 60 ? `${Math.max(1, m)}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`; };
const REASON_C = { call: 'var(--info)', followup: 'var(--ok)', manual: 'var(--accent)', captcha: 'var(--manual)', interrupted: 'var(--warn)', 'login-required': 'var(--info)', other: 'var(--idle)' };
const REASON_SHORT = { other: 'Couldn’t send', call: 'Call', email: 'Email', sms: 'SMS', voicedrop: 'Voice drop', followup: 'Follow-up', manual: 'Manual', captcha: 'CAPTCHA', interrupted: 'Interrupted', 'login-required': 'Login', 'file-type': 'Word file', 'file-required': 'File needed', 'directory-page': 'Directory page', 'no-contact-form': 'No form', 'no-form': 'No form', 'no-solicitation': 'No pitching notice', 'blocked-by-spam-check': 'Spam filter', 'site-error': 'Site error', 'email-only-form': 'Email only' };
function mqFiltered() {
  const q = (MQ.q || '').trim().toLowerCase();
  return MQ.items.filter(it => (MQ.reason === 'all' || mqGroup(it.reason) === MQ.reason) && (!MQ.camp || it.campaign_id === MQ.camp) && (!q || `${it.name} ${it.website || ''}`.toLowerCase().includes(q)));
}
function manualView() {
  if (!MQ.loaded) { loadManual(); return loading(); }
  MQ.reason ||= 'all'; MQ.checked ||= new Set(); MQ.done ||= 0;
  const all = MQ.items;
  if (!all.length) return `${mqHead()}<div class="card"><div class="empty mqempty"><b>${MQ.done ? `All done. ${MQ.done} handled this session.` : 'All clear'}</b>Nothing needs you right now. Forms with a CAPTCHA to solve, and anything the robot couldn't finish, land here.</div></div>`;
  return `${mqHead()}
    <div class="card mqbar">
      <div class="tabs">${MQ_REASONS.map(([k, l]) => { const n = k === 'all' ? all.length : all.filter(i => mqGroup(i.reason) === k).length; return n || k === 'all' ? `<button class="${MQ.reason === k ? 'on' : ''}" data-mqreason="${k}">${l}<span class="n">${A.fmt(n)}</span></button>` : ''; }).join('')}</div>
      <select class="input mqcamp" id="mq-camp"><option value="0">All campaigns</option>${[...new Map(all.map(i => [i.campaign_id, i.campaign])).entries()].map(([id, n]) => `<option value="${id}" ${MQ.camp === id ? 'selected' : ''}>${A.esc(n)}</option>`).join('')}</select>
      <div class="lsearch mqsearch">${A.ic('find', 15)}<input id="mq-q" placeholder="Search business or website" value="${A.esc(MQ.q || '')}" autocomplete="off"></div>
    </div>
    <div id="mq-bulk">${mqBulkHTML()}</div>
    <div class="mqgrid"><div class="card mqlist" id="mq-list">${mqList()}</div><div class="card mqwork" id="mq-detail">${mqDetail()}</div></div>`;
}
function mqHead() {
  return `<div class="head"><div><h1>Manual queue</h1><p>${MQ.items.length ? `<b class="num">${A.fmt(MQ.items.length)}</b> ${MQ.items.length === 1 ? 'task needs' : 'tasks need'} you.` : ''} Forms with a CAPTCHA, calls and follow-ups you do by hand.${MQ.done ? ` <span class="okline">${A.ic('check', 12)}${MQ.done} done this session</span>` : ''}</p></div>
    <div class="row">${hasExt() ? (extOld() ? `<button class="btn" data-o="extguide" title="The new version points you at math questions instead of filling them, and skips more hidden spam traps">${A.ic('download', 14)}Update the form filler</button>` : `<span class="extok">${A.ic('check', 13)}Form filler installed</span>`) : `<button class="btn primary" data-o="extguide">${A.ic('download', 14)}Get the form filler</button>`}</div></div>`;
}
function mqBulkHTML() {
  const n = MQ.checked ? MQ.checked.size : 0;
  if (!n) return MQ.last ? `<div class="mqundo">${A.ic('check', 14)}<span><b>${A.esc(MQ.last.name)}</b> marked sent</span><button class="linkbtn" data-mqundo="${MQ.last.id}">Undo</button><button class="iconbtn sm" data-mqundo="x" aria-label="Dismiss">${A.ic('x', 13)}</button></div>` : '';
  return `<div class="selbar mqsel"><b class="num">${A.fmt(n)} selected</b><button class="linkbtn" data-mqbulk="all">Select all ${A.fmt(mqFiltered().length)} shown</button><button class="linkbtn" data-mqbulk="none">Clear</button>
    <div class="selacts">${[...MQ.checked].some(id => { const it = MQ.items.find(i => i.id === id), c = it && OS.campaigns.find(x => x.id === it.campaign_id); return c && c.mode !== 'manual'; }) ? `<button class="btn sm" data-mqbulk="retry" title="The robot tries to send these itself (not for manual campaigns)">${A.ic('retry', 14)}Let the robot send them</button>` : ''}<button class="btn sm ghost" data-mqbulk="sent">${A.ic('check', 14)}Mark sent</button><button class="btn sm ghost" data-mqbulk="skip">${A.ic('x', 14)}Skip</button></div></div>`;
}
function mqList() {
  const list = mqFiltered();
  if (!list.length) return `<div class="empty"><b>Nothing matches</b>Try another filter.</div>`;
  const sel = MQ.items[MQ.sel];
  if (!sel || !list.includes(sel)) MQ.sel = MQ.items.indexOf(list[0]);
  const mixed = new Set(list.map(it => mqGroup(it.reason))).size > 1;
  return `<div class="mqlist-h"><b class="num">${A.fmt(list.length)}</b> to do${MQ.done ? ` · <span class="okt">${A.fmt(MQ.done)} done</span>` : ''}<span class="mqkeys"><kbd>↑</kbd><kbd>↓</kbd> move</span></div>` + list.slice(0, MQ.limit || 300).map(it => { const i = MQ.items.indexOf(it), g = mqGroup(it.reason);
    return `<div class="mqrow ${i === MQ.sel ? 'on' : ''}" data-mq="${i}"><span class="cb ${MQ.checked.has(it.id) ? 'on' : ''}" data-mqchk="${it.id}" role="checkbox" aria-checked="${MQ.checked.has(it.id)}" aria-label="Select"></span>
      <div class="mqrow-b"><b>${A.esc(cleanCompanyName(it.name, it))}</b><span>${A.esc(domain(it.website))} · ${A.esc(it.campaign)}</span></div>
      <div class="mqrow-r">${mixed ? `<span class="pill" style="--c:${REASON_C[g]}">${REASON_SHORT[it.reason] || 'Couldn’t send'}</span>` : ''}<small class="num">${ageLbl(it.updated_at)}</small></div></div>`; }).join('')
    + (list.length > (MQ.limit || 300) ? `<button class="btn ghost sm mqmore" data-mqbulk="more">Show ${A.fmt(Math.min(300, list.length - (MQ.limit || 300)))} more</button>` : '');
}
function mqDetail() {
  const it = MQ.items[MQ.sel]; if (!it || !mqFiltered().includes(it)) return `<div class="empty">Pick a form on the left.</div>`;
  const c = OS.campaigns.find(x => x.id === it.campaign_id), snd = itemSender(it, c), lead = leadFor(it);
  const stx = c ? stepText(c, it.step, it.variant) : null;
  const subj = stx ? personalize(stx.subject, lead, snd) : '', msg = stx ? personalize(stx.message, lead, snd) : '';
  const url = it.form_url || it.website;
  const list = mqFiltered(), pos = list.indexOf(it);
  if (it.reason === 'call') return mqCall(it, c, lead, msg, pos, list);
  if (['email', 'sms', 'voicedrop'].includes(it.reason)) return mqTask(it, c, lead, subj, msg, pos, list);
  const canFill = hasExt() && it.fill_token && snd && subj && msg && url && it.reason !== 'login-required';
  const copyRow = (k, v, big) => v ? `<div class="mqp-row${big ? ' big' : ''}"><span class="k">${k}</span><span class="val">${A.esc(v)}</span><button class="dcopy" data-copy="${A.esc(v)}" title="Copy ${k.toLowerCase()}">${A.ic('copy', 12)}<span>Copy</span></button></div>` : '';
  const hasCap = it.reason === 'captcha' || it.form_status === 1;
  // Only say something when the task isn't a plain "send this form" (a manual campaign's normal case needs no note).
  const note = it.reason === 'interrupted' ? 'The robot stopped while sending this one. Check on the site whether it went through before sending again.'
    : it.reason === 'followup' ? `Follow-up, step ${it.step}.${hasCap ? ' The site has a CAPTCHA.' : ''}`
    : hasCap ? 'This site has a CAPTCHA: solve it, then press send.'
    : it.reason === 'directory-page' ? 'Their listed website is a directory profile (Yelp, Houzz…). Look up their own site, or skip.'
    : ['no-contact-form', 'no-form'].includes(it.reason) ? 'No contact form was found on their site. Reach them by phone or email, or skip.'
    : it.reason === 'no-solicitation' ? 'Their site asks not to be pitched through its form. Decide whether to reach them another way, or skip.'
    : !['manual', 'captcha'].includes(it.reason) ? `The robot couldn’t send this one: ${(reasonText(it.reason) || 'unknown problem').replace(/^./, ch => ch.toLowerCase())}. Try it yourself, or skip it.` : '';
  const multi = c && (c.variants || []).length;
  const meta = [it.city ? `${it.city}${it.region ? ', ' + it.region : ''}` : '', it.campaign, multi ? `Variant ${it.variant || 'A'}` : '', snd ? `as ${snd.first_name} ${snd.last_name}` : ''].filter(Boolean);
  const from = snd ? [['First name', snd.first_name], ['Last name', snd.last_name], ['Email', snd.email], ['Phone', snd.phone], ['Company', snd.company], ['Website', snd.website]].filter(x => x[1]) : [];
  return `<div class="mqw-h"><div class="mqw-id"><div><h2>${A.esc(cleanCompanyName(it.name, it))}</h2><p>${url ? `<a href="${A.esc(url)}" target="_blank" rel="noopener">${A.esc(domain(url))}${A.ic('ext', 11)}</a> · ` : ''}${A.esc(meta.join(' · '))}</p></div></div>
      <div class="mqw-nav"><button class="iconbtn sm" data-mqnav="-1" aria-label="Previous" ${pos <= 0 ? 'disabled' : ''}>${A.ic('back', 14)}</button><span class="num">${pos + 1} / ${list.length}</span><button class="iconbtn sm" data-mqnav="1" aria-label="Next" ${pos >= list.length - 1 ? 'disabled' : ''}>${A.ic('arrow', 14)}</button></div></div>
    <div class="mqw-b">
      ${note ? `<div class="mqnote ${it.reason === 'interrupted' ? 'warn' : ''}">${A.ic('alert', 14)}<span>${A.esc(note)}</span></div>` : ''}
      ${canFill ? `<a class="btn primary mqopen" href="${A.esc(fillUrl(it, c, snd, url, subj, msg))}" target="_blank" rel="noopener" data-mqopened>${A.ic('edit', 15)}Fill form<span class="kbd2">F</span></a><p class="mqhint">Opens the site filled in. Press send there and it’s marked sent here automatically.</p>`
        : url ? `<a class="btn primary mqopen" href="${A.esc(url)}" target="_blank" rel="noopener" data-mqopened>${A.ic('ext', 15)}Open the form<span class="kbd2">F</span></a>${hasExt() ? '' : `<p class="mqhint">Copy the fields below into the form. <button class="linkbtn" data-o="extguide">Get the form filler</button> to skip the copy-paste.</p>`}` : ''}
      <div class="mqpreview">
        ${copyRow('Subject', subj)}${copyRow('Message', msg, true)}
        ${snd ? `<details class="mqp-from" open><summary><span class="k">From</span><span class="val">${A.esc(`${snd.first_name} ${snd.last_name}`)} · ${A.esc(snd.email)}${snd.phone ? ' · ' + A.esc(snd.phone) : ''}</span><em>${canFill ? 'Show fields' : 'Fields'}</em></summary>
          <div class="mqp-grid">${from.map(([k, v]) => `<button class="mqp-cell" data-copy="${A.esc(v)}" title="Copy ${k.toLowerCase()}"><small>${k}</small><b>${A.esc(v)}</b></button>`).join('')}</div></details>`
          : `<div class="mqnote warn">${A.ic('alert', 14)}<span>No sender profile on this campaign yet. Pick one in the campaign's settings.</span></div>`}
      </div>
    </div>
    <div class="mqw-f"><div class="kebab mqkebab"><button class="iconbtn" data-o="mqmore" aria-label="More options" aria-haspopup="menu" title="More options">⋯</button>${MQ.more ? `<div class="menu up" role="menu">
        <button role="menuitem" data-mqact="skipdown" title="The site won't open for you either: skip it and note why">${A.ic('x', 14)}Site doesn’t load</button>
        ${c && c.mode !== 'manual' ? `<button role="menuitem" data-mqact="retry" title="The robot tries to send this form itself (R)">${A.ic('retry', 14)}Let the robot send it</button>` : ''}
        <button role="menuitem" class="danger" data-mqact="dnc" title="Nothing is sent to this business again, from any campaign">${A.ic('shield', 14)}Never contact this business</button></div>` : ''}</div>
      <span class="mqw-main"><button class="btn" data-mqact="skip">Skip<span class="kbd2">X</span></button><button class="btn primary okbtn" data-mqact="sent">${A.ic('check', 14)}Mark as sent<span class="kbd2">S</span></button></span></div>`;
}
function mqCall(it, c, lead, script, pos, list) {
  const tel = String(it.phone || '').replace(/[^\d+]/g, '');
  return `<div class="mqw-h"><div><h2>${A.esc(cleanCompanyName(it.name, it))}</h2><p>Call · step ${it.step} · ${A.esc(it.campaign)}${A.esc(asWho(it, c))}</p></div><div class="mqw-nav"><button class="iconbtn sm" data-mqnav="-1" aria-label="Previous" ${pos <= 0 ? 'disabled' : ''}>${A.ic('back', 14)}</button><span class="num">${pos + 1} / ${list.length}</span><button class="iconbtn sm" data-mqnav="1" aria-label="Next" ${pos >= list.length - 1 ? 'disabled' : ''}>${A.ic('arrow', 14)}</button></div></div>
    <div class="mqw-b">
      ${it.phone ? `<a class="btn primary mqopen" href="tel:${A.esc(tel)}">${A.ic('phone', 15)}Call ${A.esc(it.phone)}</a>` : `<div class="note">${A.ic('alert')}<div>No phone number for this business. Skip it or mark the outcome.</div></div>`}
      ${it.website ? `<a class="linkbtn muted" href="${A.esc(it.website)}" target="_blank" rel="noopener">${A.esc(domain(it.website))}</a>` : ''}
      <div class="callscript"><h6>Script</h6><p>${A.esc(script || 'No script written for this step.')}</p></div>
    </div>
    <div class="mqw-f"><span class="help" style="width:100%">How did it go?</span><button class="btn primary" data-mqcall="talked">Talked</button><button class="btn" data-mqcall="voicemail">Left voicemail</button><button class="btn" data-mqcall="noanswer">No answer</button><button class="btn" data-mqact="replied" title="Stops their sequence">${A.ic('messages', 14)}They replied</button><button class="btn ghost" data-mqact="skip" style="margin-left:auto">Skip</button></div>`;
}
/** Email, SMS and voice-drop steps: everything to send it yourself, then mark it done. */
function mqTask(it, c, lead, subj, msg, pos, list) {
  const tel = String(it.phone || '').replace(/[^\d+]/g, ''), k = it.reason, ch = chOf(k);
  const copy = (label, v) => v ? `<div class="mfield"><span class="k">${label}</span><span class="val">${A.esc(v)}</span><button class="dcopy" data-copy="${A.esc(v)}">${A.ic('copy', 12)}<span>Copy</span></button></div>` : '';
  const main = k === 'email' ? (it.email ? `<a class="btn primary mqopen" href="mailto:${A.esc(it.email)}?subject=${encodeURIComponent(subj)}&body=${encodeURIComponent(msg)}">${A.ic('mail', 15)}Email ${A.esc(it.email)}</a>` : `<div class="note">${A.ic('alert')}<div>No email found for this business. Use their contact form or skip it.</div></div>`)
    : it.phone ? (k === 'sms' ? `<a class="btn primary mqopen" href="sms:${A.esc(tel)}?&body=${encodeURIComponent(msg)}">${A.ic('messages', 15)}Text ${A.esc(it.phone)}</a>` : `<a class="btn primary mqopen" href="tel:${A.esc(tel)}">${A.ic('phone', 15)}Call ${A.esc(it.phone)} to leave the voicemail</a>`)
    : `<div class="note">${A.ic('alert')}<div>No phone number for this business. Skip it.</div></div>`;
  const done = { email: 'Mark sent', sms: 'Mark texted', voicedrop: 'Mark dropped' }[k];
  return `<div class="mqw-h"><div><h2>${A.esc(cleanCompanyName(it.name, it))}</h2><p>${ch.label} · step ${it.step} · ${A.esc(it.campaign)}${A.esc(asWho(it, c))}</p></div><div class="mqw-nav"><button class="iconbtn sm" data-mqnav="-1" aria-label="Previous" ${pos <= 0 ? 'disabled' : ''}>${A.ic('back', 14)}</button><span class="num">${pos + 1} / ${list.length}</span><button class="iconbtn sm" data-mqnav="1" aria-label="Next" ${pos >= list.length - 1 ? 'disabled' : ''}>${A.ic('arrow', 14)}</button></div></div>
    <div class="mqw-b">
      ${main}
      ${it.website ? `<a class="linkbtn muted" href="${A.esc(it.website)}" target="_blank" rel="noopener">${A.esc(domain(it.website))}</a>` : ''}
      <div class="mqfields"><div>${k === 'email' ? copy('To', it.email) + copy('Subject', subj) : copy('Phone', it.phone)}${copy(k === 'voicedrop' ? 'Script' : 'Message', msg || 'No text written for this step.')}</div></div>
    </div>
    <div class="mqw-f"><button class="btn primary" data-mqtask="${k}">${A.ic('check', 14)}${done}</button><button class="btn" data-mqact="replied" title="Stops their sequence">${A.ic('messages', 14)}They replied</button><button class="btn" data-mqact="skip">Skip</button></div>`;
}
function mqRender(parts = ['list', 'detail', 'bulk']) {
  if (parts.includes('list')) { const el = A.$('#mq-list'); if (el) el.innerHTML = mqList(); }
  if (parts.includes('detail')) { const el = A.$('#mq-detail'); if (el) el.innerHTML = mqDetail(); }
  if (parts.includes('bulk')) { const el = A.$('#mq-bulk'); if (el) el.innerHTML = mqBulkHTML(); }
  document.querySelector('#mq-list .on')?.scrollIntoView({ block: 'nearest' });
}
function mqMove(step) {
  const list = mqFiltered(), pos = list.indexOf(MQ.items[MQ.sel]);
  const next = list[Math.max(0, Math.min(list.length - 1, pos + step))];
  if (next) { MQ.sel = MQ.items.indexOf(next); mqRender(['list', 'detail']); }
}
/* The Manual queue reads as little as it can, since you may send hundreds of forms from it in a day:
   - Coming to the page reads the queue (its index lists only the forms shown: about three rows per form).
   - Coming back from a site opened with Fill form asks only about the forms you opened (the extension may have marked
     them sent), and every few minutes only about forms that came into the queue since it was last read. Forms that left
     the queue some other way (another tab, a lead's status changed) go when you next come to the page.
   - Campaigns and sender profiles (the Fill form link carries them) are read again only when 10 minutes old: that read
     counts today's sends across every campaign.
   Redrawing the page (a filter, the extension saying hello) never reads anything. */
const MQ_CAMPAIGNS_AGE = 10 * 60e3, MQ_NEW_AGE = 5 * 60e3;
async function loadManual() {
  if (MQ.loading) return; MQ.loading = true;
  try {
    if (!OS.loaded || Date.now() - (OS.loadedAt || 0) > MQ_CAMPAIGNS_AGE) await loadOutreach();
    const r = await A.api('GET', '/api/outreach/items?status=manual&order=recent&limit=500&tokens=1');
    const cur = MQ.items[MQ.sel]?.id;
    MQ.items = mqHide(r.items); MQ.loaded = true; MQ.loadedAt = MQ.newAt = Date.now(); MQ.since = r.at || 0;
    const keep = MQ.items.findIndex(i => i.id === cur); MQ.sel = keep >= 0 ? keep : Math.min(MQ.sel || 0, Math.max(0, MQ.items.length - 1));
    if (MQ.checked) for (const id of [...MQ.checked]) if (!MQ.items.some(i => i.id === id)) MQ.checked.delete(id);
    mqFlush();
    if (!r.more && OS.manual !== MQ.items.length) { OS.manual = MQ.items.length; A.renderNav(A.currentView()); }   // the whole queue is here: its count is exact
    if (A.currentView() === 'manual') mqPaint();
  } catch (e) { if (MQ.loaded && mqIsDown(e)) mqDownNote(); else A.toast(e.message, 'alert'); } finally { MQ.loading = false; }
}
/** Draw the queue page again from what's loaded. Its mount reloads the queue only when you come to the page. */
function mqPaint() { MQ.quiet = true; try { A.render(); } finally { MQ.quiet = false; } }
/** Forms that came into the queue (or changed) since it was last read, newest first on top. Reads only those rows. */
async function mqLoadNew() {
  if (!MQ.since) return loadManual();
  const r = await A.api('GET', `/api/outreach/items?status=manual&order=recent&limit=500&tokens=1&since=${MQ.since}`);
  if (r.more) return loadManual();   // a lot came in: read the queue again
  MQ.newAt = Date.now(); MQ.since = r.at || MQ.since;
  if (!r.items.length) return;
  const cur = MQ.items[MQ.sel]?.id, fresh = new Set(r.items.map(x => x.id)), had = MQ.items.length;
  MQ.items = [...mqHide(r.items), ...MQ.items.filter(x => !fresh.has(x.id))];
  const added = MQ.items.length - had;
  const keep = MQ.items.findIndex(i => i.id === cur); MQ.sel = keep >= 0 ? keep : 0;
  if (added) { OS.manual += added; A.renderNav(A.currentView()); }
  if (A.currentView() === 'manual') mqPaint();
}
/* Coming back from a site opened with Fill form: ask only about the forms you opened (the extension may have marked them
   sent) instead of reloading the whole queue. */
function mqOpened() { const it = MQ.items[MQ.sel]; if (it) (MQ.opened ||= new Set()).add(it.id); }
async function mqCheckOpened() {
  const ids = [...MQ.opened].slice(-100);
  const r = await A.api('GET', `/api/outreach/items?ids=${ids.join(',')}`);
  const held = mqHeld(), still = new Set(r.items.filter(x => x.status === 'manual' && !held.has(x.id)).map(x => x.id)), cur = MQ.items[MQ.sel]?.id;
  let gone = 0;
  for (const id of ids) {
    if (still.has(id)) continue;
    MQ.opened.delete(id);
    const i = MQ.items.findIndex(x => x.id === id); if (i < 0) continue;
    MQ.items.splice(i, 1); MQ.checked?.delete(id); gone++;
  }
  if (!gone) return;
  const keep = MQ.items.findIndex(x => x.id === cur);
  MQ.sel = keep >= 0 ? keep : Math.min(MQ.sel || 0, Math.max(0, MQ.items.length - 1));
  MQ.done = (MQ.done || 0) + gone; OS.manual = Math.max(0, OS.manual - gone); A.renderNav('manual');
  if (A.currentView() === 'manual') mqPaint();
  A.sync();
}
/** Back on the queue's tab: the forms you opened, then (every few minutes) new arrivals. */
function mqBack() {
  if (document.hidden || A.currentView() !== 'manual' || !MQ.loaded || MQ.fresh) return;
  const fresh = Date.now() - (MQ.newAt || 0) > MQ_NEW_AGE;
  if (!fresh && !MQ.opened?.size && !mqBox().length) return;
  MQ.fresh = true;
  mqFlush().then(() => MQ.opened?.size && mqCheckOpened()).then(() => fresh && mqLoadNew())
    .catch(e => (mqIsDown(e) ? mqDownNote() : loadManual())).finally(() => { MQ.fresh = false; });
}
async function mqAction(act, outcome) {
  const it = MQ.items[MQ.sel]; if (!it) return;
  const list = mqFiltered(), pos = list.indexOf(it);
  let held = false;
  try { await A.api('POST', `/api/outreach/${it.id}`, { action: act, outcome }); }
  catch (e) {
    // LeadsHunter can't take it now (over its daily limit, or no connection): a send or call is kept in this browser.
    if (!['sent', 'call'].includes(act) || !mqIsDown(e)) { A.toast(e.message, 'alert'); return; }
    mqBoxSave([...mqBox().filter(x => x.id !== it.id), { id: it.id, action: act, outcome: outcome || null, at: Date.now() }]); held = true;
  }
  MQ.items.splice(MQ.sel, 1); MQ.checked?.delete(it.id); MQ.done = (MQ.done || 0) + 1;
  MQ.last = act === 'sent' || act === 'call' ? { id: it.id, name: cleanCompanyName(it.name, it), held, item: held ? it : null, at: MQ.sel } : null;
  const rest = list.filter(x => x !== it), next = rest[Math.min(pos, rest.length - 1)];
  MQ.sel = next ? MQ.items.indexOf(next) : 0;
  OS.manual = Math.max(0, OS.manual - 1); A.renderNav('manual');
  A.toast(held ? 'Saved in this browser. It goes to LeadsHunter when it’s back.' : { sent: 'Marked as sent', retry: 'Sent back to the robot', skip: outcome === 'site-down' ? 'Skipped: site doesn’t load' : 'Skipped', dnc: 'Marked do not contact', call: 'Call logged', replied: 'Marked replied. Their sequence is stopped.' }[act]);
  if (!MQ.items.length) mqPaint(); else { mqRender(); const h = document.querySelector('.head p'); if (h) h.outerHTML = mqHead().match(/<p>[\s\S]*?<\/p>/)[0]; }
  if (!held) A.sync();
}
/* When LeadsHunter can't take a mark (its daily Cloudflare allowance is used up, or there's no connection), you can keep
   sending: Mark as sent here keeps the mark in this browser (localStorage), and the extension keeps the ones it makes.
   Both are hidden from the queue until they go through, so a form isn't sent twice, and go out once LeadsHunter answers
   again (LeadsHunter ignores a mark for a form that's already marked sent). They live in this browser only: another
   computer, or clearing this browser's data before they go out, shows those forms as waiting again. */
const MQ_BOX = 'lh-mq-outbox';
const mqIsDown = e => !e.status || e.status >= 500 || e.status === 429 || e.status === 401;   // 401: signed out, keep it until you sign in
function mqBox() { try { const b = JSON.parse(localStorage.getItem(MQ_BOX) || '[]'); return Array.isArray(b) ? b : []; } catch { return []; } }
function mqBoxSave(b) { try { if (b.length) localStorage.setItem(MQ_BOX, JSON.stringify(b.slice(-2000))); else localStorage.removeItem(MQ_BOX); } catch { /* storage full or blocked */ } }
const extPending = () => (document.documentElement.dataset.lhPending || '').split(',').map(Number).filter(Boolean);
const mqHeld = () => new Set([...mqBox().map(x => x.id), ...extPending()]);
function mqHide(items) { const held = mqHeld(); return held.size ? items.filter(x => !held.has(x.id)) : items; }
/** Send the marks kept in this browser, oldest first; stop at the first LeadsHunter still can't take (and move it last). */
async function mqFlush() {
  if (MQ.flushing || !mqBox().length) return;
  MQ.flushing = true; let sent = 0;
  try {
    for (const m of mqBox()) {
      try { await A.api('POST', `/api/outreach/${m.id}`, { action: m.action, outcome: m.outcome, at: m.at }); sent++; }
      catch (e) { if (mqIsDown(e)) { const b = mqBox(), i = b.findIndex(x => x.id === m.id); if (i >= 0) mqBoxSave([...b.slice(0, i), ...b.slice(i + 1), b[i]]); break; } }   // refused (gone, already sent another way): drop it
      mqBoxSave(mqBox().filter(x => x.id !== m.id));
    }
  } finally { MQ.flushing = false; }
  if (sent) A.sync();
}
/** The extension's kept marks changed: hide those forms (they're sent, LeadsHunter just doesn't know yet). */
function mqExtPending() {
  const held = new Set(extPending()); if (!held.size || !MQ.loaded) return;
  const cur = MQ.items[MQ.sel]?.id, before = MQ.items.length;
  MQ.items = MQ.items.filter(x => !held.has(x.id));
  const gone = before - MQ.items.length; if (!gone) return;
  const keep = MQ.items.findIndex(x => x.id === cur); MQ.sel = keep >= 0 ? keep : Math.min(MQ.sel || 0, Math.max(0, MQ.items.length - 1));
  MQ.done = (MQ.done || 0) + gone; OS.manual = Math.max(0, OS.manual - gone); A.renderNav(A.currentView());
  if (A.currentView() === 'manual') mqPaint();
}
/** Once every 10 minutes at most: say why the queue can't update, and that sending can go on. */
function mqDownNote() {
  if (Date.now() - (MQ.downAt || 0) < 10 * 60e3) return;
  MQ.downAt = Date.now();
  A.toast('LeadsHunter can’t reach its database right now (its daily Cloudflare allowance may be used up). You can keep sending from this page: marks are saved in this browser and go through when it’s back. Don’t reload the page until then.', 'alert');
}
async function mqBulk(act) {
  const ids = [...MQ.checked]; if (!ids.length) return;
  const label = { retry: 'Sent back to the robot', sent: 'Marked as sent', skip: 'Skipped' }[act];
  let done = 0;
  for (let i = 0; i < ids.length; i += 100) { const r = await A.api('POST', '/api/outreach/bulk', { ids: ids.slice(i, i + 100), action: act }).catch(e => { A.toast(e.message, 'alert'); return null; }); if (r) done += r.done; }
  MQ.checked.clear(); MQ.done = (MQ.done || 0) + done;
  A.toast(`${label}: ${A.fmt(done)}`);
  await loadManual(); A.sync();
}

/* ------------------------------------------------------------------ messages: notes for drafting outreach */
// Playbook cards are notes; a folder is a card that holds notes (kind 'folder', its notes carry folder_id). Folders don't nest.
const NT = { notes: [], loaded: false, sel: null, q: '', tag: 'all', folder: null, vi: 0 };   // vi: the variation open in the editor
/* Variations: a note's own subject and message are the first (A); note.variations holds the others, B to J. */
const MAX_NOTE_VARS = 10;
const vLetter = i => String.fromCharCode(65 + i);
const noteVars = n => [{ subject: n.subject || '', body: n.body || '' }, ...(n.variations || [])];
const curNoteVar = n => noteVars(n)[Math.min(NT.vi, noteVars(n).length - 1)];
const NOTE_TAGS = [['idea', 'Idea', 'var(--info)'], ['draft', 'Draft', 'var(--warn)'], ['ready', 'Ready', 'var(--ok)'], ['flow', 'Flow', 'var(--manual)']];
/* Businesses: the brands you do outreach for. Sender profiles and Playbook notes are grouped by them. */
const bizName = id => (OS.businesses || []).find(b => b.id === id)?.name || '';
const bizInitials = name => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();
/** Each business with its items, then the items that have none (only when there are some). */
function byBusiness(items, other = 'General') {
  const out = (OS.businesses || []).map(b => ({ id: b.id, name: b.name, items: items.filter(x => x.business_id === b.id) }));
  const none = items.filter(x => !x.business_id || !bizName(x.business_id));
  if (none.length) out.push({ id: null, name: other, items: none });
  return out;
}
// Pinned first, then your order; on a tie the older card comes first (so a copy sits right after its original).
const byOrder = (a, z) => (z.pinned - a.pinned) || (a.position - z.position) || (a.id - z.id);
const tagOf = k => NOTE_TAGS.find(t => t[0] === k) || NOTE_TAGS[0];
const isFolder = n => n?.kind === 'folder';
const noteOnly = () => NT.notes.filter(n => !isFolder(n));
const folderOf = n => n.folder_id ? NT.notes.find(f => f.id === n.folder_id && isFolder(f)) || null : null;
const inFolder = fid => NT.notes.filter(n => n.folder_id === fid && !isFolder(n)).sort(byOrder);
const noteLabel = n => n.title || (isFolder(n) ? 'Untitled folder' : 'Untitled');
async function loadNotes() { try { NT.notes = (await A.api('GET', '/api/notes')).notes.sort(byOrder); NT.loaded = true; if (NT.sel == null) NT.sel = noteOnly()[0]?.id ?? null; if (A.currentView() === 'playbook') A.render(); } catch (e) { A.toast(e.message, 'alert'); } }
const inBiz = n => NT.biz === 'all' || (NT.biz === 'none' ? !n.business_id || !bizName(n.business_id) : n.business_id === +NT.biz);
const ntFiltering = () => !!NT.q.trim() || NT.tag !== 'all';
const ntMatch = n => { const q = NT.q.trim().toLowerCase(); return !isFolder(n) && (NT.tag === 'all' || n.tag === NT.tag) && (!q || `${n.title} ${n.subject} ${n.body} ${n.memo} ${(n.variations || []).map(v => `${v.subject} ${v.body}`).join(' ')}`.toLowerCase().includes(q)); };
const ntFiltered = () => noteOnly().filter(n => inBiz(n) && ntMatch(n));
/** What the board shows without a search: folders and the notes that aren't in one. */
const ntTop = () => NT.notes.filter(n => inBiz(n) && (isFolder(n) || !folderOf(n)));

/** A message preview: blank lines squeezed, merge tags shown as small labels so they read as "filled in later". */
function previewHTML(text, max = 420) {
  const s = String(text || '').replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
  let html = '', last = 0;
  for (const m of s.matchAll(TAG_RE)) {
    const { name, fallback } = tagParts(m), ok = isMergeTag(name);
    html += A.esc(s.slice(last, m.index)) + `<span class="ptag ${ok ? '' : 'bad'}" title="${ok ? `${usesSender(m[0]) ? 'Filled in with the first name of the sender profile it goes out as' : A.esc(tagHint(name)) || 'Filled in for each business'}${fallback ? `, or “${A.esc(fallback.trim())}” when unknown` : ''}` : 'Not a variable: sent exactly as written'}">${A.esc(ok ? name.trim() : m[0])}</span>`;
    last = m.index + m[0].length;
  }
  return html + A.esc(s.slice(last));
}
/** Whose first name a Playbook preview shows for [Sender Name]: a profile of the note's business, else any profile. */
const ntSender = n => (OS.senders || []).find(x => n?.business_id && x.business_id === n.business_id && x.first_name) || (OS.senders || []).find(x => x.first_name) || { first_name: 'Alex' };
/** The message as one business would get it (and from whom), with the filled-in parts marked. */
function filledHTML(text, lead = SAMPLE, sender = null) {
  const s = String(text || '');
  let html = '', last = 0;
  for (const m of s.matchAll(TAG_RE)) {
    const ok = isMergeTag(tagParts(m).name), v = ok ? personalize(m[0], lead, sender) : m[0];
    html += A.esc(s.slice(last, m.index)) + (ok ? (v ? `<mark class="pv-fill">${A.esc(v)}</mark>` : '') : `<mark class="pv-bad" title="Not a variable: sent exactly as written">${A.esc(v)}</mark>`);
    last = m.index + m[0].length;
  }
  return html + A.esc(s.slice(last));
}
const ago = ms => A.whenPT(ms).replace(' PT', '').replace(/^Today, /, '');

function messagesView() {
  if (!OS.loaded) { loadOutreach().then(() => A.currentView() === 'playbook' && A.render()); return loading(); }
  if (!NT.loaded) { loadNotes(); return loading(); }
  NT.biz ||= 'all';
  if (NT.folder && !isFolder(NT.notes.find(f => f.id === NT.folder))) NT.folder = null;
  return `<div class="head"><div><h1>Playbook</h1></div>
    <div class="row"><button class="btn" data-o="newfolder">${A.ic('folder', 15)}New folder</button><button class="btn primary" data-o="newnote">${A.ic('plus')}New note</button></div></div>
  ${NT.notes.length ? `<div class="pb-bar"><div class="biztabs" id="nt-biz-tabs">${ntBizTabs()}</div>
      <div class="pb-tools"><select class="input pb-stage" id="nt-stage" aria-label="Stage">${ntTabs()}</select><div class="lsearch">${A.ic('find', 15)}<input id="nt-q" placeholder="Search notes" value="${A.esc(NT.q)}" autocomplete="off"></div></div></div>
    <div id="nt-list">${ntList()}</div>`
  : `<div class="desk desk-empty">
      <button class="paper paper-new" data-o="newnote"><span class="tape" style="--tape:var(--accent)"></span><b class="ptitle">A blank page</b><span>Start from scratch</span></button>
      ${[['Missed calls angle', 'idea', 'When a homeowner calls and nobody picks up, they call the next contractor…'], ['Website refresh pitch', 'draft', 'I spotted a few quick wins on your website that could bring you more calls…'], ['3-touch follow-up flow', 'flow', 'Day 1: contact form, website angle\nDay 4: follow-up\nDay 9: last touch']].map(([t, g, b]) => `<button class="paper" data-o="newnote" data-title="${t}" data-ntype="${g}" data-body="${A.esc(b)}"><span class="tape" style="--tape:${tagOf(g)[2]}"></span><b class="ptitle">${t}</b><p class="pbody">${A.esc(b)}</p><span class="pfoot"><span class="stamp" style="--c:${tagOf(g)[2]}">${tagOf(g)[1]}</span></span></button>`).join('')}
    </div><p class="help" style="text-align:center;margin-top:-6px">Pick a starter or a blank page. Variables like [Company Name] work here too. Type / to add one.</p>`}`;
}
const ntTabs = () => { const pool = noteOnly().filter(inBiz); return [['all', 'All stages'], ...NOTE_TAGS].map(([k, l]) => `<option value="${k}" ${NT.tag === k ? 'selected' : ''}>${l} (${k === 'all' ? pool.length : pool.filter(n => n.tag === k).length})</option>`).join(''); };
/** Business tabs over the board: all notes grouped by business, or one business's notes. The open business can be renamed or deleted. */
function ntBizTabs() {
  const groups = byBusiness(noteOnly());
  return [`<button class="biztab ${NT.biz === 'all' ? 'on' : ''}" data-ntbiz="all"><b>All</b><span class="n">${noteOnly().length}</span></button>`,
    ...groups.map(g => { const k = g.id == null ? 'none' : String(g.id), on = String(NT.biz) === k;
      return `<span class="biztab-g ${on ? 'on' : ''}"><button class="biztab ${on ? 'on' : ''}" data-ntbiz="${k}"><i class="bizav">${A.esc(g.id == null ? '•' : bizInitials(g.name))}</i><b>${A.esc(g.name)}</b><span class="n">${g.items.length}</span></button>${on && g.id != null ? `<button class="biztab-more" data-bizmenu="${g.id}" aria-label="Rename or delete ${A.esc(g.name)}" title="Rename or delete">${A.ic('edit', 13)}</button>` : ''}</span>`; }),
    `<button class="biztab add" data-o="newbiz" title="Add a business">${A.ic('plus', 13)}Add business</button>`].join('');
}
/** One card. Folders show their notes as small pages. */
function paperHTML(n, opt = {}) {
  if (isFolder(n)) {
    const kids = inFolder(n.id), show = kids.slice(0, 4);
    return `<div class="paper folder ${n.pinned ? 'pinned' : ''}" data-note="${n.id}" data-kind="folder" role="button" tabindex="0" aria-label="Folder ${A.esc(noteLabel(n))}, ${kids.length} note${kids.length === 1 ? '' : 's'}" title="Click to open · drag to reorder">
      <span class="pacts"><button class="pact" data-nmenu="${n.id}" aria-label="More for ${A.esc(noteLabel(n))}" title="More">${A.ic('dots', 15)}</button></span>
      <span class="fminis ${show.length ? '' : 'empty'}">${show.length ? show.map(k => `<span class="mini" style="--c:${tagOf(k.tag)[2]}"><b>${A.esc(noteLabel(k))}</b><i>${previewHTML(k.body, 120)}</i></span>`).join('') + (kids.length > 4 ? `<span class="mini more">+${kids.length - 4}</span>` : '') : `<span class="fempty">${A.ic('folder', 20)}<span>Empty. Drag notes here.</span></span>`}</span>
      <span class="fname"><b class="ptitle">${A.esc(noteLabel(n))}</b><small>${kids.length} note${kids.length === 1 ? '' : 's'}</small></span></div>`;
  }
  const [, l, c] = tagOf(n.tag), f = opt.where ? folderOf(n) : null;
  return `<div class="paper ${n.pinned ? 'pinned' : ''}" data-note="${n.id}" role="button" tabindex="0" aria-label="${A.esc(noteLabel(n))}" title="Click to open · drag to reorder · hold it over another note to make a folder">${n.pinned ? '<span class="pin"></span>' : `<span class="tape" style="--tape:${c}"></span>`}
      <span class="pacts"><button class="pact" data-ndup="${n.id}" aria-label="Duplicate ${A.esc(noteLabel(n))}" title="Duplicate">${A.ic('copy', 14)}</button><button class="pact" data-nmenu="${n.id}" aria-label="More for ${A.esc(noteLabel(n))}" title="More">${A.ic('dots', 15)}</button></span>
      <b class="ptitle">${A.esc(noteLabel(n))}</b>
      ${n.subject ? `<span class="psubj" title="${A.esc(n.subject)}">${previewHTML(n.subject, 200)}</span>` : ''}
      <p class="pbody">${previewHTML(n.body) || '<span class="faint">Empty page</span>'}</p>
      ${n.memo ? `<span class="pmemo" title="${A.esc(n.memo)}">${A.esc(n.memo.slice(0, 90))}</span>` : ''}
      <span class="pfoot"><span class="stamp" style="--c:${c}">${l}</span>${n.variations?.length ? `<span class="pvars" title="This page has ${n.variations.length + 1} variations">${n.variations.length + 1} variations</span>` : ''}${f ? `<span class="pwhere">${A.ic('folder', 12)}${A.esc(noteLabel(f))}</span>` : ''}<small>${A.esc(ago(n.updated_at))}</small></span></div>`;
}
const newTile = (bid, fid) => `<button class="paper paper-new" data-o="newnote" ${bid ? `data-bid="${bid}"` : ''} ${fid ? `data-fid="${fid}"` : ''}><span class="plus">${A.ic('plus', 22)}</span><b class="ptitle">New note</b></button>`;
const desk = (key, items, extra = '') => `<div class="desk" data-desk="${key}">${items.map(n => paperHTML(n, { where: ntFiltering() })).join('')}${extra}</div>`;
function ntList() {
  setTimeout(() => { const t = A.$('#nt-stage'); if (t) t.innerHTML = ntTabs(); const bt = A.$('#nt-biz-tabs'); if (bt) bt.innerHTML = ntBizTabs(); }, 0);   // counts follow every change
  const f = NT.folder && NT.notes.find(x => x.id === NT.folder);
  if (isFolder(f)) return folderList(f);
  const filt = ntFiltering(), list = filt ? ntFiltered() : ntTop();
  if (!list.length) return `<div class="desk">${NT.biz !== 'all' && NT.biz !== 'none' && !filt ? newTile(NT.biz) : ''}<div class="empty" style="grid-column:1/-1"><b>No notes ${filt ? 'match' : 'here yet'}</b>${filt ? 'Try another word or stage.' : 'Write the first one for this business.'}</div></div>`;
  // Until there's a folder, say how to make one by dragging.
  const tip = !filt && !NT.notes.some(isFolder) && list.length > 1 ? `<p class="help fhint">${A.ic('folder', 13)} Tip: drag a note onto another and hold it there to put both in a new folder.</p>` : '';
  if (NT.biz !== 'all') return desk(`biz:${NT.biz}`, list) + tip;
  // All businesses: one section per business, so each brand's angles stay together.
  return byBusiness(list).filter(g => g.items.length || (g.id != null && !filt)).map(g => { const n = g.items.filter(x => !isFolder(x)).length, fs = g.items.length - n;
    return `<section class="nt-sec"><div class="nt-sec-h"><i class="bizav">${A.esc(g.id == null ? '•' : bizInitials(g.name))}</i><h3>${A.esc(g.name)}</h3>${g.id == null ? '<small>For any business</small>' : ''}<span class="n">${[n ? `${n} note${n === 1 ? '' : 's'}` : '', fs ? `${fs} folder${fs === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ')}</span>${g.id != null ? `<button class="iconbtn sm nt-sec-more" data-bizmenu="${g.id}" aria-label="Rename or delete ${A.esc(g.name)}" title="Rename or delete">${A.ic('edit', 13)}</button>` : ''}${g.items.length ? `<button class="linkbtn nt-add" data-o="newnote" data-bid="${g.id ?? ''}">${A.ic('plus', 13)}New note</button>` : ''}</div>
    ${g.items.length ? desk(`biz:${g.id ?? 'none'}`, g.items) : `<div class="nt-empty"><span>No notes for ${A.esc(g.name)} yet.</span><button class="linkbtn" data-o="newnote" data-bid="${g.id}">${A.ic('plus', 13)}New note</button></div>`}</section>`; }).join('') + tip;
}
/** Inside a folder: its name (edit in place), its notes, and a way back. */
function folderList(f) {
  const kids = inFolder(f.id), filt = ntFiltering(), shown = filt ? kids.filter(ntMatch) : kids;
  return `<div class="fbar"><button class="btn ghost sm fback" data-o="ntback" data-ntdrop="out" title="Back to the Playbook. Drop a note here to take it out of the folder.">${A.ic('back', 14)}Playbook</button><span class="fsep">/</span>
      <span class="fbar-ic">${A.ic('folder', 16)}</span><input class="fbar-name" id="nt-fname" value="${A.esc(f.title)}" placeholder="Untitled folder" maxlength="120" aria-label="Folder name"><span class="fbar-n">${kids.length} note${kids.length === 1 ? '' : 's'}${f.business_id && bizName(f.business_id) ? ` · ${A.esc(bizName(f.business_id))}` : ''}</span>
      <span class="fbar-a"><button class="btn sm" data-o="newnote" data-fid="${f.id}">${A.ic('plus', 13)}New note here</button><button class="iconbtn sm" data-nmenu="${f.id}" aria-label="More for this folder" title="More">${A.ic('dots', 15)}</button></span></div>
    ${shown.length ? desk(`folder:${f.id}`, shown, filt ? '' : newTile(f.business_id, f.id)) : `<div class="desk" data-desk="folder:${f.id}">${filt ? '' : newTile(f.business_id, f.id)}<div class="empty" style="grid-column:1/-1"><b>${filt ? 'No notes here match' : 'This folder is empty'}</b>${filt ? 'Try another word or stage.' : 'Add a note, or go back and drag notes onto the folder.'}</div></div>`}
    ${kids.length && !filt ? '<p class="help fhint">Drag cards to reorder them. Drop one on “Playbook” above to take it out of the folder.</p>' : ''}`;
}
const ntRefresh = () => { const l = A.$('#nt-list'); if (l) l.innerHTML = ntList(); };
/** Redraw one card in place (and its folder's previews), instead of the whole board. */
function ntRefreshCard(n) {
  const el = document.querySelector(`#nt-list .paper[data-note="${n.id}"]`);
  if (!el && !n.folder_id) return;
  if (el) el.outerHTML = paperHTML(n, { where: ntFiltering() });
  const f = n.folder_id && document.querySelector(`#nt-list .paper[data-note="${n.folder_id}"]`), fo = f && NT.notes.find(x => x.id === n.folder_id);
  if (f && fo) f.outerHTML = paperHTML(fo);
}

/* note editor: a sheet with a sticky note */
const folderOpts = n => NT.notes.filter(f => isFolder(f) && (f.business_id || null) === (n.business_id || null)).sort(byOrder);
const folderSelect = n => { const fs = folderOpts(n); return `<option value="">No folder</option>${fs.map(f => `<option value="${f.id}" ${n.folder_id === f.id ? 'selected' : ''}>${A.esc(noteLabel(f))}</option>`).join('')}`; };
function ntEditor() {
  const n = NT.notes.find(x => x.id === NT.sel); if (!n || isFolder(n)) return '';
  const warn = ntUnknown(n), v = curNoteVar(n);
  return `<div class="scrim modal-scrim sheet-scrim" data-act="close"><div class="sheet-wrap" data-stop role="dialog" aria-label="${A.esc(noteLabel(n))}">
    <div class="sheet">
      <span class="tape tape-l" style="--tape:${tagOf(n.tag)[2]}"></span><span class="tape tape-r" style="--tape:${tagOf(n.tag)[2]}"></span>
      <div class="sheet-top"><input class="sheet-title" id="nt-title" value="${A.esc(n.title)}" placeholder="Untitled note" maxlength="120" aria-label="Title">
        <div class="row" style="gap:6px;flex-wrap:nowrap"><span class="help" id="nt-save"></span><button class="iconbtn sm" data-act="close" aria-label="Close">${A.ic('x', 14)}</button></div></div>
      <div class="sheet-vars" id="nt-vars">${ntVarTabs(n)}</div>
      <div class="sheet-lblrow"><label class="sheet-lbl" for="nt-subj">Subject</label><span class="sheet-mode" role="tablist" aria-label="Show"><button role="tab" aria-selected="true" class="on" data-ntmode="write">Write</button><button role="tab" aria-selected="false" data-ntmode="preview" title="See it with a sample business filled in">Preview</button></span></div>
      <div class="sheet-write">
        <textarea class="sheet-subj" id="nt-subj" rows="1" placeholder="Quick question about [Company Name]" maxlength="200">${A.esc(v.subject)}</textarea>
        <label class="sheet-lbl" for="nt-body">Message</label>
        <textarea class="sheet-body" id="nt-body" placeholder="Hi [Company Name] team,&#10;&#10;…">${A.esc(v.body)}</textarea>
        <div class="sheet-tags">${varbar('ntag')}<span class="help num" id="nt-count">${v.body.length} characters</span></div>
        <div id="nt-warn">${ntWarn(warn)}</div>
      </div>
      <div class="sheet-pv" hidden></div>
    </div>
    <aside class="nt-side">${ntBar(n)}
      <div class="sticky"><span class="sticky-h hand">Notes</span><textarea id="nt-memo" placeholder="The angle, who it's for, what worked…">${A.esc(n.memo || '')}</textarea></div></aside>
  </div></div>`;
}
/** Words in brackets that aren't variables, across every variation of a note. */
const ntUnknown = n => unknownTags(noteVars(n).map(v => `${v.subject} ${v.body}`).join(' '));
/** The variation tabs above the subject: A, B, C… and a plus to add one. One variation shows only the plus. */
function ntVarTabs(n) {
  const vs = noteVars(n), add = vs.length < MAX_NOTE_VARS;
  if (vs.length === 1) return `<button type="button" class="nt-vadd solo" data-ntvadd title="Write another version of this subject and message">${A.ic('plus', 13)}Add a variation</button>`;
  return `<div class="nt-vtabs" role="tablist" aria-label="Variations">${vs.map((v, i) => `<button type="button" role="tab" aria-selected="${i === NT.vi}" class="nt-vtab ${i === NT.vi ? 'on' : ''}" data-ntvar="${i}" title="Variation ${vLetter(i)}${v.body.trim() ? '' : ' (empty)'}">${vLetter(i)}</button>`).join('')}${add ? `<button type="button" class="nt-vtab nt-vplus" data-ntvadd aria-label="Add a variation" title="Add a variation">${A.ic('plus', 14)}</button>` : ''}</div>
    <button type="button" class="nt-vdel" data-ntvdel title="Delete variation ${vLetter(NT.vi)}">${A.ic('trash', 13)}<span>Delete ${vLetter(NT.vi)}</span></button>`;
}
/** Show the open variation in the editor (after switching, adding or deleting one). */
function ntShowVar(n) {
  const v = curNoteVar(n), subj = A.$('#nt-subj'), body = A.$('#nt-body');
  A.$('#nt-vars').innerHTML = ntVarTabs(n);
  subj.value = v.subject; body.value = v.body; grow(subj); grow(body);
  A.$('#nt-count').textContent = `${v.body.length} characters`;
  const use = document.querySelector('.nt-bar [data-o="notetocamp"]'); if (use) use.disabled = !v.body.trim();
  const box = A.$('.sheet-pv'); if (box && !box.hidden) box.innerHTML = ntPreview();
}
/** The editor's toolbar: where the note lives, its stage, and what you can do with it. One row on wide screens; it wraps by group. */
function ntBar(n) {
  return `<div class="nt-bar" role="toolbar" aria-label="Note options">
      <div class="nt-bar-g nt-where">
        <label class="tb-sel" title="Business"><span class="tb-ic">${A.ic('building', 14)}</span><select id="nt-biz" aria-label="Business"><option value="">General (any business)</option>${(OS.businesses || []).map(b => `<option value="${b.id}" ${n.business_id === b.id ? 'selected' : ''}>${A.esc(b.name)}</option>`).join('')}</select></label>
        <label class="tb-sel" title="Folder"><span class="tb-ic">${A.ic('folder', 14)}</span><select id="nt-folder" aria-label="Folder">${folderSelect(n)}</select></label>
      </div>
      <div class="nt-bar-g nt-stages" role="radiogroup" aria-label="Stage">${NOTE_TAGS.map(([k, l, c]) => `<button type="button" role="radio" aria-checked="${n.tag === k}" class="nt-stage ${n.tag === k ? 'on' : ''}" style="--c:${c}" data-notetag="${k}"><i></i>${l}</button>`).join('')}</div>
      <div class="nt-bar-g nt-acts">
        <span class="nt-icons"><button type="button" class="iconbtn ${n.pinned ? 'on' : ''}" data-o="pinnote" aria-pressed="${n.pinned}" title="${n.pinned ? 'Unpin' : 'Pin to the top'}" aria-label="Pin to the top">${A.ic('pin', 15)}</button><button type="button" class="iconbtn" data-o="dupnote" title="Duplicate" aria-label="Duplicate note">${A.ic('copy', 15)}</button><button type="button" class="iconbtn nt-del" data-o="delnote" title="Delete" aria-label="Delete note">${A.ic('trash', 15)}</button></span>
        <button type="button" class="btn" data-o="notecopy">${A.ic('copy', 14)}Copy text</button><button type="button" class="btn primary" data-o="notetocamp" ${curNoteVar(n).body.trim() ? '' : 'disabled'}>${A.ic('campaigns', 14)}Use in a campaign</button>
      </div></div>`;
}
const ntWarn = warn => warn.length ? `<div class="note" style="margin-top:8px">${A.ic('alert')}<div>${warn.map(w => `<b>${A.esc(w)}</b>`).join(', ')} ${warn.length === 1 ? "isn't a variable and would" : "aren't variables and would"} be sent exactly as written.</div></div>` : '';
/** Message boxes grow with the text, so the whole message is always in view (no box inside a box). */
const grow = el => { if (!el) return; el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px'; };
function openNote(id) {
  const n = NT.notes.find(x => x.id === id); if (!n) return;
  if (isFolder(n)) { openFolder(id); return; }
  NT.sel = id; NT.vi = 0; ntSetBase(n); A.$('#overlay').innerHTML = ntEditor();
  requestAnimationFrame(() => { grow(A.$('#nt-subj')); grow(A.$('#nt-body')); A.$('#nt-body')?.focus(); });
}
function openFolder(id) { NT.folder = id; A.closeOverlay(); A.render(); scrollTo({ top: 0 }); }
function ntPreview() {
  const n = NT.notes.find(x => x.id === NT.sel); if (!n) return '';
  const snd = ntSender(n), v = curNoteVar(n), from = usesSender(`${v.subject} ${v.body}`) ? `, sent by <b>${A.esc(snd.first_name)}</b>` : '';
  return `<div class="pv-who">${A.ic('building', 14)}<span>Shown as <b>${A.esc(cleanCompanyName(SAMPLE.name, SAMPLE))}</b> in ${A.esc(SAMPLE.city)}, ${A.esc(SAMPLE.state)} would get it${from}</span></div>
    ${v.subject ? `<div class="pv-subj">${filledHTML(v.subject, SAMPLE, snd)}</div>` : '<div class="pv-subj faint">No subject</div>'}
    <div class="pv-body">${filledHTML(v.body, SAMPLE, snd) || '<span class="faint">Nothing written yet.</span>'}</div>`;
}
let ntT = 0, ntPending = null, ntLast = 'nt-body', ntBase = null;   // ntBase: the open note's text as last saved
const NT_TEXT = ['title', 'subject', 'body', 'memo', 'variations'];   // variations are compared as JSON text
const ntText = (n, k) => k === 'variations' ? JSON.stringify(n.variations || []) : n[k] ?? '';
const ntSetBase = n => { ntBase = n ? { id: n.id, ...Object.fromEntries(NT_TEXT.map(k => [k, ntText(n, k)])) } : null; };
function ntQueueSave() {
  const n = NT.notes.find(x => x.id === NT.sel); if (!n) return;
  const subject = A.$('#nt-subj').value.replace(/\n/g, ' '), body = A.$('#nt-body').value;
  n.title = A.$('#nt-title').value; n.memo = A.$('#nt-memo').value;
  if (NT.vi > 0 && n.variations?.[NT.vi - 1]) n.variations[NT.vi - 1] = { subject, body }; else { n.subject = subject; n.body = body; }
  ntPending = { id: n.id, ...Object.fromEntries(NT_TEXT.map(k => [k, ntText(n, k)])) };
  A.$('#nt-save').textContent = 'Saving…'; A.$('#nt-count').textContent = `${body.length} characters`;
  const use = document.querySelector('.nt-bar [data-o="notetocamp"]'); if (use) use.disabled = !body.trim();
  const w = A.$('#nt-warn'); if (w) w.innerHTML = ntWarn(ntUnknown(n));
  clearTimeout(ntT); ntT = setTimeout(ntFlush, 600);
}
/** Save the open note: only the fields that changed since the last save (typing then undoing sends nothing). */
async function ntFlush(extra) {
  clearTimeout(ntT);
  const ps = ntPending; ntPending = null;
  const id = ps?.id ?? NT.sel, base = ntBase?.id === id ? ntBase : null;
  const diff = ps ? Object.fromEntries(NT_TEXT.filter(k => !base || ps[k] !== base[k]).map(k => [k, k === 'variations' ? JSON.parse(ps[k]) : ps[k]])) : {};
  const sv = A.$('#nt-save'), saved = () => { if (sv) sv.innerHTML = `<span class="okline">${A.ic('check', 12)}Saved</span>`; };
  if (!Object.keys(diff).length && !extra) { if (ps) saved(); return ps ? NT.notes.find(x => x.id === id) : null; }
  try {
    const r = await A.api('PUT', `/api/notes/${id}`, { ...diff, ...(extra || {}) });
    ntPut(r.note); if (ntBase?.id === id) ntSetBase(r.note); saved();
    // Text edits only change the card itself; stage, pin, business or folder changes can move it.
    if (extra || ntFiltering()) ntRefresh(); else ntRefreshCard(r.note);
    return r.note;
  } catch (e) { A.toast(e.message, 'alert'); return null; }
}
/** Put a note from the server into the list (new or changed), keeping the board's order. */
const ntPut = note => { const i = NT.notes.findIndex(x => x.id === note.id); if (i >= 0) NT.notes[i] = note; else NT.notes.push(note); NT.notes.sort(byOrder); };
async function ntDuplicate(id) {
  if (id === NT.sel) await ntFlush();
  try { const r = await A.api('POST', `/api/notes/${id}/copy`); ntPut(r.note); ntRefresh(); A.toast('Copy added next to the original'); return r.note; }
  catch (e) { A.toast(e.message, 'alert'); return null; }
}
/** Move a note into a folder (or out, with fid null). */
async function ntMove(id, fid) {
  const n = NT.notes.find(x => x.id === id); if (!n || isFolder(n) || (n.folder_id || null) === (fid || null)) return;
  if (id === NT.sel) await ntFlush();
  try { const r = await A.api('PUT', `/api/notes/${id}`, { folder_id: fid || null }); ntPut(r.note); ntRefresh(); const f = fid && NT.notes.find(x => x.id === fid); A.toast(f ? `Moved to ${noteLabel(f)}` : 'Taken out of the folder'); }
  catch (e) { A.toast(e.message, 'alert'); }
}
/** A new folder in a business (and with a note already in it, when made from a note's menu). Opens it with the name ready to type. */
async function ntNewFolder(bid, withNote) {
  try {
    const r = await A.api('POST', '/api/notes', { kind: 'folder', title: 'New folder', business_id: bid || null }); ntPut(r.note);
    if (withNote) { const m = await A.api('PUT', `/api/notes/${withNote}`, { folder_id: r.note.id }); ntPut(m.note); }
    NT.q = ''; NT.tag = 'all'; openFolder(r.note.id);
    setTimeout(() => { const i = A.$('#nt-fname'); i?.focus(); i?.select(); }, 0);
  } catch (e) { A.toast(e.message, 'alert'); }
}
let ntFT = 0;
function ntRenameFolder(v) {
  const f = NT.notes.find(x => x.id === NT.folder); if (!f) return; f.saved ??= f.title; f.title = v;
  clearTimeout(ntFT); ntFT = setTimeout(async () => { if (f.title === f.saved) return; try { const m = (await A.api('PUT', `/api/notes/${f.id}`, { title: f.title })).note; m.saved = m.title; ntPut(m); } catch (e) { A.toast(e.message, 'alert'); } }, 500);
}
function delFolderModal(f) {
  const n = inFolder(f.id).length;
  A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal" data-stop role="dialog" aria-label="Delete folder" style="width:min(440px,100%)"><div class="card-h"><div><h2>Delete the folder “${A.esc(noteLabel(f))}”?</h2><p>${n ? `It holds ${n} note${n === 1 ? '' : 's'}.` : 'It is empty.'}</p></div></div>
    ${n ? `<div class="card-b" style="display:flex;flex-direction:column;gap:8px"><label class="opt sm on"><input type="radio" name="dfnotes" value="keep" checked><div><b>Keep the notes</b><span>They go back on the board, where the folder was</span></div></label><label class="opt sm"><input type="radio" name="dfnotes" value="delete"><div><b>Delete the notes too</b><span>Can't be undone. Campaigns that used them keep their message.</span></div></label></div>` : ''}
    <div class="card-h" style="border-top:1px solid var(--line);border-bottom:0;justify-content:flex-end"><button class="btn" data-act="close">Cancel</button><button class="btn primary danger-btn" data-o="delfolderok" data-fid="${f.id}">${A.ic('trash', 14)}Delete folder</button></div></div></div>`;
}
/** Delete a business, from the Playbook or Sender profiles. Says what happens to its notes and profiles first. */
function delBizModal(bid) {
  const bz = (OS.businesses || []).find(x => x.id === bid); if (!bz) return;
  const nn = NT.loaded ? NT.notes.filter(n => n.business_id === bid && !isFolder(n)).length : null, np = OS.senders.filter(s => s.business_id === bid).length;
  A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal" data-stop role="dialog" aria-label="Delete business" style="width:min(480px,100%)"><div class="card-h"><div><h2>Delete “${A.esc(bz.name)}”?</h2><p>The business is removed from the Playbook, Sender profiles and the New campaign form.</p></div></div>
    <div class="card-b" style="display:flex;flex-direction:column;gap:8px">
      ${nn !== 0 ? `<label class="opt sm on"><input type="radio" name="dbnotes" value="keep" checked><div><b>Keep its ${nn == null ? '' : `${nn} `}note${nn === 1 ? '' : 's'}</b><span>They move to General, for any business</span></div></label><label class="opt sm"><input type="radio" name="dbnotes" value="delete"><div><b>Delete its note${nn === 1 ? '' : 's'} too</b><span>Can't be undone. Campaigns that used them keep their message.</span></div></label>` : ''}
      ${np ? `<div class="note">${A.ic('alert')}<div>Its <b>${np} sender profile${np === 1 ? '' : 's'}</b> ${np === 1 ? 'is' : 'are'} removed too. Past sends still show who they came from. If a running campaign sends as one, pause that campaign first.</div></div>` : ''}
      <div class="help" id="db-err" style="color:var(--bad)"></div></div>
    <div class="card-h" style="border-top:1px solid var(--line);border-bottom:0;justify-content:flex-end"><button class="btn" data-act="close">Cancel</button><button class="btn primary danger-btn" data-o="delbizok" data-bid="${bid}">${A.ic('trash', 14)}Delete business</button></div></div></div>`;
}
async function delBizGo(btn) {
  const bid = +btn.dataset.bid, notes = document.querySelector('[name="dbnotes"]:checked')?.value || 'keep'; btn.disabled = true;
  try {
    const r = await A.api('DELETE', `/api/businesses/${bid}?notes=${notes}&profiles=remove`);
    OS.businesses = OS.businesses.filter(x => x.id !== bid);
    if (String(NT.biz) === String(bid)) NT.biz = 'all';
    A.closeOverlay(); await loadOutreach();
    // Its notes move to General or go, as on the server; no need to read every note again.
    if (NT.loaded) { NT.notes = notes === 'delete' ? NT.notes.filter(n => n.business_id !== bid) : NT.notes.map(n => n.business_id === bid ? { ...n, business_id: null } : n); NT.notes.sort(byOrder); }
    A.render();
    A.toast(`Business deleted${r.profiles ? ` with ${r.profiles} profile${r.profiles === 1 ? '' : 's'}` : ''}`);
  } catch (e) { const el = A.$('#db-err'); if (el) el.textContent = e.message; btn.disabled = false; }
}

/* small menus for a card, a folder or a business, opened from their ⋯ / pencil buttons */
function ntMenuClose() { document.querySelector('.pbmenu')?.remove(); }
function ntMenuOpen(btn, html) {
  ntMenuClose();
  const m = document.createElement('div'); m.className = 'menu pbmenu'; m.setAttribute('role', 'menu'); m.innerHTML = html; document.body.appendChild(m);
  const r = btn.getBoundingClientRect(), w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w)) + 'px';
  m.style.top = (r.bottom + 6 + h > innerHeight - 8 ? Math.max(8, r.top - h - 6) : r.bottom + 6) + 'px';
  m.querySelector('button')?.focus({ preventScroll: true });
}
function noteMenu(btn, id) {
  const n = NT.notes.find(x => x.id === id); if (!n) return;
  const mi = (act, icon, label, extra = '') => `<button role="menuitem" data-nmact="${act}" data-nid="${id}" ${extra}>${A.ic(icon, 14)}${label}</button>`;
  if (isFolder(n)) { ntMenuOpen(btn, mi('open', 'folder', 'Open') + mi('rename', 'edit', 'Rename') + mi('pin', 'pin', n.pinned ? 'Unpin' : 'Pin to the top') + `<button role="menuitem" class="danger" data-nmact="delfolder" data-nid="${id}">${A.ic('trash', 14)}Delete folder</button>`); return; }
  const fs = folderOpts(n).filter(f => f.id !== n.folder_id);
  ntMenuOpen(btn, mi('open', 'edit', 'Open') + mi('dup', 'copy', 'Duplicate') + mi('pin', 'pin', n.pinned ? 'Unpin' : 'Pin to the top')
    + `<span class="menu-lbl">Move to folder</span>${fs.map(f => mi(`move:${f.id}`, 'folder', A.esc(noteLabel(f)))).join('')}${n.folder_id ? mi('out', 'back', 'Take out of the folder') : ''}${mi('newfolder', 'plus', 'New folder with this note')}`
    + `<button role="menuitem" class="danger" data-nmact="del" data-nid="${id}">${A.ic('trash', 14)}Delete</button>`);
}
function bizMenu(btn, bid) {
  ntMenuOpen(btn, `<button role="menuitem" data-bmact="rename" data-bid="${bid}">${A.ic('edit', 14)}Rename business</button><button role="menuitem" class="danger" data-bmact="delete" data-bid="${bid}">${A.ic('trash', 14)}Delete business</button>`);
}
async function noteMenuAct(act, id) {
  ntMenuClose();
  const n = NT.notes.find(x => x.id === id); if (!n) return;
  if (act === 'open') return openNote(id);
  if (act === 'dup') return ntDuplicate(id);
  if (act === 'pin') { try { ntPut((await A.api('PUT', `/api/notes/${id}`, { pinned: !n.pinned })).note); ntRefresh(); } catch (e) { A.toast(e.message, 'alert'); } return; }
  if (act === 'out') return ntMove(id, null);
  if (act.startsWith('move:')) return ntMove(id, +act.slice(5));
  if (act === 'newfolder') return ntNewFolder(n.business_id, id);
  if (act === 'rename') { if (NT.folder !== id) openFolder(id); setTimeout(() => { const i = A.$('#nt-fname'); i?.focus(); i?.select(); }, 0); return; }
  if (act === 'delfolder') return delFolderModal(n);
  if (act === 'del') { NT.sel = id; delNoteModal(n); }
}
function delNoteModal(n) {
  A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal" data-stop role="dialog" aria-label="Delete note" style="width:min(420px,100%)"><div class="card-h"><div><h2>Delete “${A.esc(noteLabel(n))}”?</h2><p>This can't be undone. Campaigns that used it keep their message.</p></div></div>
    <div class="card-h" style="border-top:1px solid var(--line);border-bottom:0;justify-content:flex-end"><button class="btn" data-act="close">Cancel</button><button class="btn primary danger-btn" data-o="delnoteok">${A.ic('trash', 14)}Delete</button></div></div></div>`;
}
function noteToCampaignModal(n0) {
  const n = { ...n0, ...curNoteVar(n0) }, multi = noteVars(n0).length > 1;
  const live = OS.campaigns.filter(c => c.status !== 'archived');
  A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal" data-stop role="dialog" aria-label="Use in a campaign">
    <div class="card-h"><div><h2>Use “${A.esc(n.title || 'this note')}”${multi ? ` (variation ${vLetter(NT.vi)})` : ''} in a campaign</h2><p>Replaces the campaign's subject and message. Sends already made keep the version they used.</p></div><button class="btn ghost sm" data-act="close" aria-label="Close">${A.ic('x')}</button></div>
    <div class="card-b" style="display:flex;flex-direction:column;gap:8px">
      ${live.map((c, i) => `<label class="opt sm ${i === 0 ? 'on' : ''}"><input type="radio" name="ntcamp" value="${c.id}" ${i === 0 ? 'checked' : ''}><div><b>${A.esc(c.name)}</b><span>${CSTATUS[c.status][0]} · subject now: ${A.esc((c.subject || '—').slice(0, 60))}</span></div></label>`).join('')}
      <label class="opt sm ${live.length ? '' : 'on'}"><input type="radio" name="ntcamp" value="new" ${live.length ? '' : 'checked'}><div><b>New campaign</b><span>Creates a draft campaign with this message</span></div></label>
      ${n.subject ? '' : `<div class="note neutral">${A.ic('alert')}<div>This note has no subject line, so the campaign keeps its current subject.</div></div>`}
      <div class="help" id="ntc-err" style="color:var(--bad)"></div></div>
    <div class="card-h" style="border-top:1px solid var(--line);border-bottom:0;justify-content:flex-end"><button class="btn" data-act="close">Cancel</button><button class="btn primary" data-o="notetocampok">Use this message</button></div></div></div>`;
}

/* drag to reorder cards, drop a note on a folder, or rest it on another note to make a folder (mouse and touch) */
const ntDrag = { justDropped: false };
function ntPointerDown(e) {
  const card = e.target.closest('.desk .paper[data-note]');
  if (!card || e.button > 0 || e.target.closest('.pacts, button, input, a') || ntFiltering()) return;   // reorder the full board only
  Object.assign(ntDrag, { card, x: e.clientX, y: e.clientY, started: false, touch: e.pointerType === 'touch', armed: e.pointerType !== 'touch', target: null, merge: null, mergeReady: false });
  if (ntDrag.touch) ntDrag.timer = setTimeout(() => { ntDrag.armed = true; card.classList.add('paper-lift'); navigator.vibrate?.(8); }, 280);   // long-press on phones, so the page still scrolls
}
function ntStart(e) {
  const r = ntDrag.card.getBoundingClientRect();
  const g = ntDrag.card.cloneNode(true); g.classList.add('paper-ghost'); g.style.width = r.width + 'px'; g.style.height = r.height + 'px';
  document.body.appendChild(g);
  const deskEl = ntDrag.card.parentNode;
  Object.assign(ntDrag, { started: true, ghost: g, offX: e.clientX - r.left, offY: e.clientY - r.top, isNote: ntDrag.card.dataset.kind !== 'folder',
    // Folders don't nest, so cards only merge on the board, not inside a folder.
    canMerge: ntDrag.card.dataset.kind !== 'folder' && /^biz:/.test(deskEl.dataset.desk || ''),
    order: [...deskEl.querySelectorAll(':scope > .paper[data-note]')].map(x => +x.dataset.note) });   // to put things back on Undo
  ntDrag.card.classList.add('paper-placeholder'); ntDrag.card.classList.remove('paper-lift'); document.body.classList.add('dragging-notes');
  ntMenuClose();
}
/** Slide the other cards to their new places instead of letting them jump. */
function ntFlip(parent, move) {
  const els = [...parent.children].filter(el => el !== ntDrag.card), before = new Map(els.map(el => [el, el.getBoundingClientRect()]));
  move();
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (const el of els) { const a = before.get(el), b = el.getBoundingClientRect(), dx = a.left - b.left, dy = a.top - b.top; if (dx || dy) el.animate?.([{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }], { duration: 180, easing: 'cubic-bezier(.2,.7,.3,1)' }); }
}
function ntSetTarget(el) {
  if (ntDrag.target === el) return;
  ntDrag.target?.classList.remove('drop-on'); ntDrag.target = el; el?.classList.add('drop-on');
}
/** Resting on a note: it grows, and after a moment shows it will become a folder. Moving off cancels. */
function ntSetMerge(el) {
  if (ntDrag.merge === el) return;
  clearTimeout(ntDrag.mergeT);
  const old = ntDrag.merge; if (old) { old.classList.remove('merge-arm', 'merge-ready'); old.querySelector('.merge-hint')?.remove(); }
  ntDrag.ghost?.classList.remove('ghost-merge');
  Object.assign(ntDrag, { merge: el, mergeReady: false });
  if (!el) return;
  el.classList.add('merge-arm');
  ntDrag.mergeT = setTimeout(() => {
    if (ntDrag.merge !== el) return;
    ntDrag.mergeReady = true; el.classList.add('merge-ready'); ntDrag.ghost?.classList.add('ghost-merge');
    el.insertAdjacentHTML('beforeend', `<span class="merge-hint">${A.ic('folder', 15)}Let go to make a folder</span>`);
    navigator.vibrate?.(12);
  }, MERGE_MS);
}
function ntPointerMove(e) {
  if (!ntDrag.card) return;
  if (!ntDrag.started) {
    const d = Math.hypot(e.clientX - ntDrag.x, e.clientY - ntDrag.y);
    if (!ntDrag.armed) { if (d > 8) { clearTimeout(ntDrag.timer); ntDrag.card = null; } return; }
    if (d < 6) return;
    ntStart(e);
  }
  ntDrag.ghost.style.transform = `translate(${e.clientX - ntDrag.offX}px, ${e.clientY - ntDrag.offY}px) rotate(2deg) scale(${ntDrag.mergeReady ? .9 : 1.03})`;
  const under = document.elementFromPoint(e.clientX, e.clientY);
  // A note over the middle of a folder goes into it; over "Playbook" (inside a folder) it comes out.
  const fold = ntDrag.isNote && under?.closest('.desk .paper[data-kind="folder"]');
  if (fold && fold !== ntDrag.card) { const r = fold.getBoundingClientRect(); if (e.clientX > r.left + r.width * 0.2 && e.clientX < r.right - r.width * 0.2) { ntSetMerge(null); ntSetTarget(fold); return; } }
  const out = ntDrag.isNote && under?.closest('[data-ntdrop="out"]');
  if (out) { ntSetMerge(null); ntSetTarget(out); return; }
  ntSetTarget(null);
  const over = under?.closest('.desk .paper[data-note]');
  if (over && over !== ntDrag.card && over.parentNode === ntDrag.card.parentNode) {
    const zone = dropZone(over.getBoundingClientRect(), e.clientX, e.clientY, ntDrag.canMerge && over.dataset.kind !== 'folder');
    if (zone === 'merge') ntSetMerge(over);
    else {
      ntSetMerge(null);
      const before = zone === 'after' ? over.nextSibling : over;
      if (before !== ntDrag.card && before !== ntDrag.card.nextSibling) ntFlip(over.parentNode, () => over.parentNode.insertBefore(ntDrag.card, before));
    }
  } else ntSetMerge(null);
  const edge = 70; if (e.clientY < edge) scrollBy(0, -12); else if (e.clientY > innerHeight - edge) scrollBy(0, 12);
}
async function ntPointerUp() {
  clearTimeout(ntDrag.timer);
  const d = ntDrag; if (!d.card) return;
  d.card.classList.remove('paper-lift');
  if (!d.started) { d.card = null; return; }
  const merge = d.mergeReady ? d.merge : null; ntSetMerge(null);
  d.ghost.remove(); d.card.classList.remove('paper-placeholder'); document.body.classList.remove('dragging-notes');
  ntDrag.justDropped = true; setTimeout(() => { ntDrag.justDropped = false; }, 60);
  const id = +d.card.dataset.note, deskEl = d.card.parentNode, tgt = d.target; ntSetTarget(null); d.card = null;
  if (merge) { await ntMergeNotes(+merge.dataset.note, id, d.order); return; }
  if (tgt) { await ntMove(id, tgt.dataset.ntdrop === 'out' ? null : +tgt.dataset.note); return; }
  // Only this board's (or folder's) cards get new places; the server writes only the ones that moved.
  const ids = [...deskEl.querySelectorAll(':scope > .paper[data-note]')].map(x => +x.dataset.note);
  if (ids.join() === d.order.join()) return;   // dropped back where it was: nothing to save
  ids.forEach((nid, i) => { const n = NT.notes.find(x => x.id === nid); if (n) n.position = i; });
  NT.notes.sort(byOrder); ntRefresh();   // pinned cards stay first
  try { await A.api('PUT', '/api/notes/order', { ids }); } catch (e) { A.toast(e.message, 'alert'); }
}
/** Two notes dropped on each other become a folder in the place of the one dropped on. One request; Undo puts them back. */
async function ntMergeNotes(targetId, dragId, order) {
  const t = NT.notes.find(x => x.id === targetId), d = NT.notes.find(x => x.id === dragId); if (!t || !d) return;
  if (NT.sel === targetId || NT.sel === dragId) await ntFlush();
  try {
    const r = await A.api('POST', '/api/notes', { kind: 'folder', title: folderName(t.title, d.title), note_ids: [targetId, dragId] });
    ntPut(r.note); (r.moved || []).forEach(ntPut); ntRefresh();
    const el = document.querySelector(`.desk .paper[data-note="${r.note.id}"]`); el?.classList.add('folder-pop'); setTimeout(() => el?.classList.remove('folder-pop'), 500);
    ntActionToast(`Folder “${noteLabel(r.note)}” made`, [['Rename', 'ntfrename', r.note.id], ['Undo', 'ntfundo', r.note.id]]);
    NT.undo = { folder: r.note.id, order };
  } catch (e) { A.toast(e.message, 'alert'); }
}
/** Undo a folder made by dragging: the folder goes, its notes come back in their old places. */
async function ntUndoFolder(fid) {
  const u = NT.undo; if (!u || u.folder !== fid) return;
  NT.undo = null;
  try {
    await A.api('DELETE', `/api/notes/${fid}`);
    const f = NT.notes.find(x => x.id === fid);
    NT.notes = NT.notes.filter(x => x.id !== fid);
    for (const n of NT.notes) if (n.folder_id === fid) { n.folder_id = null; n.position = f?.position ?? 0; }
    u.order.forEach((nid, i) => { const n = NT.notes.find(x => x.id === nid); if (n) n.position = i; });
    NT.notes.sort(byOrder); ntRefresh();
    await A.api('PUT', '/api/notes/order', { ids: u.order });
    A.toast('Folder undone');
  } catch (e) { A.toast(e.message, 'alert'); }
}
/** A toast with buttons (Rename, Undo). It stays a little longer, so there's time to press them. */
function ntActionToast(msg, acts) {
  A.toast(msg);
  const t = A.$('#toast'); if (!t) return;
  t.insertAdjacentHTML('beforeend', acts.map(([l, o, id]) => `<button class="toast-act" data-o="${o}" data-fid="${id}">${l}</button>`).join(''));
  clearTimeout(A.toast.t); A.toast.t = setTimeout(() => t.classList.remove('show'), 7000);
}

/* ------------------------------------------------------------------ sender profiles */
// Sender profiles page state: search, and which business sections are folded (kept for this browser session).
const SP = { q: '', show: 'all', biz: 'all', sel: new Set(), open: new Set(), menu: null, av: new Set(), folded: (() => { try { return new Set(JSON.parse(sessionStorage.getItem('lh-sp-fold') || '[]')); } catch { return new Set(); } })() };
// Avatar cards start closed each time you come to the page; one you open stays open while you work there.
const spAvToggle = k => { SP.av.has(k) ? SP.av.delete(k) : SP.av.add(k); };
addEventListener('hashchange', e => { if (!/#senders\b/.test(e.oldURL || '')) { SP.av.clear(); SP.menu = null; } });
const spFold = k => { SP.folded.has(k) ? SP.folded.delete(k) : SP.folded.add(k); try { sessionStorage.setItem('lh-sp-fold', JSON.stringify([...SP.folded])); } catch { /* fine */ } };
// 555-0100 to 555-0199 are reserved fictional numbers: a profile with one still needs its real phone.
const fakePhone = ph => /555[\s.-]?01\d\d\b/.test(String(ph || '').replace(/\D/g, '').replace(/^1?(\d{3})(\d{3})(\d{4})$/, '$1 $2-$3'));
function sendersView() {
  if (!OS.loaded) { loadOutreach().then(() => A.currentView() === 'senders' && A.render()); return loading(); }
  const total = OS.senders.length;
  return `<div class="head"><div><h1>Sender profiles</h1></div>
    <div class="row"><button class="btn" data-o="newbiz">${A.ic('plus', 14)}Add business</button></div></div>
  ${total ? `<div class="sp-stats" id="sp-stats">${spStatsHTML()}</div>` : ''}
  ${total > 6 ? `<div class="card sp-bar" id="sp-bar">${spBar()}</div>` : ''}
  <div id="sp-list">${spList()}</div><div id="sp-bulk">${spBulk()}</div>`;
}
/** The page's numbers: businesses, avatars, emails, today's sends, and phones still to replace. */
function spStatsHTML() {
  const f = A.fmt, L = new Map((OS.limits?.senders || []).map(x => [x.id, x])), ss = OS.senders;
  const today = ss.reduce((n, s) => n + (L.get(s.id)?.today || 0), 0), cap = ss.reduce((n, s) => n + profCap(s), 0), fake = ss.filter(s => fakePhone(s.phone)).length;
  const avs = (OS.avatars || []).filter(a => bizName(a.business_id)).length, biz = (OS.businesses || []).length;
  const tile = (v, l, extra = '', attr = '') => `<div class="sps-t" ${attr}><b class="num">${v}</b><span>${l}</span>${extra}</div>`;
  return tile(f(biz), `business${biz === 1 ? '' : 'es'}`) + tile(f(avs), `avatar${avs === 1 ? '' : 's'}`) + tile(f(ss.length), `email${ss.length === 1 ? '' : 's'}`)
    + tile(f(today), `of ${f(cap)} forms sent today`, `<i class="sps-bar"><u style="width:${cap ? Math.min(100, today / cap * 100).toFixed(1) : 0}%"></u></i>`)
    + (fake ? `<button class="sps-t warn" data-o="spfake" title="Show the profiles with a 555-01xx placeholder phone">${`<b class="num">${f(fake)}</b><span>placeholder phone${fake === 1 ? '' : 's'} to replace</span>`}</button>` : '');
}
const spUsedIds = () => new Set(OS.campaigns.filter(c => c.status !== 'archived').flatMap(c => [...campSenderIds(c), ...(c.variants || []).map(v => v.sender_id)]));
const SP_SHOW = [['all', 'All'], ['used', 'In campaigns'], ['unused', 'Not used'], ['fake', 'Placeholder phone']];
const spMatch = (s, u) => { const q = SP.q.trim().toLowerCase();
  return (!q || `${s.label} ${s.first_name} ${s.last_name} ${s.email} ${s.phone}`.toLowerCase().includes(q))
    && (SP.biz === 'all' || String(s.business_id && bizName(s.business_id) ? s.business_id : 'none') === SP.biz)
    && (SP.show === 'all' || (SP.show === 'used' ? u.has(s.id) : SP.show === 'unused' ? !u.has(s.id) : fakePhone(s.phone))); };
const spFiltering = () => !!SP.q.trim() || SP.biz !== 'all' || SP.show !== 'all';
/** Search, business, status, and how many profiles match: one toolbar. */
function spBar() {
  const u = spUsedIds(), n = { all: OS.senders.length, used: OS.senders.filter(s => u.has(s.id)).length, unused: OS.senders.filter(s => !u.has(s.id)).length, fake: OS.senders.filter(s => fakePhone(s.phone)).length };
  const groups = byBusiness(OS.senders, 'Other profiles').filter(g => g.items.length);
  const shown = OS.senders.filter(s => spMatch(s, u)).length;
  return `<div class="lsearch sp-q">${A.ic('find', 15)}<input id="sp-q" placeholder="Search name, email or phone" value="${A.esc(SP.q)}" autocomplete="off">${SP.q ? `<button class="sp-qx" data-o="spqclear" aria-label="Clear search">${A.ic('x', 12)}</button>` : ''}</div>
    ${groups.length > 1 ? `<select class="input sp-sel" id="sp-biz" aria-label="Business"><option value="all">All businesses</option>${groups.map(g => `<option value="${g.id ?? 'none'}" ${SP.biz === String(g.id ?? 'none') ? 'selected' : ''}>${A.esc(g.name)} (${A.fmt(g.items.length)})</option>`).join('')}</select>` : ''}
    <select class="input sp-sel" id="sp-show" aria-label="Show"><option value="all">Any status</option>${[['used', 'In campaigns'], ['unused', 'Not used yet'], ['fake', 'Placeholder phone']].filter(([k]) => n[k]).map(([k, l]) => `<option value="${k}" ${SP.show === k ? 'selected' : ''}>${l} (${A.fmt(n[k])})</option>`).join('')}</select>
    <span class="sp-count">${spFiltering() ? `<b class="num">${A.fmt(shown)}</b> of ${A.fmt(n.all)} profiles<button class="linkbtn" data-o="spclear">Clear filters</button>` : `<b class="num">${A.fmt(n.all)}</b> profiles`}</span>`;
}
const spRefresh = () => { A.$('#sp-list').innerHTML = spList(); const sst = A.$('#sp-stats'); if (sst) sst.innerHTML = spStatsHTML(); const bar = A.$('#sp-bar'); if (bar) { const q = A.$('#sp-q'), at = q && document.activeElement === q ? q.selectionStart : null; bar.innerHTML = spBar(); if (at != null) { const n = A.$('#sp-q'); n.focus(); n.setSelectionRange(at, at); } } A.$('#sp-bulk').innerHTML = spBulk(); };
/** Selected profiles: set one daily limit on all of them, or remove them. */
function spBulk() {
  const n = SP.sel.size; if (!n) return '';
  return `<div class="sp-bulkbar"><b class="num">${A.fmt(n)} selected</b><span class="sp-bulk-lim"><span>Daily limit</span><input class="input" id="sp-blim" type="number" min="1" max="1000" placeholder="40"><button class="btn sm" data-o="spbulklim">Set</button></span><button class="btn sm ghost danger-out" data-o="spbulkdel">${A.ic('trash', 13)}Remove</button><button class="linkbtn muted" data-o="spbulknone">Clear</button></div>`;
}
const SP_PAGE = 20;
// Avatar colours: by the avatar's place in its business, so neighbouring cards never share one.
const AV_HUES = ['#0B7A53', '#2563D4', '#C8460A', '#7A4FE0', '#0E7490', '#B4236B', '#B57A00', '#4F5B6E'];
const CHEV = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
/** Today's sends and limits, campaigns and placeholder phones, for a set of profiles. */
function spStats(list, used) {
  const L = new Map((OS.limits?.senders || []).map(x => [x.id, x]));
  let today = 0, cap = 0, fake = 0; const camps = new Set();
  for (const s of list) { const l = L.get(s.id); today += l ? l.today : 0; cap += profCap(s); if (fakePhone(s.phone) || normPhone(s.phone).error) fake++; for (const c of used(s.id)) camps.add(c.id); }
  return { today, cap, fake, camps: camps.size, n: list.length };
}
function spList() {
  const used = id => OS.campaigns.filter(c => c.status !== 'archived' && (campSenderIds(c).includes(id) || (c.variants || []).some(v => v.sender_id === id)));
  const u = spUsedIds(), q = spFiltering(), match = s => spMatch(s, u), f = A.fmt;
  // One email of an avatar (or one profile not in an avatar), as a row.
  const row = (s, inAv = false) => {
    const cs = used(s.id), name = [s.first_name, s.last_name].filter(Boolean).join(' '), L = (OS.limits?.senders || []).find(x => x.id === s.id);
    return `<div class="sprow ${SP.sel.has(s.id) ? 'sel' : ''}" data-o="editsender" data-sid="${s.id}" title="Edit this profile" role="button" tabindex="0">
      <span class="spcb ${SP.sel.has(s.id) ? 'on' : ''}" data-spsel="${s.id}" role="checkbox" aria-checked="${SP.sel.has(s.id)}" aria-label="Select ${A.esc(s.email)}" title="Select"><i>${A.ic('check', 12)}</i></span>
      <span class="sprow-id">${inAv ? `<b>${A.esc(s.email)}</b><small>${A.esc(s.label || name)}</small>` : `<b>${A.esc(s.label || name)}</b><small>${A.esc(s.email)}</small>`}</span>
      <span class="sprow-c">${normPhone(s.phone).error ? `<span class="sp-fake" title="${A.esc(normPhone(s.phone).error)} Edit the profile to fix it.">${A.ic('alert', 12)}Check phone: ${A.esc(s.phone || 'none')}</span>` : fakePhone(s.phone) ? `<span class="sp-ph fake" title="555-01xx numbers are placeholders. Edit the profile to set its real phone">${A.ic('phone', 12)}${A.esc(s.phone)}</span>` : `<span class="sp-ph">${A.ic('phone', 12)}${A.esc(s.phone)}</span>`}</span>
      <span class="sprow-l"><b class="num">${f(L ? L.today : 0)}</b> of ${f(profCap(s))} today</span>
      <span class="sprow-u ${cs.length ? 'on' : ''}" title="${A.esc(cs.map(c => c.name).join(', '))}">${cs.length ? `${cs.length} campaign${cs.length === 1 ? '' : 's'}` : 'Not used yet'}</span>
      <span class="sprow-e"><button class="sp-dup" data-o="dupsender" data-sid="${s.id}" title="Duplicate: a new profile with the same business details" aria-label="Duplicate ${A.esc(s.email)}">${A.ic('copy', 13)}</button><span class="sp-edit">${A.ic('edit', 13)}Edit</span></span></div>`;
  };
  const rowsCard = (list, ok, noun, inAv) => { const vis = SP.open.has(ok) || q ? list : list.slice(0, SP_PAGE);
    return `<div class="sprows">${vis.map(x => row(x, inAv)).join('')}${vis.length < list.length ? `<button class="sp-more" data-spopen="${ok}">Show all ${f(list.length)} ${noun}</button>` : ''}</div>`; };
  const groups = byBusiness(OS.senders, 'Other profiles');
  if (!groups.length) return `<div class="card"><div class="empty"><b>Start with your business</b>Add the business you do outreach for, then the people who send for it.<div style="margin-top:14px"><button class="btn primary" data-o="newbiz">${A.ic('plus', 14)}Add business</button></div></div></div>`;
  const out = groups.map(g => {
    const k = String(g.id ?? 'none'), shown = g.items.filter(match), folded = !q && SP.folded.has(k);
    if (q && !shown.length) return '';
    const avs = g.id != null ? avatarsOf(g.id) : [], allSel = shown.length && shown.every(s => SP.sel.has(s.id)), st = spStats(g.items, used);
    // Avatar cards, then the profiles in no avatar as one more card. Opening a card shows its emails under its row.
    const cards = [...avs.map((a, i) => ({ key: `a${a.id}`, a, hue: AV_HUES[i % AV_HUES.length], name: avName(a), all: g.items.filter(s => s.avatar_id === a.id) })),
      { key: `n${k}`, a: null, hue: 'var(--idle)', name: avs.length ? 'Not in an avatar' : 'Profiles', all: g.items.filter(s => !avs.some(a => a.id === s.avatar_id)) }]
      .map(c => ({ ...c, list: shown.filter(s => c.all.includes(s)) })).filter(c => (c.a && !q) || c.list.length);
    const card = c => {
      const open = SP.av.has(c.key), S = spStats(c.all, used), pct = S.cap ? Math.min(100, Math.round(S.today / S.cap * 100)) : 0;
      const sel = c.list.length && c.list.every(s => SP.sel.has(s.id));
      const acts = c.a ? `<div class="avc-acts"><button class="iconbtn sm" data-o="avemails" data-aid="${c.a.id}" title="Add emails" aria-label="Add emails to ${A.esc(c.name)}">${A.ic('plus', 14)}</button><button class="iconbtn sm" data-o="editav" data-aid="${c.a.id}" title="Rename" aria-label="Rename ${A.esc(c.name)}">${A.ic('edit', 13)}</button><button class="iconbtn sm avc-del" data-o="delav" data-aid="${c.a.id}" title="Delete avatar" aria-label="Delete ${A.esc(c.name)}">${A.ic('trash', 13)}</button></div>` : '';
      return `<article class="avc ${open ? 'open' : ''} ${c.a ? '' : 'loose'}" style="--avc:${c.hue}">
        <button class="avc-main" data-avtoggle="${c.key}" aria-expanded="${open}">
          <span class="avc-pic">${c.a ? A.esc(initials(c.a)) : A.ic('senders', 18)}</span>
          <span class="avc-id"><b>${A.esc(c.name)}</b><small>${c.all.length ? `${f(c.all.length)} email${c.all.length === 1 ? '' : 's'}${q ? ` · ${f(c.list.length)} match${c.list.length === 1 ? '' : 'es'}` : ''}` : 'No emails yet'}</small></span>
          <span class="avc-chev">${CHEV}</span></button>
        ${c.all.length ? `<div class="avc-meter" title="${A.esc(`${f(S.today)} of ${f(S.cap)} forms sent today`)}"><div class="avc-bar"><i style="width:${pct}%"></i></div><span><b class="num">${f(S.today)}</b> of ${f(S.cap)} today</span></div>
        <div class="avc-tags"><span class="avc-tag ${S.camps ? 'on' : ''}">${S.camps ? `${S.camps} campaign${S.camps === 1 ? '' : 's'}` : 'Not in a campaign'}</span>${S.fake ? `<span class="avc-tag warn" title="Placeholder (555-01xx) or unusable phones to replace">${A.ic('phone', 11)}${f(S.fake)} to replace</span>` : ''}</div>` : `<button class="avc-empty" data-o="avemails" data-aid="${c.a.id}">${A.ic('plus', 13)}Add ${A.esc(c.a.first_name)}’s emails</button>`}
        <div class="avc-foot">${c.list.length > 1 ? `<button class="linkbtn muted" data-spselgrp="${c.key}" data-bk="${k}">${sel ? 'Clear selection' : `Select ${c.list.length === c.all.length ? 'all' : 'shown'}`}</button>` : '<span></span>'}${acts}</div>
      </article>${open && c.list.length ? `<div class="avc-panel" style="--avc:${c.hue}"><div class="avc-ph"><b>${A.esc(c.name)}</b><span>${f(c.list.length)} ${c.a ? 'email' : 'profile'}${c.list.length === 1 ? '' : 's'}</span><button class="iconbtn sm" data-avtoggle="${c.key}" aria-label="Close">${A.ic('x', 13)}</button></div>${rowsCard(c.list, `${k}:${c.key}`, c.a ? 'emails' : 'profiles', !!c.a)}</div>` : ''}`;
    };
    const menuOpen = SP.menu === k;
    const menu = g.id != null ? `<div class="kebab spk"><button class="iconbtn" data-spmenu="${k}" aria-label="More for ${A.esc(g.name)}" aria-haspopup="menu" aria-expanded="${menuOpen}">${A.ic('dots', 16)}</button>${menuOpen ? `<div class="menu" role="menu">
        <button role="menuitem" data-o="newsender" data-bid="${g.id}">${A.ic('plus', 14)}Add one profile</button>
        <button role="menuitem" data-o="addpeople" data-bid="${g.id}">${A.ic('plus', 14)}Add several people</button>
        ${g.items.length > 1 ? `<button role="menuitem" data-o="editallbiz" data-bid="${g.id}">${A.ic('edit', 14)}Edit all profiles</button>` : ''}
        <button role="menuitem" data-o="renamebiz" data-bid="${g.id}">${A.ic('edit', 14)}Rename business</button>
        <button role="menuitem" class="danger" data-o="delbiz" data-bid="${g.id}">${A.ic('trash', 14)}Delete business</button></div>` : ''}</div>` : '';
    const pctB = st.cap ? Math.min(100, st.today / st.cap * 100).toFixed(1) : 0;
    return `<section class="bizsec ${folded ? 'folded' : ''}">
    <div class="bizsec-h">
      <button class="bizsec-t" data-spfold="${k}" aria-expanded="${!folded}" title="${folded ? 'Show' : 'Hide'} ${A.esc(g.name)}"><span class="bizsec-chev">${CHEV}</span><i class="bizav lg">${A.esc(g.id == null ? '•' : bizInitials(g.name))}</i><h2>${A.esc(g.name)}</h2></button>
      ${g.items.length ? `<div class="bizsec-stats">${avs.length ? `<span class="bzs"><b class="num">${f(avs.length)}</b> avatar${avs.length === 1 ? '' : 's'}</span>` : ''}<span class="bzs"><b class="num">${f(g.items.length)}</b> email${g.items.length === 1 ? '' : 's'}</span><span class="bzs bzs-day" title="${A.esc(`${f(st.today)} of ${f(st.cap)} forms sent today`)}"><b class="num">${f(st.today)}</b> of ${f(st.cap)} today<i class="bzs-bar"><u style="width:${pctB}%"></u></i></span>${q ? `<span class="bzs"><b class="num">${f(shown.length)}</b> match${shown.length === 1 ? '' : 'es'}</span>` : ''}</div>` : '<div class="bizsec-stats"><span class="bzs">No profiles yet</span></div>'}
      <div class="bizsec-a">${!folded && shown.length > 1 ? `<button class="linkbtn muted sp-selall" data-spselall="${k}">${allSel ? 'Clear selection' : `Select ${shown.length === g.items.length ? 'all' : 'shown'}`}</button>` : ''}${g.id != null ? `<button class="btn sm primary" data-o="newav" data-bid="${g.id}" title="A person who sends for this business, with as many emails as you like">${A.ic('plus', 13)}Add avatar</button>${menu}` : ''}</div></div>
    ${folded ? '' : cards.length ? `<div class="avgrid">${cards.map(card).join('')}</div>` : `<button class="sp-empty" data-o="newav" data-bid="${g.id ?? ''}">${A.ic('plus', 14)}Add the first ${A.esc(g.name)} avatar</button>`}</section>`;
  }).join('');
  return out || `<div class="card"><div class="empty"><b>No profiles match these filters</b><button class="linkbtn" data-o="spclear">Clear filters</button></div></div>`;
}
/** Set the same phone, daily limit, company or website on every profile of a business. Only filled-in fields change. */
function editAllModal(bid) {
  const bz = OS.businesses.find(x => x.id === bid), ss = OS.senders.filter(s => s.business_id === bid), first = ss[0] || {};
  A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal" data-stop role="dialog" aria-label="Edit all profiles" style="max-width:520px">
    <div class="card-h"><div><h2>Edit all ${A.esc(bz?.name || '')} profiles</h2><p>Sets the same value on all ${ss.length} profiles. Leave a field empty to keep each profile’s own.</p></div><button class="btn ghost sm" data-act="close" aria-label="Close">${A.ic('x')}</button></div>
    <div class="card-b" style="display:flex;flex-direction:column;gap:14px">
      <div class="field"><label for="ea-phone">Phone</label><input class="input" id="ea-phone" type="tel" placeholder="${A.esc(fakePhone(first.phone) ? '(512) 555-1234' : first.phone || '')}" autocomplete="off"><span class="help">${ss.filter(s => fakePhone(s.phone)).length ? `${ss.filter(s => fakePhone(s.phone)).length} of ${ss.length} still have a placeholder.` : 'Typed in the format each form expects.'}</span></div>
      <div class="field"><label for="ea-max">Forms per day, each profile</label><div class="sset-suffix"><input class="input" id="ea-max" type="number" min="1" max="1000" placeholder="${profCap(first)}"><span>a day</span></div></div>
      <div class="fsrow2"><div class="field"><label for="ea-company">Company</label><input class="input" id="ea-company" placeholder="${A.esc(first.company || '')}"></div><div class="field"><label for="ea-website">Website</label><input class="input" id="ea-website" placeholder="${A.esc(first.website || '')}"></div></div>
      <div class="help" id="ea-err" style="color:var(--bad)"></div></div>
    <div class="card-h" style="border-top:1px solid var(--line);border-bottom:0;justify-content:flex-end"><button class="btn" data-act="close">Cancel</button><button class="btn primary" data-o="editallok" data-bid="${bid}">Update ${ss.length} profiles</button></div></div></div>`;
  setTimeout(() => A.$('#ea-phone')?.focus(), 0);
}
async function editAllSave(bid) {
  const b = {}, v = id => A.$(id).value.trim();
  if (v('#ea-phone')) { const r = normPhone(v('#ea-phone')); if (r.error) { A.$('#ea-err').textContent = r.error; A.$('#ea-phone').focus(); return; } b.phone = r.value; A.$('#ea-phone').value = r.value; } if (v('#ea-max')) b.daily_max = +v('#ea-max'); if (v('#ea-company')) b.company = v('#ea-company'); if (v('#ea-website')) b.website = v('#ea-website');
  if (!Object.keys(b).length) { A.$('#ea-err').textContent = 'Fill in at least one field.'; return; }
  try { const r = await A.api('POST', `/api/businesses/${bid}/profiles`, b); A.closeOverlay(); await loadOutreach(); A.render(); A.toast(`${A.fmt(r.updated)} profiles updated`); }
  catch (e) { A.$('#ea-err').textContent = e.message; }
}
/** Name a new business, or rename one. */
function bizModal(bz = null) {
  A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal" data-stop role="dialog" aria-label="${bz ? 'Rename business' : 'New business'}" style="max-width:420px">
    <div class="card-h"><div><h2>${bz ? 'Rename business' : 'Add business'}</h2><p>${bz ? 'Its profiles, notes and campaigns stay as they are.' : 'A brand you do outreach for. Its sender profiles and Playbook notes are kept together.'}</p></div><button class="btn ghost sm" data-act="close" aria-label="Close">${A.ic('x')}</button></div>
    <div class="card-b"><div class="field"><label for="bz-name">Business name</label><input class="input big" id="bz-name" value="${A.esc(bz ? bz.name : '')}" placeholder="e.g. HomePros10" maxlength="60" autocomplete="off"></div><div class="help" id="bz-err" style="color:var(--bad)"></div></div>
    <div class="card-h" style="border-top:1px solid var(--line);border-bottom:0;justify-content:flex-end"><button class="btn" data-act="close">Cancel</button><button class="btn primary" data-o="savebiz" data-bid="${bz ? bz.id : ''}">${bz ? 'Save' : 'Add business'}</button></div></div></div>`;
  setTimeout(() => { const i = A.$('#bz-name'); i?.focus(); i?.select(); }, 0);
}
async function saveBiz(id) {
  const name = A.$('#bz-name').value.trim(), btn = document.querySelector('[data-o="savebiz"]'); btn.disabled = true;
  try {
    const r = await A.api(id ? 'PUT' : 'POST', id ? `/api/businesses/${id}` : '/api/businesses', { name });
    const i = OS.businesses.findIndex(x => x.id === r.business.id); if (i >= 0) OS.businesses[i] = r.business; else OS.businesses.push(r.business);
    A.toast(id ? 'Business renamed' : 'Business added');
    // Added from the New campaign form: back to the form, with the new business picked.
    if (!id && NC.resume) { const { st, then } = NC.resume; NC.resume = null; newCampaignModal(then, { ...st, biz: r.business.id, senders: undefined }); return; }
    if (!id && A.currentView() === 'playbook') NT.biz = String(r.business.id);
    A.closeOverlay(); A.render();
  } catch (e) { A.$('#bz-err').textContent = e.message; btn.disabled = false; }
}
const fbHint = (k, s) => SENDER_FALLBACKS[k] ? SENDER_FALLBACKS[k].hint(s) : '';
const SP_CHECKED = ['first_name', 'last_name', 'email', 'phone'];
/** Show (or clear) the problem with one profile field, under it. Email and phone are tidied when they're fine. */
function spCheckField(k, show = true) {
  const i = A.$('#sp-' + k), out = A.$(`#sp-${k}-err`); if (!i || !out) return true;
  let err = '';
  if (k === 'email' || k === 'phone') { const r = (k === 'email' ? normEmail : normPhone)(i.value); if (r.value) i.value = r.value; err = r.error || ''; }
  else err = senderErrors({ [k]: i.value })[k] || '';
  if (show || !err) { out.textContent = err; i.classList.toggle('bad', !!err); i.setAttribute('aria-invalid', err ? 'true' : 'false'); }
  return !err;
}
function senderDrawer(s = {}, onSaved) {
  const f = (k, label, ph = '', type = 'text', help = '') => {
    const fb = SENDER_FALLBACKS[k];
    return `<div class="field"><label for="sp-${k}">${label}${fb ? ' <span class="opt-tag">optional</span>' : ''}</label><input class="input" id="sp-${k}" type="${type}" value="${A.esc(s[k] || '')}" placeholder="${fb ? A.esc(fbHint(k, s).replace(/ \(.*\)$/, '')) : ph}" autocomplete="off" data-spf="${k}">
      ${fb ? `<span class="help fbh" data-fb="${k}" ${String(s[k] || '').trim() ? 'hidden' : ''}>If left empty, forms get: <b>${A.esc(fbHint(k, s))}</b></span>` : help ? `<span class="help">${help}</span>` : ''}${SP_CHECKED.includes(k) ? `<span class="ferr" id="sp-${k}-err" role="alert"></span>` : ''}</div>`;
  };
  A.$('#overlay').innerHTML = `<div class="scrim" data-act="close"><div class="drawer" data-stop role="dialog" aria-label="Sender profile">
    <div class="drawer-h"><div class="spc-dh"><div class="spc-av sm">${s.first_name ? A.esc(initials(s)) : A.ic('senders', 18)}</div><div><div class="eyebrow" style="margin:0 0 4px">${s.id ? 'Edit sender profile' : s.copyOf ? `Copy of ${A.esc(s.copyOf)}` : 'New sender profile'}</div><h2>${A.esc(s.label || 'Sender profile')}</h2></div></div><button class="btn ghost sm" data-act="close" aria-label="Close">${A.ic('x')}</button></div>
    <section><h5>Business</h5><div class="field"><select class="input" id="sp-business_id" aria-label="Business"><option value="">Other (no business)</option>${(OS.businesses || []).map(b => `<option value="${b.id}" ${s.business_id === b.id ? 'selected' : ''}>${A.esc(b.name)}</option>`).join('')}</select><span class="help">Campaigns pick a business first, then its profiles.</span></div>
      <div class="field" id="sp-avf" ${avatarsOf(s.business_id || null).length ? '' : 'hidden'}><label for="sp-avatar_id">Avatar</label><select class="input" id="sp-avatar_id">${avOpts(s.business_id || null, s.avatar_id)}</select><span class="help">Groups this email with the avatar’s other emails. Its name stays its own.</span></div></section>
    <section><h5>Daily limit</h5>
      <div class="field"><label for="sp-daily_max">Forms per day from this profile</label><div class="sset-suffix"><input class="input" id="sp-daily_max" type="number" min="1" max="1000" value="${profCap(s)}"><span>a day</span></div><span class="help">Counted across every campaign that sends as this profile. A campaign's automatic limit adds up its profiles' limits.</span></div></section>
    <section><h5>Always used</h5><div class="fsrow2">${f('first_name', 'First name', 'Dustin')}${f('last_name', 'Last name', 'Morgan')}</div>${f('email', 'Email', 'you@company.com', 'email', 'Replies from businesses arrive here.')}${f('phone', 'Phone', '(512) 555-0142', 'tel', 'Typed in the format each form expects.')}</section>
    <section><h5>Your business</h5>${f('company', 'Company')}${f('website', 'Website')}</section>
    <section><h5>Address</h5><span class="help" style="margin-top:-4px">Only typed in when a form asks for an address. Leave it empty and each form gets the city, state and ZIP of the business you're contacting, so you look local. The street is a placeholder.</span>${f('address', 'Street')}<div class="fsrow2">${f('city', 'City')}${f('state', 'State')}</div>${f('zip', 'ZIP code')}</section>
    <section><h5>Questions the form asks that aren't in your profile</h5><span class="help" style="margin-top:-4px">The robot answers these so a form never fails for a missing value. Your subject and message come from the campaign.</span>
      <dl class="fblist">${OTHER_FIELDS.map(([k, v]) => `<div><dt>${A.esc(k)}</dt><dd>${A.esc(v)}</dd></div>`).join('')}</dl></section>
    <section><h5>Profile name</h5>${f('label', 'Shown in the app', s.company || 'e.g. The Bat Marketing')}</section>
    <div class="help" id="sp-err" style="color:var(--bad);padding:0 20px"></div>
    <div class="drawer-foot">${s.id ? `<button class="btn ghost" data-o="delsender" data-sid="${s.id}" style="margin-right:auto;color:var(--bad)">Delete</button><button class="btn ghost" data-o="dupsender" data-sid="${s.id}" title="A new profile with the same business, company, website, address and limit">${A.ic('copy', 13)}Duplicate</button>` : ''}<button class="btn" data-act="close">Cancel</button><button class="btn primary" data-o="savesender" data-sid="${s.id || ''}">${s.id ? 'Save changes' : 'Create profile'}</button></div></div></div>`;
  senderDrawer.onSaved = onSaved;
  spAvSync();
  setTimeout(() => A.$(s.avatar_id && s.first_name ? '#sp-email' : '#sp-first_name')?.focus(), 0);
}
const avOpts = (bid, sel) => `<option value="">No avatar</option>${avatarsOf(bid).map(a => `<option value="${a.id}" ${sel === a.id ? 'selected' : ''}>${A.esc(avName(a))}</option>`).join('')}`;
/** Picking an avatar for a profile with no name yet fills in the avatar's name, which can then be changed. */
function spAvSync() {
  const a = avById(+A.$('#sp-avatar_id')?.value || 0); if (!a) return;
  for (const k of ['first_name', 'last_name']) { const i = A.$('#sp-' + k); if (i && !i.value.trim() && a[k]) { i.value = a[k]; spCheckField(k, false); } }
}
/** A new profile like this one: same business, company, website, address, phone and limit; a new person's name and email. */
function dupSender(id) {
  const s = OS.senders.find(x => x.id === id); if (!s) return;
  const { id: _i, first_name: _f, last_name: _l, email: _e, label: _b, ...rest } = s;
  senderDrawer({ ...rest, copyOf: s.label || [s.first_name, s.last_name].join(' ') });
}
/* Add several people of one business at once: a row each for name, phone and email. Enter moves on, and on a row's
   last box starts the next row. Company, website, address and limit come from the business's existing profiles. */
const AP = { bid: null };
// The email pattern the business's existing profiles follow, e.g. {first}@adaptify.com, so a new row's email can be left out.
function apGuessPattern(ss) {
  for (const s of ss) {
    const m = String(s.email || '').match(/^([^@]+)@(.+)$/); if (!m) continue;
    const f = String(s.first_name || '').toLowerCase().replace(/[^a-z]/g, ''), l = String(s.last_name || '').toLowerCase().replace(/[^a-z]/g, ''), u = m[1];
    if (!f) continue;
    const form = u === f ? '{first}' : l && u === `${f}.${l}` ? '{first}.{last}' : l && u === `${f}${l}` ? '{first}{last}' : l && u === `${f[0]}${l}` ? '{f}{last}' : l && u === `${f}${l[0]}` ? '{first}{l}' : l && u === `${f}_${l}` ? '{first}_{last}' : null;
    if (form) return `${form}@${m[2]}`;
  }
  return '';
}
const apSlug = x => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z]/g, '');
function apFromPattern(pat, name) {
  const { first_name: f, last_name: l } = splitName(name), F = apSlug(f), L = apSlug(l.split(' ').pop());
  if (!pat || !F || (/\{l|\{last\}/.test(pat) && !L)) return '';
  return pat.replace(/\{first\}/g, F).replace(/\{last\}/g, L).replace(/\{f\}/g, F[0]).replace(/\{l\}/g, L[0] || '').toLowerCase();
}
const apRowHTML = (r = {}) => `<div class="aprow">
  <input class="input" data-apk="name" value="${A.esc(r.name || '')}" placeholder="Full name" aria-label="Full name" autocomplete="off">
  <input class="input" data-apk="phone" type="tel" value="${A.esc(r.phone || '')}" placeholder="Phone" aria-label="Phone" autocomplete="off">
  <input class="input" data-apk="email" type="email" value="${A.esc(r.email || '')}" placeholder="Email" aria-label="Email" autocomplete="off">
  <button class="btn ghost sm aprm" data-o="aprm" tabindex="-1" aria-label="Remove this row" title="Remove this row">${A.ic('x', 13)}</button>
  <span class="ferr aperr" role="alert"></span></div>`;
function apModal(bid) {
  const bz = OS.businesses.find(x => x.id === bid), ss = OS.senders.filter(s => s.business_id === bid), first = ss[0] || {};
  AP.bid = bid; AP.base = { company: first.company || '', website: first.website || '', address: first.address || '', city: first.city || '', state: first.state || '', zip: first.zip || '', country: first.country || '', daily_max: profCap(first) };
  const pat = apGuessPattern(ss), from = [first.company && `company ${first.company}`, first.website && `website ${first.website}`, `${A.fmt(profCap(first))} forms a day`].filter(Boolean).join(', ');
  A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal apm" data-stop role="dialog" aria-label="Add several profiles">
    <div class="card-h"><div><h2>Add people to ${A.esc(bz?.name || 'this business')}</h2><p>Type a name and phone, press Enter, and the next row starts. You can also paste a list, one person per line.</p></div><button class="btn ghost sm" data-act="close" aria-label="Close">${A.ic('x')}</button></div>
    <div class="card-b" style="display:flex;flex-direction:column;gap:14px">
      <div class="fsrow2"><div class="field"><label for="ap-pat">Email pattern <span class="opt-tag">optional</span></label><input class="input" id="ap-pat" value="${A.esc(pat)}" placeholder="{first}@company.com" autocomplete="off"><span class="help">Rows without an email get one from this. Use {first}, {last}, {f} and {l}.</span></div>
      <div class="field"><label for="ap-phone">Same phone for everyone <span class="opt-tag">optional</span></label><input class="input" id="ap-phone" type="tel" placeholder="(512) 555-0142" autocomplete="off"><span class="help">Used for rows without a phone, like a main office line.</span><span class="ferr" id="ap-phone-err" role="alert"></span></div></div>
      <div class="aphead"><span>Full name</span><span>Phone</span><span>Email</span></div>
      <div id="ap-rows">${apRowHTML()}${apRowHTML()}${apRowHTML()}</div>
      <button class="linkbtn" data-o="aprow" style="align-self:flex-start">${A.ic('plus', 13)}Add a row</button>
      ${ss.length ? `<span class="help">Each new profile also gets this business's ${A.esc(from)}. You can change any of them later.</span>` : ''}
      <div class="help" id="ap-err" style="color:var(--bad)"></div></div>
    <div class="card-h" style="border-top:1px solid var(--line);border-bottom:0;justify-content:flex-end"><button class="btn" data-act="close">Cancel</button><button class="btn primary" data-o="apsave" id="ap-go" disabled>Add people</button></div></div></div>`;
  setTimeout(() => A.$('#ap-rows .aprow input')?.focus(), 0);
}
const apRows = () => [...document.querySelectorAll('#ap-rows .aprow')];
const apVal = (row, k) => row.querySelector(`[data-apk="${k}"]`).value.trim();
function apAddRow(focus = true, r) {
  A.$('#ap-rows').insertAdjacentHTML('beforeend', apRowHTML(r));
  const rows = apRows(), row = rows[rows.length - 1];
  if (focus) row.querySelector('input').focus();
  return row;
}
function apRemoveRow(row) {
  if (!row) return;
  if (apRows().length === 1) row.querySelectorAll('input').forEach(i => { i.value = ''; }); else row.remove();
  apCheck(false);
}
/** Each filled-in row as a profile, with its problem if it has one. Empty rows are skipped. */
function apPeople() {
  const pat = A.$('#ap-pat')?.value.trim() || '', ph = A.$('#ap-phone')?.value.trim() || '', seen = new Map();
  const have = new Set(OS.senders.filter(s => s.business_id === AP.bid).map(s => `${s.first_name} ${s.last_name}|${s.email}`.toLowerCase()));
  return apRows().map(row => {
    const name = apVal(row, 'name'), phone = apVal(row, 'phone'), email = apVal(row, 'email');
    if (!name && !phone && !email) return { row, empty: true };
    const n = splitName(name), p = { ...n, phone: phone || ph, email: email || apFromPattern(pat, name) };
    const e = senderErrors(p);
    let err = !name ? 'Add the person’s full name.' : e.first_name || (e.last_name ? 'Add the last name too, like Dana Lee.' : '') || (e.phone && !phone && !ph ? 'Add a phone number.' : e.phone) || (e.email && !email && !pat ? 'Add an email, or an email pattern above.' : e.email) || '';
    if (!err) {
      p.email = normEmail(p.email).value; p.phone = normPhone(p.phone).value;
      const k = `${p.first_name} ${p.last_name}|${p.email}`.toLowerCase();
      if (have.has(k)) err = 'This person already has a profile here.';
      else if (seen.has(k)) err = 'This person is in the list twice.';
      seen.set(k, 1);
    }
    return { row, p, err };
  });
}
/** Show each row's problem (only on rows you've left, unless all is true) and count the rows ready to add. */
function apCheck(all = true) {
  const list = apPeople(), ok = list.filter(x => !x.empty && !x.err), bad = list.filter(x => !x.empty && x.err);
  for (const x of list) {
    const show = all || !x.row.contains(document.activeElement);
    const out = x.row.querySelector('.aperr');
    if (x.empty || !x.err) { out.textContent = ''; x.row.classList.remove('bad'); }
    else if (show) { out.textContent = x.err; x.row.classList.add('bad'); }
    const em = x.row.querySelector('[data-apk="email"]'); if (!em.value.trim()) em.placeholder = (!x.empty && x.p?.email) || 'Email';
  }
  const g = A.$('#ap-phone'); if (g) { const r = g.value.trim() ? normPhone(g.value) : {}; A.$('#ap-phone-err').textContent = r.error || ''; g.classList.toggle('bad', !!r.error); }
  const go = A.$('#ap-go'); if (go) { go.disabled = !ok.length || !!bad.length; go.textContent = bad.length ? `Fix ${bad.length} row${bad.length === 1 ? '' : 's'} to add` : ok.length ? `Add ${ok.length} ${ok.length === 1 ? 'person' : 'people'}` : 'Add people'; }
  return { ok, bad };
}
/** Pasted lines: "Dana Lee, 512 555 0142, dana@x.com" or tab-separated columns from a sheet. One row each. */
function apPaste(e) {
  const txt = e.clipboardData?.getData('text') || '';
  if (!/\n/.test(txt.trim())) return;
  e.preventDefault();
  const lines = txt.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
    const parts = l.split(/\t|\s*[,;]\s*/).map(x => x.trim()).filter(Boolean), r = { name: '', phone: '', email: '' };
    for (const x of parts) { if (/@/.test(x)) r.email = x; else if (/\d{3}/.test(x) && !/[a-z]{3}/i.test(x)) r.phone = x; else r.name = r.name ? `${r.name} ${x}` : x; }
    return r;
  }).filter(r => !/^(full )?name$/i.test(r.name) || r.phone || r.email);
  let row = e.target.closest('.aprow');
  lines.forEach((r, i) => {
    if (i && !(row = row.nextElementSibling)) row = apAddRow(false);
    for (const k of ['name', 'phone', 'email']) row.querySelector(`[data-apk="${k}"]`).value = r[k];
  });
  apAddRow(false); apCheck(true);
  A.toast(`${lines.length} people pasted`);
}
function apKey(e) {
  const t = e.target, k = t.dataset.apk, row = t.closest('.aprow');
  if (e.key !== 'Enter') return false;
  e.preventDefault();
  if (e.metaKey || e.ctrlKey) { A.$('#ap-go')?.click(); return true; }
  const pat = A.$('#ap-pat')?.value.trim(), next = k === 'name' ? 'phone' : k === 'phone' && !pat ? 'email' : null;
  if (next) { row.querySelector(`[data-apk="${next}"]`).focus(); return true; }
  const nr = row.nextElementSibling;
  if (nr) nr.querySelector('input').focus(); else apAddRow();
  apCheck(false);
  return true;
}
async function apSave() {
  const { ok, bad } = apCheck(true);
  if (bad.length) { A.$('#ap-err').textContent = `Fix the ${bad.length === 1 ? 'row' : `${bad.length} rows`} marked in red first.`; bad[0].row.querySelector('input').focus(); return; }
  if (!ok.length) { A.$('#ap-err').textContent = 'Type at least one name and phone.'; return; }
  const btn = A.$('#ap-go'); btn.disabled = true; btn.textContent = 'Adding…';
  try {
    const r = await A.api('POST', '/api/senders/many', { business_id: AP.bid, base: AP.base, people: ok.map(x => x.p) });
    OS.senders.push(...r.senders);
    A.closeOverlay(); A.render(); A.toast(`${A.fmt(r.senders.length)} profile${r.senders.length === 1 ? '' : 's'} added`);
  } catch (err) { A.$('#ap-err').textContent = err.message; apCheck(true); }
}
/* An avatar: its name, and emails to give it. New emails become profiles with the business's details; an email that's
   already a profile of this business joins the avatar. */
const AV = { bid: null, id: null };
function avModal(bid, av = null, toEmails = false) {
  const bz = OS.businesses.find(x => x.id === bid), ss = OS.senders.filter(s => s.business_id === bid), mine = av ? ss.filter(s => s.avatar_id === av.id) : [];
  const tpl = mine[0] || ss[0] || {};
  AV.bid = bid; AV.id = av ? av.id : null;
  const from = [tpl.company && `company ${tpl.company}`, tpl.website && `website ${tpl.website}`, tpl.city && 'address', `${A.fmt(profCap(tpl))} forms a day each`].filter(Boolean).join(', ');
  A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal avm" data-stop role="dialog" aria-label="${av ? 'Edit avatar' : 'Add avatar'}" style="max-width:560px">
    <div class="card-h"><div><h2>${av ? A.esc(avName(av)) : `Add an avatar to ${A.esc(bz?.name || 'this business')}`}</h2><p>${av ? `${A.fmt(mine.length)} email${mine.length === 1 ? '' : 's'}. A new name goes on all of them.` : 'A person who sends for this business, with as many emails as you like. Each email is its own profile, with its own daily limit.'}</p></div><button class="btn ghost sm" data-act="close" aria-label="Close">${A.ic('x')}</button></div>
    <div class="card-b" style="display:flex;flex-direction:column;gap:14px">
      <div class="fsrow2"><div class="field"><label for="av-first">First name</label><input class="input" id="av-first" data-avk="first" value="${A.esc(av?.first_name || '')}" placeholder="Jessica" maxlength="60" autocomplete="off"><span class="help">Emails added without a name use it.</span></div>
        <div class="field"><label for="av-last">Last name <span class="opt-tag">optional</span></label><input class="input" id="av-last" data-avk="last" value="${A.esc(av?.last_name || '')}" placeholder="Hayes" maxlength="60" autocomplete="off"><span class="help">Needed only for emails added without a name.</span></div></div>
      <div class="field"><label for="av-emails">${av ? 'Add emails <span class="opt-tag">optional</span>' : 'Emails'}</label><textarea class="input" id="av-emails" data-avk="emails" rows="7" placeholder="jess@company.com, Jess Morgan&#10;jessica.m@company.com, Jessica Miller" spellcheck="false" autocomplete="off"></textarea>
        <span class="help">One a line, or paste a list. A full name after an email is that email’s own name; [Sender First Name] uses it.${ss.length ? ` An email that’s already a profile of ${A.esc(bz?.name || 'this business')} joins ${av ? A.esc(av.first_name) : 'the avatar'}.` : ''}</span><span class="help av-count" id="av-count" aria-live="polite"></span></div>
      <div class="field"><label for="av-phone">Phone for new emails ${tpl.phone ? '<span class="opt-tag">optional</span>' : ''}</label><input class="input" id="av-phone" data-avk="phone" type="tel" placeholder="${A.esc(tpl.phone || '(512) 555-0142')}" autocomplete="off"><span class="help">${tpl.phone ? `Leave empty to use ${A.esc(tpl.phone)}, like ${mine.length ? 'its other emails' : 'this business’s profiles'}.` : 'Forms require one.'}</span></div>
      ${ss.length ? `<span class="help">New emails also get ${A.esc(from)}. You can change any profile later.</span>` : ''}
      <div class="help" id="av-err" style="color:var(--bad)" role="alert"></div></div>
    <div class="card-h" style="border-top:1px solid var(--line);border-bottom:0;justify-content:flex-end"><button class="btn" data-act="close">Cancel</button><button class="btn primary" data-o="avsave" id="av-go">${av ? 'Save' : 'Add avatar'}</button></div></div></div>`;
  avCheck(false);
  setTimeout(() => A.$(toEmails ? '#av-emails' : '#av-first')?.focus(), 0);
}
/** What the typed emails would do: new profiles, profiles that join, ones already in this avatar, and any problem. */
function avPlan() {
  const p = parseEmailList(A.$('#av-emails')?.value || ''), ss = OS.senders.filter(s => s.business_id === AV.bid), last = A.$('#av-last')?.value.trim() || '';
  const byEmail = new Map(ss.map(s => [String(s.email).toLowerCase(), s]));
  const out = { emails: p.entries, repeats: p.repeats, add: 0, join: 0, have: 0, named: p.entries.filter(e => e.first_name).length, errors: p.errors.map(e => `Line ${e.at} (${e.raw}): ${e.error}`) };
  for (const e of p.entries) {
    const s = byEmail.get(e.email), other = s && s.avatar_id && s.avatar_id !== AV.id ? avById(s.avatar_id) : null;
    if (!s) { out.add++; if (!e.first_name && !last) out.errors.push(`${e.email} has no name. Give the avatar a last name, or put a full name after the email.`); }
    else if (other && other.business_id === AV.bid) out.errors.push(`${e.email} already belongs to ${avName(other)}. Remove it there first.`);
    else if (AV.id && s.avatar_id === AV.id && !e.first_name) out.have++;
    else out.join++;
  }
  return out;
}
function avCheck(show = true) {
  const P = avPlan(), first = A.$('#av-first')?.value.trim() || '';
  const ne = senderErrors({ first_name: first, last_name: '-', email: 'x@example.com', phone: '(512) 555-0142' });
  const ph = A.$('#av-phone')?.value.trim() || '', phErr = ph ? normPhone(ph).error : '';
  const f = A.fmt, n = P.emails.length, bits = [P.add && `${f(P.add)} new`, P.join && `${f(P.join)} already here, joining`, P.have && `${f(P.have)} already in this avatar`, P.named && `${f(P.named)} with ${P.named === 1 ? 'its' : 'their'} own name`, P.repeats && `${f(P.repeats)} repeated, added once`].filter(Boolean);
  const ct = A.$('#av-count'); if (ct) ct.textContent = n ? `${f(n)} email${n === 1 ? '' : 's'}: ${bits.join(', ')}.` : '';
  const err = P.errors[0] ? (P.errors.length > 1 ? `${P.errors[0]} (and ${P.errors.length - 1} more)` : P.errors[0]) : phErr || (show ? ne.first_name || (!AV.id && !n ? 'Add at least one email.' : '') : '');
  const el = A.$('#av-err'); if (el) el.textContent = err;
  A.$('#av-emails')?.classList.toggle('bad', !!P.errors.length);
  const go = A.$('#av-go'); if (go) go.disabled = !!P.errors.length || !!phErr;
  return { P, ok: !err && !ne.first_name && (AV.id || n) };
}
async function avSave() {
  const { P, ok } = avCheck(true); if (!ok) return;
  const btn = A.$('#av-go'); btn.disabled = true; btn.textContent = 'Saving…';
  const b = { business_id: AV.bid, first_name: A.$('#av-first').value.trim(), last_name: A.$('#av-last').value.trim(), emails: P.emails, phone: A.$('#av-phone').value.trim() };
  try {
    const r = await A.api(AV.id ? 'PUT' : 'POST', AV.id ? `/api/avatars/${AV.id}` : '/api/avatars', b);
    await loadOutreach(); A.closeOverlay(); A.render();
    const n = r.added + r.joined, name = avName(r.avatar);
    A.toast(AV.id ? (n ? `${A.fmt(n)} email${n === 1 ? '' : 's'} added to ${name}` : `${name} saved`) : `${name} added with ${A.fmt(n)} email${n === 1 ? '' : 's'}`);
  } catch (e) { A.$('#av-err').textContent = e.message; btn.disabled = false; btn.textContent = AV.id ? 'Save' : 'Add avatar'; }
}
function delAvModal(aid) {
  const a = avById(aid); if (!a) return;
  const n = OS.senders.filter(s => s.avatar_id === aid).length;
  A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal" data-stop role="dialog" aria-label="Delete avatar" style="width:min(480px,100%)"><div class="card-h"><div><h2>Delete the avatar “${A.esc(avName(a))}”?</h2><p>${n ? `It has ${A.fmt(n)} email${n === 1 ? '' : 's'}.` : 'It has no emails.'}</p></div></div>
    <div class="card-b" style="display:flex;flex-direction:column;gap:8px">
      ${n ? `<label class="opt sm on"><input type="radio" name="delav" value="keep" checked><div><b>Keep ${n === 1 ? 'its email' : `its ${A.fmt(n)} emails`}</b><span>They stay as profiles of this business, named ${A.esc(avName(a))}, and campaigns keep sending as them</span></div></label><label class="opt sm"><input type="radio" name="delav" value="remove"><div><b>Remove ${n === 1 ? 'its email' : `its ${A.fmt(n)} emails`} too</b><span>Past sends still show who they came from. Waits if a running campaign sends as one.</span></div></label>` : ''}
      <div class="help" id="dav-err" style="color:var(--bad)"></div></div>
    <div class="card-h" style="border-top:1px solid var(--line);border-bottom:0;justify-content:flex-end"><button class="btn" data-act="close">Cancel</button><button class="btn primary danger-btn" data-o="delavok" data-aid="${aid}">${A.ic('trash', 14)}Delete avatar</button></div></div></div>`;
}
async function delAvGo(btn) {
  const aid = +btn.dataset.aid, remove = document.querySelector('[name="delav"]:checked')?.value === 'remove'; btn.disabled = true;
  try {
    const r = await A.api('DELETE', `/api/avatars/${aid}${remove ? '?profiles=remove' : ''}`);
    if (remove) for (const id of OS.senders.filter(s => s.avatar_id === aid).map(s => s.id)) SP.sel.delete(id);
    A.closeOverlay(); await loadOutreach(); A.render();
    A.toast(remove && r.profiles ? `Avatar deleted with ${A.fmt(r.profiles)} email${r.profiles === 1 ? '' : 's'}` : 'Avatar deleted. Its emails stay as profiles.');
  } catch (e) { const el = A.$('#dav-err'); if (el) el.textContent = e.message; btn.disabled = false; }
}
async function saveSender(id) {
  const bad = SP_CHECKED.filter(k => !spCheckField(k));
  if (bad.length) { A.$('#sp-err').textContent = bad.length > 1 ? `Fix the ${bad.length} fields marked in red.` : 'Fix the field marked in red.'; A.$('#sp-' + bad[0])?.focus(); return; }
  const b = {}; for (const k of ['first_name', 'last_name', 'email', 'phone', 'company', 'website', 'address', 'city', 'state', 'zip', 'label']) b[k] = A.$('#sp-' + k).value;
  b.business_id = +A.$('#sp-business_id').value || null;
  b.avatar_id = +A.$('#sp-avatar_id')?.value || null;
  b.daily_max = +A.$('#sp-daily_max').value || PROFILE_LIMIT;
  const btn = document.querySelector('[data-o="savesender"]'); btn.disabled = true;
  try {
    const r = await A.api(id ? 'PUT' : 'POST', id ? `/api/senders/${id}` : '/api/senders', b);
    const i = OS.senders.findIndex(s => s.id === r.sender.id); if (i >= 0) OS.senders[i] = r.sender; else OS.senders.push(r.sender);
    A.closeOverlay(); A.toast(id ? 'Profile saved' : 'Profile created');
    const cb = senderDrawer.onSaved; senderDrawer.onSaved = null;
    if (cb) cb(r.sender); else A.render();
  } catch (e) { A.$('#sp-err').textContent = e.message; btn.disabled = false; }
}

/* ------------------------------------------------------------------ events */
const loading = () => `<div class="card"><div class="empty"><span class="spin"></span></div></div>`;
const curCampaign = () => A.currentView() === 'campaign' ? OS.campaigns.find(c => c.id === +A.currentArg()) : null;

async function onClick(e) {
  const t = e.target;
  if (!t.closest('.kebab')) { { const c0 = curCampaign(); if (c0 && cp(c0.id).btMenu) { cp(c0.id).btMenu = null; const el = A.$('#c-batches'); if (el) el.innerHTML = batchesHTML(c0); } } document.querySelectorAll('.oi .menu').forEach(m => m.remove()); if (CMENU.open) { CMENU.open = false; const c0 = curCampaign(); const el = A.$('#c-actions'); if (c0 && el) el.innerHTML = actionsHTML(c0); } }
  const cpy = t.closest('[data-copy]');
  if (cpy) {
    try { await navigator.clipboard.writeText(cpy.dataset.copy); } catch { A.toast('Copy failed. Select the text instead.', 'alert'); return; }
    const sp = cpy.querySelector(':scope > span');
    if (sp) { sp.textContent = 'Copied'; setTimeout(() => { sp.textContent = 'Copy'; }, 1400); }
    else { cpy.classList.add('copied'); const sm = cpy.querySelector('small'), was = sm && sm.textContent; if (sm) sm.textContent = 'Copied'; setTimeout(() => { cpy.classList.remove('copied'); if (sm) sm.textContent = was; }, 1400); }
    return;
  }
  const tag = t.closest('[data-tag]');
  if (tag) { insertTag(tag.dataset.tag); return; }
  const mu = t.closest('[data-mqundo]');
  if (mu) {
    const id = mu.dataset.mqundo, last = MQ.last; MQ.last = null;
    // Kept in this browser and not sent to LeadsHunter yet: just take it back here.
    if (id !== 'x' && last?.held && last.item && mqBox().some(x => x.id === +id)) {
      mqBoxSave(mqBox().filter(x => x.id !== +id)); MQ.items.splice(Math.min(last.at, MQ.items.length), 0, last.item); MQ.sel = MQ.items.indexOf(last.item);
      MQ.done = Math.max(0, (MQ.done || 0) - 1); OS.manual++; A.renderNav('manual'); mqPaint(); A.toast('Back in the queue');
    } else if (id !== 'x') { try { await A.api('POST', `/api/outreach/${+id}`, { action: 'unsend' }); MQ.done = Math.max(0, (MQ.done || 0) - 1); OS.manual++; await loadManual(); MQ.sel = Math.max(0, MQ.items.findIndex(i => i.id === +id)); mqPaint(); A.toast('Back in the queue'); A.sync(); } catch (err) { A.toast(err.message, 'alert'); } }
    else mqRender(['bulk']);
    return;
  }
  const ldu = t.closest('[data-ldunsend]');
  if (ldu) { try { await A.api('POST', `/api/outreach/${+ldu.dataset.ldunsend}`, { action: 'unsend' }); A.toast('Marked not sent. It’s waiting to be sent again.'); MQ.loaded = false; A.sync(); loadOutreach(); setTimeout(() => { const L = A.ST.byId.get(+document.querySelector('#ld-out')?.dataset.lid); if (L) A.openLead(L.id); }, 700); } catch (err) { A.toast(err.message, 'alert'); } return; }
  const ldr = t.closest('[data-ldreplied]');
  if (ldr) { try { await A.api('POST', `/api/outreach/${+ldr.dataset.ldreplied}`, { action: 'replied' }); A.toast('Marked replied. Follow-ups stopped.'); A.sync(); loadOutreach(); setTimeout(() => { const L = A.ST.byId.get(+document.querySelector('#ld-out')?.dataset.lid); if (L) A.openLead(L.id); }, 700); } catch (err) { A.toast(err.message, 'alert'); } return; }
  const vt = t.closest('[data-vtab]');
  if (vt) { const c = curCampaign(); await flushSave(); cp(c.id).variant = vt.dataset.vtab; A.$('#c-tab').innerHTML = tabHTML(curCampaign()); renderPreview(curCampaign()); return; }
  const sst = t.closest('[data-seqstep]');
  if (sst) { const c = curCampaign(); await flushSave(); flushSteps(); cp(c.id).step = +sst.dataset.seqstep; A.$('#c-tab').innerHTML = tabHTML(c); renderPreview(c); return; }
  const pbn = t.closest('[data-pbnote]');
  if (pbn) { const c = curCampaign(), n0 = NT.notes.find(x => x.id === +pbn.dataset.pbnote), n = noteVars(n0)[+pbn.dataset.pbvar || 0] || n0, P = cp(c.id); A.closeOverlay();
    if (P.step === 1) { A.$('#m-subj').value = n.subject || A.$('#m-subj').value; A.$('#m-body').value = n.body; queueSave(c); }
    else { const st = c.steps.find(x => x.step === P.step); st.subject = n.subject || st.subject; st.message = n.body; A.$('#c-tab').innerHTML = tabHTML(c); queueSteps(c, true); }
    renderPreview(c); A.toast(`Used “${n.title || 'note'}”`); return; }
  const tab = t.closest('[data-ctab]');
  if (tab) { const c = curCampaign(); if (!c) return; await flushSave(); flushSteps(); cp(c.id).tab = tab.dataset.ctab; A.render(); return; }
  const flt = t.closest('[data-ofilter]');
  if (flt) { const c = curCampaign(); const P = cp(c.id); P.filter = flt.dataset.ofilter; P.items = null; P.sel = new Set(); document.querySelectorAll('[data-ofilter]').forEach(b => b.classList.toggle('on', b === flt)); A.$('#c-items').innerHTML = itemsHTML(c); return; }
  const pvm = t.closest('[data-pvmode]');
  if (pvm) { const c = curCampaign(); cp(c.id).previewMode = pvm.dataset.pvmode; document.querySelectorAll('[data-pvmode]').forEach(b => b.classList.toggle('on', b === pvm)); renderPreview(c); return; }
  const pvn = t.closest('[data-pvnav]');
  if (pvn) { const c = curCampaign(); cp(c.id).previewIdx += +pvn.dataset.pvnav; renderPreview(c); return; }
  const ncd = t.closest('[data-ncday]');
  if (ncd) { ncd.classList.toggle('on'); ncd.setAttribute('aria-pressed', ncd.classList.contains('on')); ncSum(); return; }
  const spa = t.closest('[data-spall]');
  if (spa) {
    // Only the rows on show: with a search or filter, Select all and Clear act on what you can see.
    const [key, on] = spa.dataset.spall.split(':');
    spTickAll(key, [...document.querySelectorAll(`[data-spick="${key}"] label.spchip`)].filter(l => !l.hidden), on === '1');
    return;
  }
  const spv = t.closest('[data-spav]');
  if (spv) {   // Pick all (or Clear) of one avatar's emails on show
    const [key, aid] = spv.dataset.spav.split(':');
    const ls = [...document.querySelectorAll(`[data-spick="${key}"] label.spchip[data-av="${aid}"]`)].filter(l => !l.hidden);
    spTickAll(key, ls, !ls.every(l => l.querySelector('input').checked));
    return;
  }
  const sj = t.closest('[data-sjump]');
  if (sj) { A.$(`#ss-${sj.dataset.sjump}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); document.querySelectorAll('[data-sjump]').forEach(b => b.classList.toggle('on', b === sj)); return; }
  const spsh = t.closest('[data-spshow]');
  if (spsh) { const [key, v] = spsh.dataset.spshow.split(':'), box = A.$(`[data-spick="${key}"]`); if (box) box.dataset.show = v;
    spsh.parentElement.querySelectorAll('button').forEach(b => { b.classList.toggle('on', b === spsh); b.setAttribute('aria-pressed', b === spsh); }); spFilter(key); return; }
  const pb = t.closest('[data-pickbiz]');
  if (pb) {
    const [key, id] = pb.dataset.pickbiz.split(':'), biz = id ? +id : null;
    if (key === 'nc') {
      NC.biz = biz; const first = OS.senders.find(s => String(s.business_id && bizName(s.business_id) ? s.business_id : null) === String(biz));
      NC.order = first ? [first.id] : [];
      A.$('#nc-who').innerHTML = senderPicker(NC.order, 'nc', biz); limitRefresh('nc', NC.order); ncSum(); return;
    }
    const c = curCampaign(); if (c) { cp(c.id).biz = biz; const w = A.$('#set-who'); if (w) w.innerHTML = senderPicker(campSenderIds(c), 'settings', biz); }
    return;
  }
  const day = t.closest('[data-day]');
  if (day) { const c = curCampaign(); const set = new Set(c.weekdays); const d = day.dataset.day; set.has(d) ? set.delete(d) : set.add(d); if (!set.size) { A.toast('Keep at least one sending day.', 'alert'); return; } day.classList.toggle('on'); saveSetting(c, { weekdays: [...set].join('') }); return; }
  const chk = t.closest('[data-mqchk]');
  if (chk) { const id = +chk.dataset.mqchk; MQ.checked.has(id) ? MQ.checked.delete(id) : MQ.checked.add(id); mqRender(['list', 'bulk']); return; }
  const mqr = t.closest('[data-mqreason]');
  if (mqr) { MQ.reason = mqr.dataset.mqreason; mqPaint(); return; }
  const mqb = t.closest('[data-mqbulk]');
  if (mqb) { const a = mqb.dataset.mqbulk; if (a === 'all') { mqFiltered().forEach(i => MQ.checked.add(i.id)); mqRender(['list', 'bulk']); } else if (a === 'none') { MQ.checked.clear(); mqRender(['list', 'bulk']); } else if (a === 'more') { MQ.limit = (MQ.limit || 300) + 300; mqRender(['list']); } else { mqb.disabled = true; mqBulk(a); } return; }
  const mqn = t.closest('[data-mqnav]');
  if (mqn) { mqMove(+mqn.dataset.mqnav); return; }
  const mq = t.closest('[data-mq]');
  if (mq) { MQ.sel = +mq.dataset.mq; mqRender(['list', 'detail']); return; }
  const mqc = t.closest('[data-mqcall]');
  if (mqc) { mqAction('call', mqc.dataset.mqcall); return; }
  const mqt = t.closest('[data-mqtask]');
  if (mqt) { mqAction('sent', mqt.dataset.mqtask); return; }
  if (MQ.more && !t.closest('.mqkebab')) { MQ.more = false; document.querySelector('.mqkebab .menu')?.remove(); }   // click outside closes the ⋯ menu
  const mqa = t.closest('[data-mqact]');
  if (mqa) { MQ.more = false; mqa.dataset.mqact === 'skipdown' ? mqAction('skip', 'site-down') : mqAction(mqa.dataset.mqact); return; }
  if (!t.closest('.pbmenu, [data-nmenu], [data-bizmenu]')) ntMenuClose();   // a click anywhere else closes a card's menu
  const nma = t.closest('[data-nmact]');
  if (nma) { noteMenuAct(nma.dataset.nmact, +nma.dataset.nid); return; }
  const bma = t.closest('[data-bmact]');
  if (bma) { ntMenuClose(); const bid = +bma.dataset.bid; if (bma.dataset.bmact === 'rename') bizModal(OS.businesses.find(x => x.id === bid)); else delBizModal(bid); return; }
  const nmb = t.closest('[data-nmenu]');
  if (nmb) { if (document.querySelector('.pbmenu')?.dataset.for === nmb.dataset.nmenu) { ntMenuClose(); return; } noteMenu(nmb, +nmb.dataset.nmenu); document.querySelector('.pbmenu')?.setAttribute('data-for', nmb.dataset.nmenu); return; }
  const bmb = t.closest('[data-bizmenu]');
  if (bmb) { bizMenu(bmb, +bmb.dataset.bizmenu); return; }
  const ndp = t.closest('[data-ndup]');
  if (ndp) { ndp.disabled = true; await ntDuplicate(+ndp.dataset.ndup); return; }
  const nmode = t.closest('[data-ntmode]');
  if (nmode) { const pv = nmode.dataset.ntmode === 'preview'; await ntFlush(); document.querySelectorAll('[data-ntmode]').forEach(x => { x.classList.toggle('on', x === nmode); x.setAttribute('aria-selected', x === nmode); }); A.$('.sheet-write').hidden = pv; const box = A.$('.sheet-pv'); box.hidden = !pv; box.innerHTML = pv ? ntPreview() : ''; if (!pv) { grow(A.$('#nt-subj')); grow(A.$('#nt-body')); } return; }
  const nrow = t.closest('[data-note]');
  if (nrow && !t.closest('.pacts')) { if (ntDrag.justDropped) return; await ntFlush(); openNote(+nrow.dataset.note); return; }
  const sps = t.closest('[data-spsel]');
  if (sps) { const id = +sps.dataset.spsel; SP.sel.has(id) ? SP.sel.delete(id) : SP.sel.add(id); A.$('#sp-list').innerHTML = spList(); A.$('#sp-bulk').innerHTML = spBulk(); return; }
  const spa2 = t.closest('[data-spselall]');
  if (spa2) {
    const k = spa2.dataset.spselall, u = spUsedIds();
    const ss = OS.senders.filter(s => String(s.business_id && bizName(s.business_id) ? s.business_id : 'none') === k && spMatch(s, u));
    const on = ss.every(s => SP.sel.has(s.id)); ss.forEach(s => on ? SP.sel.delete(s.id) : SP.sel.add(s.id));
    A.$('#sp-list').innerHTML = spList(); A.$('#sp-bulk').innerHTML = spBulk(); return;
  }
  const spsg = t.closest('[data-spselgrp]');
  if (spsg) {   // select the shown emails of one avatar card (or the profiles in no avatar)
    const key = spsg.dataset.spselgrp, bk = spsg.dataset.bk, u = spUsedIds(), aid = key[0] === 'a' ? +key.slice(1) : null;
    const inBiz = s => String(s.business_id && bizName(s.business_id) ? s.business_id : 'none') === bk, avIds = new Set((OS.avatars || []).filter(a => String(a.business_id) === bk).map(a => a.id));
    const ss = OS.senders.filter(s => inBiz(s) && spMatch(s, u) && (aid ? s.avatar_id === aid : !avIds.has(s.avatar_id)));
    const on = ss.every(s => SP.sel.has(s.id)); ss.forEach(s => on ? SP.sel.delete(s.id) : SP.sel.add(s.id));
    A.$('#sp-list').innerHTML = spList(); A.$('#sp-bulk').innerHTML = spBulk(); return;
  }
  const avt = t.closest('[data-avtoggle]');
  if (avt) { spAvToggle(avt.dataset.avtoggle); A.$('#sp-list').innerHTML = spList(); return; }
  const spm = t.closest('[data-spmenu]');
  if (spm) { SP.menu = SP.menu === spm.dataset.spmenu ? null : spm.dataset.spmenu; A.$('#sp-list').innerHTML = spList(); return; }
  if (SP.menu && !t.closest('.spk')) { SP.menu = null; const el = A.$('#sp-list'); if (el) el.innerHTML = spList(); }
  if (t.closest('.spk .menu [data-o]')) SP.menu = null;
  const spo = t.closest('[data-spopen]');
  if (spo) { SP.open.add(spo.dataset.spopen); A.$('#sp-list').innerHTML = spList(); return; }
  const spf = t.closest('[data-spfold]');
  if (spf) { spFold(spf.dataset.spfold); A.$('#sp-list').innerHTML = spList(); return; }
  const ntb = t.closest('[data-ntbiz]');
  if (ntb) { NT.biz = ntb.dataset.ntbiz; NT.tag = 'all'; NT.folder = null; ntRefresh(); return; }
  const ntg = t.closest('[data-nttag]');
  if (ntg) { NT.tag = ntg.dataset.nttag; A.render(); return; }
  const ntt = t.closest('[data-notetag]');
  if (ntt) { if (NT.notes.find(x => x.id === NT.sel)?.tag === ntt.dataset.notetag) return; await ntFlush({ tag: ntt.dataset.notetag }); const n = NT.notes.find(x => x.id === NT.sel); if (n) n.tag = ntt.dataset.notetag; document.querySelectorAll('[data-notetag]').forEach(x => { x.classList.toggle('on', x === ntt); x.setAttribute('aria-checked', x === ntt); }); document.querySelectorAll('.sheet .tape').forEach(t => t.style.setProperty('--tape', tagOf(ntt.dataset.notetag)[2])); ntRefresh(); return; }
  const nvt = t.closest('[data-ntvar]');
  if (nvt) { const n = NT.notes.find(x => x.id === NT.sel), i = +nvt.dataset.ntvar; if (!n || i === NT.vi) return; NT.vi = i; ntShowVar(n); A.$('#nt-body')?.focus(); return; }
  if (t.closest('[data-ntvadd]')) {
    const n = NT.notes.find(x => x.id === NT.sel); if (!n || noteVars(n).length >= MAX_NOTE_VARS) return;
    const from = curNoteVar(n); n.variations = [...(n.variations || []), { subject: from.subject, body: from.body }];
    const was = vLetter(NT.vi); NT.vi = noteVars(n).length - 1; ntShowVar(n); ntQueueSave(); A.$('#nt-body')?.focus();
    A.toast(`Variation ${vLetter(NT.vi)} added as a copy of ${was}. Change what you want to try.`); return;
  }
  const nvd = t.closest('[data-ntvdel]');
  if (nvd) {
    const n = NT.notes.find(x => x.id === NT.sel), vs = n ? noteVars(n) : []; if (vs.length < 2) return;
    // Two clicks: the first asks, so a stray click doesn't lose a variation's text.
    if (!nvd.dataset.armed) { nvd.dataset.armed = '1'; nvd.classList.add('armed'); nvd.querySelector('span').textContent = `Delete ${vLetter(NT.vi)}? Click again`; setTimeout(() => { if (nvd.isConnected) { delete nvd.dataset.armed; nvd.classList.remove('armed'); nvd.querySelector('span').textContent = `Delete ${vLetter(NT.vi)}`; } }, 3500); return; }
    const gone = vLetter(NT.vi), rest = vs.filter((_, i) => i !== NT.vi);
    n.subject = rest[0].subject; n.body = rest[0].body; n.variations = rest.slice(1);
    NT.vi = Math.max(0, NT.vi - 1); ntShowVar(n); ntQueueSave(); A.toast(`Variation ${gone} deleted. The others moved up a letter.`); return;
  }
  const nmt = t.closest('[data-ntag]');
  if (nmt) { const el = A.$(ntLast === 'nt-subj' ? '#nt-subj' : '#nt-body'); const s0 = el.selectionStart ?? el.value.length, e0 = el.selectionEnd ?? s0; el.value = el.value.slice(0, s0) + nmt.dataset.ntag + el.value.slice(e0); el.focus(); el.setSelectionRange(s0 + nmt.dataset.ntag.length, s0 + nmt.dataset.ntag.length); ntQueueSave(); return; }
  const osel = t.closest('[data-osel]');
  if (osel) { const c = curCampaign(), P = cp(c.id), id = +osel.dataset.osel; P.sel ||= new Set(); P.sel.has(id) ? P.sel.delete(id) : P.sel.add(id); osel.classList.toggle('on', P.sel.has(id)); A.$('#o-sel').innerHTML = selBar(c); return; }
  const row = t.closest('.oi-click');
  if (row && !t.closest('a,button,.menu')) { openFor = +row.dataset.camp; A.openLead(+row.dataset.olead); return; }
  const oact = t.closest('[data-oact]');
  if (oact) { itemAct(+t.closest('[data-oid]').dataset.oid, oact.dataset.oact); return; }
  const b = t.closest('[data-o]'); if (!b) return;
  const c = curCampaign();
  switch (b.dataset.o) {
    case 'newcamp': newCampaignModal(); break;
    case 'newcampok': createCampaign(); break;
    case 'newsender': {
      // From the New campaign form: make the profile, then show the form again with it ticked.
      const nb = { business_id: +b.dataset.bid || null };
      if (A.$('#nc-name')) { const st = ncState(), then = newCampaignModal.then; senderDrawer(nb, s => { NC.order = [...st.senders, s.id]; newCampaignModal(then, { ...st, senders: NC.order }); }); break; }
      senderDrawer(nb, c ? (s) => (A.$('#m-sender') ? variantOp(c, 'sender', s.id) : saveSetting(c, { senders: [...campSenderIds(c), s.id] }).then(() => A.render())) : null); break;
    }
    case 'addvariant': await variantOp(c, 'add'); break;
    case 'dupvariant': await variantOp(c, 'dup'); break;
    case 'limitsinfo': limitsInfoModal(); break;
    case 'varsall': { if (!c) break; const P = cp(c.id); P.allVars = !P.allVars; const el = A.$('#c-over'); if (el) el.innerHTML = overviewHTML(c); break; }
    case 'editallbiz': editAllModal(+b.dataset.bid); break;
    case 'dupsender': e.stopPropagation(); dupSender(+b.dataset.sid); break;
    case 'addpeople': apModal(+b.dataset.bid); break;
    case 'newav': avModal(+b.dataset.bid); break;
    case 'editav': { const a = avById(+b.dataset.aid); if (a) avModal(a.business_id, a); break; }
    case 'avemails': { const a = avById(+b.dataset.aid); if (a) avModal(a.business_id, a, true); break; }
    case 'avsave': await avSave(); break;
    case 'delav': delAvModal(+b.dataset.aid); break;
    case 'delavok': await delAvGo(b); break;
    case 'aprow': apAddRow(); break;
    case 'aprm': apRemoveRow(b.closest('.aprow')); break;
    case 'apsave': await apSave(); break;
    case 'spclear': SP.q = ''; SP.biz = 'all'; SP.show = 'all'; spRefresh(); break;
    case 'spfake': SP.show = 'fake'; SP.q = ''; spRefresh(); A.$('#sp-bar')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); break;
    case 'spqclear': SP.q = ''; spRefresh(); A.$('#sp-q')?.focus(); break;
    case 'spbulknone': SP.sel.clear(); A.$('#sp-list').innerHTML = spList(); A.$('#sp-bulk').innerHTML = spBulk(); break;
    case 'spbulklim': {
      const n = +A.$('#sp-blim').value; if (!(n >= 1)) { A.toast('Type a daily limit first.', 'alert'); break; }
      try { const r = await A.api('POST', '/api/senders/bulk', { ids: [...SP.sel], action: 'limit', daily_max: n }); SP.sel.clear(); await loadOutreach(); A.render(); A.toast(`${A.fmt(r.updated)} profiles now send up to ${A.fmt(n)} a day`); } catch (err) { A.toast(err.message, 'alert'); }
      break;
    }
    case 'spbulkdel': {
      if (!b.dataset.sure) { b.dataset.sure = '1'; b.innerHTML = `${A.ic('trash', 13)}Remove ${A.fmt(SP.sel.size)}? Click again`; break; }
      try { const r = await A.api('POST', '/api/senders/bulk', { ids: [...SP.sel], action: 'remove' }); SP.sel.clear(); await loadOutreach(); A.render(); A.toast(`${A.fmt(r.removed)} profile${r.removed === 1 ? '' : 's'} removed${r.kept ? `. ${A.fmt(r.kept)} kept: an active campaign sends as them` : ''}`); } catch (err) { A.toast(err.message, 'alert'); }
      break;
    }
    case 'editallok': await editAllSave(+b.dataset.bid); break;
    case 'newbiz': NC.resume = A.$('#nc-name') ? { st: ncState(), then: newCampaignModal.then } : null; bizModal(); break;
    case 'renamebiz': bizModal(OS.businesses.find(x => x.id === +b.dataset.bid)); break;
    case 'savebiz': await saveBiz(+b.dataset.bid || null); break;
    case 'delbiz': delBizModal(+b.dataset.bid); break;
    case 'delbizok': await delBizGo(b); break;
    case 'mqmore': MQ.more = !MQ.more; mqRender(['detail']); break;
    case 'selall': { const P = cp(c.id); P.sel = new Set((P.items || []).filter(i => SENT.includes(i.status)).map(i => i.id)); A.$('#c-items').innerHTML = itemsHTML(c); break; }
    case 'selnone': cp(c.id).sel = new Set(); A.$('#c-items').innerHTML = itemsHTML(c); break;
    case 'unsendsel': {
      const P = cp(c.id), ids = [...(P.sel || [])]; if (!ids.length) break;
      try { const r = await A.api('POST', `/api/campaigns/${c.id}/unsend`, { ids }); P.sel = new Set(); A.toast(`${A.fmt(r.done)} marked not sent. They’re waiting to be sent again.`); await refreshCampaign(c.id, { items: false }); P.items = null; loadItems(c.id); A.sync(); loadOutreach(); MQ.loaded = false; }
      catch (e) { A.toast(e.message, 'alert'); }
      break;
    }
    case 'rmvariant': await variantOp(c, 'remove'); break;
    case 'editsender': senderDrawer(OS.senders.find(s => s.id === +b.dataset.sid)); break;
    case 'savesender': saveSender(+b.dataset.sid || 0); break;
    case 'delsender': try { await A.api('DELETE', `/api/senders/${+b.dataset.sid}`); OS.senders = OS.senders.filter(s => s.id !== +b.dataset.sid); A.closeOverlay(); A.render(); A.toast('Profile deleted'); } catch (err) { A.$('#sp-err').textContent = err.message; } break;
    case 'addleads': if (c) addLeadsFor(c); else location.hash = '#leads'; break;
    case 'btmenu': { const P = cp(c.id), id = +b.dataset.bid; P.btMenu = P.btMenu === id ? null : id; A.$('#c-batches').innerHTML = batchesHTML(c); break; }
    case 'btstart': await batchOp(c, +b.dataset.bid, { when: 'now' }, c.status === 'active' ? 'Started. They go out now.' : 'Released. They go out once the campaign is started.'); break;
    case 'bthold': await batchOp(c, +b.dataset.bid, { when: 'hold' }, 'Batch on hold. Nothing more from it goes out until you start it.'); break;
    case 'btsched': { const bt = cp(c.id).batches?.find(x => x.id === +b.dataset.bid); if (bt) batchSchedModal(c, bt); break; }
    case 'btschedok': {
      const at = ptToMs(A.$('#bs-date').value, A.$('#bs-time').value);
      if (!at || at < Date.now()) { A.$('#bs-err').textContent = 'Pick a date and time in the future.'; break; }
      b.disabled = true; if (await batchOp(c, +b.dataset.bid, { when: 'later', start_at: at }, `They start ${fmtWhen(at)}.`)) A.closeOverlay(); else b.disabled = false; break;
    }
    case 'btrename': { const bt = cp(c.id).batches?.find(x => x.id === +b.dataset.bid); if (bt) batchRenameModal(bt); break; }
    case 'btrenameok': { const name = A.$('#br-name').value.trim(); if (!name) break; b.disabled = true; if (await batchOp(c, +b.dataset.bid, { name }, 'Batch renamed')) A.closeOverlay(); else b.disabled = false; break; }
    case 'btremove': { const bt = cp(c.id).batches?.find(x => x.id === +b.dataset.bid); if (bt) batchRemoveModal(bt); break; }
    case 'btremoveok': {
      b.disabled = true;
      try { const r = await A.api('POST', `/api/campaigns/${c.id}/batches/${+b.dataset.bid}/remove`); A.closeOverlay(); A.toast(`${A.fmt(r.removed)} unsent lead${r.removed === 1 ? '' : 's'} removed`); cp(c.id).btMenu = null; cp(c.id).items = null; A.sync(); await loadOutreach(); A.render(); loadBatches(c.id); }
      catch (err) { A.toast(err.message, 'alert'); b.disabled = false; }
      break;
    }
    case 'dupcamp': duplicateModal(c); break;
    case 'dupok': { const name = A.$('#dp-name').value.trim(); b.disabled = true; try { await duplicate(+b.dataset.cid, name); } catch (err) { A.$('#dp-err').textContent = err.message; b.disabled = false; } break; }
    case 'start': startModal(c); break;
    case 'startok': {
      const later = A.$('#st-later')?.checked; let start_at = null;
      if (later) { start_at = ptToMs(A.$('#st-date').value, A.$('#st-time').value); if (!start_at || start_at < Date.now()) { A.$('#st-err').textContent = 'Pick a date and time in the future.'; return; } }
      b.disabled = true;
      try { const r = await A.api('POST', `/api/campaigns/${c.id}/status`, { status: 'active', start_at }); upsertCampaign(r.campaign); A.closeOverlay(); A.render();
        A.toast(scheduled(r.campaign) ? `Scheduled. ${startLbl(r.campaign)}.` : inWindowNow(r.campaign) ? 'Campaign started. Sending now.' : `Campaign started. Sending begins ${nextWindowLbl(r.campaign)}.`); refreshCampaign(c.id).catch(() => {}); }
      catch (err) { A.$('#st-err').textContent = err.message; b.disabled = false; }
      break;
    }
    case 'launchmanual': {
      b.disabled = true;
      try { const r = await A.api('POST', `/api/campaigns/${c.id}/status`, { status: 'active' }); upsertCampaign(r.campaign); await loadOutreach(); A.render(); A.toast(`Launched. ${A.fmt(r.campaign.counts.manual)} form${r.campaign.counts.manual === 1 ? ' is' : 's are'} waiting in your Manual queue.`); }
      catch (err) { A.toast(err.message, 'alert'); b.disabled = false; }
      break;
    }
    case 'toqueue': MQ.camp = c.id; MQ.reason = 'all'; MQ.loaded = false; break;
    case 'pause': {
      b.disabled = true;
      try { const r = await A.api('POST', `/api/campaigns/${c.id}/status`, { status: 'paused' }); upsertCampaign(r.campaign); A.render(); A.toast('Paused. Nothing more will be sent.'); }
      catch (err) { A.toast(err.message, 'alert'); b.disabled = false; }
      break;
    }
    case 'test': {
      CMENU.open = false; b.disabled = true;
      try { const r = await A.api('POST', `/api/campaigns/${c.id}/run`, { mode: 'test', count: 10 }); upsertCampaign(r.campaign); cp(c.id).prevJob = { status: 'queued', done: 0 }; refreshCampaignChrome(r.campaign); A.toast('Test run started. It fills up to 10 forms and sends nothing.'); refreshCampaign(c.id).catch(() => {}); }
      catch (err) { A.toast(err.message, 'alert'); b.disabled = false; }
      break;
    }
    case 'sendnow': CMENU.open = false; sendNowModal(c); break;
    case 'limitsedit': limitsModal(); break;
    case 'limitssave': {
      try { const r = await A.api('PUT', '/api/outreach/settings', { daily_cap: +A.$('#lim-cap').value }); OS.limits = { tool: r.tool, senders: r.senders }; A.closeOverlay(); A.render(); A.toast('Sending limits saved'); }
      catch (err) { A.$('#lim-err').textContent = err.message; }
      break;
    }
    case 'cmenu': CMENU.open = !CMENU.open; A.$('#c-actions').innerHTML = actionsHTML(c); break;
    case 'sendnowok': {
      const n = Math.max(1, +A.$('#sn-n').value || 0); b.disabled = true;
      try { const r = await A.api('POST', `/api/campaigns/${c.id}/run`, { mode: 'send', count: n }); upsertCampaign(r.campaign); A.closeOverlay(); cp(c.id).prevJob = { status: 'queued', done: 0 }; refreshCampaignChrome(r.campaign); A.toast(`Sending ${r.campaign.job?.total || n} forms now`); refreshCampaign(c.id).catch(() => {}); }
      catch (err) { A.$('#sn-err').textContent = err.message; b.disabled = false; }
      break;
    }
    case 'delcamp': {
      const n = c.counts, sent = contacted(c), waiting = n.queued + n.sending + n.manual + n.failed;  // skipped leads already have their own status
      A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal" data-stop role="dialog" aria-label="Delete campaign">
        <div class="card-h"><div><h2>Delete “${A.esc(c.name)}”?</h2><p>This can't be undone.</p></div><button class="btn ghost sm" data-act="close" aria-label="Close">${A.ic('x')}</button></div>
        <div class="card-b" style="display:flex;flex-direction:column;gap:12px">
          <ul class="delsum">
            <li>The campaign, its message and its results are removed${jobActive(c.job) ? ', and the run in progress is stopped' : ''}.</li>
            ${sent ? `<li><b>${A.fmt(sent)}</b> lead${sent === 1 ? '' : 's'} already contacted stay marked <b>Contacted</b>, so they won't be messaged twice.</li>` : ''}
            ${waiting ? `<li><b>${A.fmt(waiting)}</b> lead${waiting === 1 ? '' : 's'} not contacted go back to <b>New</b> (unless another campaign has them).</li>` : ''}
            <li>Your leads themselves are not deleted.</li></ul>
          <div class="field"><label for="del-in">Type <b>DELETE</b> to confirm</label><input class="input big" id="del-in" autocomplete="off" spellcheck="false" placeholder="DELETE"></div>
          <div class="help" id="del-err" style="color:var(--bad)"></div></div>
        <div class="card-h" style="border-top:1px solid var(--line);border-bottom:0;justify-content:flex-end"><button class="btn" data-act="close">Cancel</button><button class="btn primary danger-btn" data-o="delcampok" disabled>${A.ic('trash', 14)}Delete campaign</button></div></div></div>`;
      setTimeout(() => A.$('#del-in')?.focus(), 0);
      break;
    }
    case 'delcampok': {
      if (A.$('#del-in').value.trim() !== 'DELETE') return;
      b.disabled = true;
      try { await A.api('DELETE', `/api/campaigns/${c.id}`, { confirm: 'DELETE' }); OS.campaigns = OS.campaigns.filter(x => x.id !== c.id); delete CP[c.id]; A.closeOverlay(); location.hash = '#campaigns'; A.toast('Campaign deleted'); A.sync(); loadOutreach(); }
      catch (err) { A.$('#del-err').textContent = err.message; b.disabled = false; }
      break;
    }
    case 'dismissbanner': A.$('#c-banner').innerHTML = ''; break;
    case 'testreview': openReview(curCampaign()); break;
    case 'rvskip': rvGo(1); break;
    case 'rvprev': rvGo(-1); break;
    case 'moreitems': loadItems(c.id, true); break;
    case 'extguide': extGuide(); break;
    case 'addstep': { await flushSave(); c.steps = c.steps || []; const n = c.steps.length + 2; c.steps.push({ step: n, channel: 'form', delay_days: 3, subject: '', message: '' }); cp(c.id).step = n; A.$('#c-tab').innerHTML = tabHTML(c); renderPreview(c); queueSteps(c, true); setTimeout(() => A.$('#st-body')?.focus(), 0); break; }
    case 'rmstep': { const P = cp(c.id); clearTimeout(stT); stT = 0; c.steps = c.steps.filter(x => x.step !== P.step).map((x, i) => ({ ...x, step: i + 2 })); P.step = 1; A.$('#c-tab').innerHTML = tabHTML(c); renderPreview(c); await saveSteps(c); A.toast('Step removed. Anything scheduled for it is cancelled.'); break; }
    case 'frombook': playbookPicker(c); break;
    case 'previewfile': { const P = cp(c.id); P.tab = 'message'; P.previewMode = 'file'; A.render(); setTimeout(() => document.querySelector('.pvcard')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 100); break; }
    case 'reviewnoconf': { const P = cp(c.id); P.tab = 'leads'; P.filter = 'noconf'; P.items = null; A.render(); break; }
    case 'newnote': {
      const fid = +b.dataset.fid || null, f = fid && NT.notes.find(x => x.id === fid);
      const bid = f ? f.business_id : b.dataset.bid !== undefined ? b.dataset.bid : (NT.biz && NT.biz !== 'all' && NT.biz !== 'none' ? NT.biz : (OS.businesses || []).length === 1 ? OS.businesses[0].id : '');
      try { const r = await A.api('POST', '/api/notes', { title: b.dataset.title || '', tag: b.dataset.ntype || 'idea', body: b.dataset.body || '', business_id: +bid || null, ...(fid ? { folder_id: fid } : {}) }); ntPut(r.note); NT.tag = 'all'; NT.q = ''; A.render(); openNote(r.note.id); setTimeout(() => (b.dataset.title ? A.$('#nt-body') : A.$('#nt-title'))?.focus(), 0); }
      catch (err) { A.toast(err.message, 'alert'); }
      break;
    }
    case 'pinnote': { const n = NT.notes.find(x => x.id === NT.sel); const m = await ntFlush({ pinned: !n.pinned }); if (m) { b.classList.toggle('on', m.pinned); b.setAttribute('aria-pressed', m.pinned); b.title = m.pinned ? 'Unpin' : 'Pin to the top'; A.toast(m.pinned ? 'Pinned to the top' : 'Unpinned'); } break; }
    case 'dupnote': { const c = await ntDuplicate(NT.sel); if (c) openNote(c.id); break; }
    case 'newfolder': { const bid = NT.biz && NT.biz !== 'all' && NT.biz !== 'none' ? NT.biz : (OS.businesses || []).length === 1 ? OS.businesses[0].id : ''; await ntNewFolder(+bid || null); break; }
    case 'ntfundo': A.$('#toast')?.classList.remove('show'); await ntUndoFolder(+b.dataset.fid); break;
    case 'ntfrename': A.$('#toast')?.classList.remove('show'); await noteMenuAct('rename', +b.dataset.fid); break;
    case 'ntback': if (ntDrag.justDropped) break; NT.folder = null; A.render(); break;
    case 'delfolderok': { const fid = +b.dataset.fid, del = document.querySelector('[name="dfnotes"]:checked')?.value === 'delete'; b.disabled = true;
      try { await A.api('DELETE', `/api/notes/${fid}${del ? '?notes=delete' : ''}`); NT.folder = null; A.closeOverlay();
        const f = NT.notes.find(x => x.id === fid);   // same result as the server, without reading every note again
        NT.notes = NT.notes.filter(x => x.id !== fid && !(del && x.folder_id === fid));
        for (const n of NT.notes) if (n.folder_id === fid) { n.folder_id = null; n.position = f?.position ?? 0; }
        NT.notes.sort(byOrder); A.render(); A.toast(del ? 'Folder and its notes deleted' : 'Folder deleted. Its notes are back on the board.'); } catch (err) { A.toast(err.message, 'alert'); b.disabled = false; } break; }
    case 'delnote': {
      const n = NT.notes.find(x => x.id === NT.sel);
      A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal" data-stop role="dialog" aria-label="Delete note" style="width:min(420px,100%)"><div class="card-h"><div><h2>Delete “${A.esc(n.title || 'Untitled')}”?</h2><p>This can't be undone. Campaigns that used it keep their message.</p></div></div>
        <div class="card-h" style="border-top:1px solid var(--line);border-bottom:0;justify-content:flex-end"><button class="btn" data-act="close">Cancel</button><button class="btn primary danger-btn" data-o="delnoteok">${A.ic('trash', 14)}Delete</button></div></div></div>`;
      break;
    }
    case 'delnoteok': { ntPending = null; await A.api('DELETE', `/api/notes/${NT.sel}`).catch(() => {}); NT.notes = NT.notes.filter(x => x.id !== NT.sel); NT.sel = noteOnly()[0]?.id ?? null; A.closeOverlay(); A.render(); A.toast('Note deleted'); break; }
    case 'notecopy': { const v = curNoteVar(NT.notes.find(x => x.id === NT.sel)); try { await navigator.clipboard.writeText((v.subject ? v.subject + '\n\n' : '') + v.body); A.toast('Copied'); } catch { A.toast('Copy failed. Select the text instead.', 'alert'); } break; }
    case 'notetocamp': { await ntFlush(); if (!OS.loaded) await loadOutreach(); noteToCampaignModal(NT.notes.find(x => x.id === NT.sel)); break; }
    case 'notetocampok': {
      const n0 = NT.notes.find(x => x.id === NT.sel), n = { ...n0, ...curNoteVar(n0) }, v = document.querySelector('[name="ntcamp"]:checked')?.value; b.disabled = true;
      try {
        let cid;
        if (v === 'new') { const r = await A.api('POST', '/api/campaigns', { name: n.title || 'New campaign', sender_id: OS.senders[0]?.id || null, subject: n.subject || DEFAULT_SUBJECT, message: n.body }); cid = r.campaign.id; upsertCampaign(r.campaign); }
        else { cid = +v; const r = await A.api('PUT', `/api/campaigns/${cid}`, { ...(n.subject ? { subject: n.subject } : {}), message: n.body }); upsertCampaign(r.campaign); }
        A.closeOverlay(); cp(cid).tab = 'message'; location.hash = `#campaign/${cid}`; A.toast('Message added to the campaign');
      } catch (err) { A.$('#ntc-err').textContent = err.message; b.disabled = false; }
      break;
    }
    case 'kebab': {
      const k = b.closest('.kebab'), open = k.querySelector('.menu');
      document.querySelectorAll('.oi .menu').forEach(m => m.remove());
      if (!open) { const it = (cp(c.id).items || []).find(x => x.id === +b.closest('[data-oid]').dataset.oid); if (it) k.insertAdjacentHTML('beforeend', kebabMenu(it)); }
      break;
    }
    case 'acnew': newCampaignModal(async (camp) => { AC.cid = camp.id; addToCampaignReopen(); }); break;
    case 'acgo': acGo(); break;
  }
}
function addToCampaignReopen() { acModal(); acSummary(); }
function inWindowNow(c) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23', weekday: 'short' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return c.weekdays.includes(String(DAYS.indexOf(p.weekday))) && +p.hour >= c.window_start && +p.hour < c.window_end;
}
function nextWindowLbl(c, notToday = false) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23', weekday: 'short' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  let d = DAYS.indexOf(p.weekday);
  if (!notToday && c.weekdays.includes(String(d)) && +p.hour < c.window_start) return `today at ${hourLbl(c.window_start)} PT`;
  for (let i = 1; i <= 7; i++) { const dd = (d + i) % 7; if (c.weekdays.includes(String(dd))) return `${i === 1 ? 'tomorrow' : DAYS[dd]} at ${hourLbl(c.window_start)} PT`; }
  return 'at the next sending window';
}
/** Date + time typed in Los Angeles time → timestamp. */
function ptToMs(date, time) {
  if (!date || !time) return null;
  const [y, mo, d] = date.split('-').map(Number), [h, mi] = time.split(':').map(Number);
  let t = Date.UTC(y, mo - 1, d, h, mi);
  for (let i = 0; i < 2; i++) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(t)).map(x => [x.type, x.value]));
    t += Date.UTC(y, mo - 1, d, h, mi) - Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  }
  return t;
}
/** About how many forms a day the campaign can send: its own limit, its profiles' limits and the daily cap for all campaigns. */
function perDayFor(c) {
  const L = OS.limits, ids = campSenderIds(c);
  let n = campCap(c);
  if (L && L.tool && L.tool.cap) n = Math.min(n, L.tool.cap);
  return Math.max(1, Math.min(n, autoCap(ids)));
}
/** The day the queued leads should all be sent, counting only sending days (a rough guide). */
function finishLbl(c, queued, perDay) {
  // Today's date and hour in Los Angeles; today only counts if its sending hours haven't ended yet.
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', hourCycle: 'h23' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  let left = Math.ceil(queued / perDay), d = new Date(Date.UTC(+p.year, +p.month - 1, +p.day)), guard = 0;
  if (+p.hour >= c.window_end) d = new Date(d.getTime() + 864e5);
  while (left > 0 && guard++ < 400) { if (c.weekdays.includes(String(d.getUTCDay()))) left--; if (left > 0) d = new Date(d.getTime() + 864e5); }
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).format(d);
}
function startModal(c) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
  const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date(Date.now() + 864e5));
  const times = []; for (let h = 0; h < 24; h++) for (const m of [0, 30]) times.push(`${String(h).padStart(2, '0')}:${m ? '30' : '00'}`);
  const tl = t => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
  const queued = c.counts.queued + c.counts.sending, perDay = perDayFor(c), ss = sendersOf(c), days = Math.ceil(queued / perDay);
  const who = ss.length ? `<span class="stm-avs">${ss.slice(0, 4).map(x => `<i title="${A.esc(x.label)}">${A.esc(initials(x))}</i>`).join('')}</span>${ss.length === 1 ? A.esc(ss[0].label) : `${ss.length} profiles`}` : 'No sender yet';
  const tile = (ic, label, value, sub) => `<div class="stm-t"><span class="stm-ic">${A.ic(ic, 15)}</span><div><span>${label}</span><b>${value}</b>${sub ? `<small>${sub}</small>` : ''}</div></div>`;
  A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal stm" data-stop role="dialog" aria-label="Start campaign">
    <div class="stm-hero"><button class="btn ghost sm stm-x" data-act="close" aria-label="Close">${A.ic('x')}</button><span class="stm-badge">${A.ic('play', 16)}</span><h2>Ready to start “${A.esc(c.name)}”</h2>
      <p>${queued ? `${A.fmt(queued)} lead${queued === 1 ? '' : 's'} will get your message${c.pace === 'fast' ? ', as fast as your daily limits allow' : ', spread across your sending hours'}.` : 'No leads are waiting yet. Leads you add later go out on this schedule.'}</p></div>
    <div class="stm-b">
      <div class="stm-grid">
        ${tile('campaigns', 'Leads waiting', A.fmt(queued), (c.variants || []).length ? `${1 + c.variants.length} message variants` : '')}
        ${tile('senders', 'Sends as', who, ss.length > 1 ? 'Leads shared evenly' : '')}
        ${tile('shield', 'Per day', `Up to ${A.fmt(perDay)}`, +c.daily_limit > 0 ? 'Your daily limit' : A.esc(capLbl(campSenderIds(c))))}
        ${tile('clock', 'Sending hours', A.esc(schedLbl(c)), queued ? `All sent by about ${finishLbl(c, queued, perDay)}${days > 1 ? ` (${days} sending days)` : ''}` : '')}
      </div>
      <div class="stm-when" role="radiogroup" aria-label="When to start">
        <label class="stm-o on" id="st-o1"><input type="radio" name="stwhen" id="st-now" checked><span class="stm-oic">${A.ic('play', 14)}</span><span><b>Start now</b><small>${inWindowNow(c) ? 'The first forms go out within a few minutes.' : `It's outside your sending hours, so sending begins ${nextWindowLbl(c)}.`}</small></span></label>
        <label class="stm-o" id="st-o2"><input type="radio" name="stwhen" id="st-later"><span class="stm-oic">${A.ic('clock', 14)}</span><span><b>Start later</b><small>Pick a day and time. Nothing is sent before then.</small></span></label>
      </div>
      <div class="st-pick" id="st-pick" hidden><input class="input" type="date" id="st-date" min="${today}" value="${tomorrow}" aria-label="Start date"><select class="input" id="st-time" aria-label="Start time">${times.map(t => `<option value="${t}" ${t === `${String(c.window_start).padStart(2, '0')}:00` ? 'selected' : ''}>${tl(t)}</option>`).join('')}</select><span class="st-tz">Los Angeles time</span></div>
      <div class="help" id="st-err" style="color:var(--bad)"></div>
      <p class="stm-note">${A.ic('check', 12)}You can pause any time. Each profile stays within its own daily limit, and forms with a CAPTCHA come to your Manual queue.</p></div>
    <div class="stm-f"><button class="btn" data-act="close">Cancel</button><button class="btn primary big" data-o="startok">${A.ic('play', 13)}<span id="st-go">Start campaign</span></button></div></div></div>`;
}
function sendNowModal(c) {
  const left = Math.max(0, campCap(c) - c.today), n = Math.min(left, c.counts.queued);
  A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal" data-stop role="dialog" aria-label="Send now">
    <div class="card-h"><div><h2>Send now</h2><p>Sends to the next queued leads right away, even outside the sending hours, using several robots at once. Today's limits still apply.</p></div><button class="btn ghost sm" data-act="close" aria-label="Close">${A.ic('x')}</button></div>
    <div class="card-b" style="display:flex;flex-direction:column;gap:10px"><div class="field"><label for="sn-n">How many</label><input class="input big" id="sn-n" type="number" min="1" max="${left}" value="${n}"></div>
      <span class="help">${A.fmt(c.counts.queued)} queued · ${A.fmt(left)} left today. About 400 forms take 10 minutes.</span><div class="help" id="sn-err" style="color:var(--bad)"></div></div>
    <div class="card-h" style="border-top:1px solid var(--line);border-bottom:0;justify-content:flex-end"><button class="btn" data-act="close">Cancel</button><button class="btn primary" data-o="sendnowok">${A.ic('campaigns', 14)}Send</button></div></div></div>`;
  setTimeout(() => A.$('#sn-n')?.select(), 0);
}
async function itemAct(oid, act) {
  const c = curCampaign(); if (!c) return;
  document.querySelectorAll('.oi .menu').forEach(m => m.remove());
  try {
    if (act === 'remove') await A.api('POST', `/api/campaigns/${c.id}/remove`, { ids: [oid] });
    else await A.api('POST', `/api/outreach/${oid}`, { action: act });
    A.toast({ unsend: 'Marked not sent. It’s waiting to be sent again.', retry: 'Queued again', sent: 'Marked as sent', skip: 'Skipped', remove: 'Removed from the campaign', dnc: 'Marked do not contact', replied: 'Marked replied. Follow-ups stopped.' }[act]);
    await refreshCampaign(c.id, { items: false }); loadItems(c.id); A.sync(); loadOutreach();
  } catch (e) { A.toast(e.message, 'alert'); }
}
let lastField = 'm-body';
function insertTag(tag) {
  const el = A.$('#' + lastField) || A.$('#m-body') || A.$('#st-body'); if (!el) return;
  const s = el.selectionStart ?? el.value.length, e = el.selectionEnd ?? s;
  el.value = el.value.slice(0, s) + tag + el.value.slice(e); el.focus(); el.setSelectionRange(s + tag.length, s + tag.length);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
function onInput(e) {
  if (e.target.dataset?.apk || e.target.id === 'ap-pat') { apCheck(false); return; }
  if (e.target.dataset?.avk) { avCheck(false); return; }
  if (e.target.dataset?.spf && SP_CHECKED.includes(e.target.dataset.spf) && e.target.classList.contains('bad')) spCheckField(e.target.dataset.spf, false);
  if (e.target.id === 'sp-q') { SP.q = e.target.value; spRefresh(); return; }
  if (e.target.dataset && e.target.dataset.spq) {   // filter a long profile list (ticked ones stay ticked while hidden)
    spFilter(e.target.dataset.spq);
    return;
  }
  if (['dl-nc-n', 'nc-from', 'nc-until'].includes(e.target.id)) ncSum();
  const t = e.target, c = curCampaign();
  if (c && t.id === 'st-ch') { const st = c.steps.find(x => x.step === cp(c.id).step); queueSteps(c, true); st.channel = t.value; A.$('#c-tab').innerHTML = tabHTML(c); try { renderPreview(c); } catch { /* task preview */ } return; }
  if (c && t.id === 'st-body' && A.$('#st-count')) A.$('#st-count').textContent = `${t.value.length} / 160 characters${t.value.length > 160 ? ` (${Math.ceil(t.value.length / 153)} texts)` : ' (one text)'}`;
  if (c && ['st-subj', 'st-body', 'st-delay'].includes(t.id)) { lastField = t.id; const sw = A.$('#st-warn'); if (sw) sw.innerHTML = checkHTML(A.$('#st-subj')?.value || c.subject, A.$('#st-body').value, c); queueSteps(c); try { renderPreview(c); } catch { /* preview optional */ } return; }
  if (t.id === 'ac-name') { AC.name = t.value; return; }
  if (t.id === 'ac-limit') { const v = Math.round(+t.value); if (v >= 1) { AC.limit = Math.min(20000, v); AC.limitOn = true; const r = document.querySelector('[name="aclim"][value="some"]'); if (r) r.checked = true; acRefreshSum(); } return; }
  if (t.id === 'mq-q') { MQ.q = t.value; mqRender(['list', 'detail']); return; }
  if (t.id === 'nt-q') { NT.q = t.value; ntRefresh(); return; }
  if (t.id === 'nt-fname') { ntRenameFolder(t.value); return; }
  if (['nt-title', 'nt-subj', 'nt-body', 'nt-memo'].includes(t.id)) { ntLast = t.id === 'nt-title' || t.id === 'nt-memo' ? ntLast : t.id; if (t.id === 'nt-subj' || t.id === 'nt-body') grow(t); ntQueueSave(); return; }
  if (t.id === 'del-in') { const ok = t.value.trim() === 'DELETE'; const bt = document.querySelector('[data-o="delcampok"]'); if (bt) bt.disabled = !ok; return; }
  if (t.dataset && t.dataset.spf) { updateFallbackHints(); return; }
  if (t.dataset.msave !== undefined && c) {
    lastField = t.id;
    if (t.id === 'm-body') A.$('#m-count').textContent = `${t.value.length} characters`;
    A.$('#m-warn').innerHTML = checkHTML(A.$('#m-subj').value, A.$('#m-body').value, c);
    queueSave(c);
    try { renderPreview(c); } catch (err) { console.warn('preview', err); }
  }
}
function senderDraft() { const o = {}; document.querySelectorAll('[data-spf]').forEach(i => { o[i.dataset.spf] = i.value; }); return o; }
function updateFallbackHints() {
  const d = senderDraft();
  document.querySelectorAll('[data-fb]').forEach(h => {
    const k = h.dataset.fb, empty = !String(d[k] || '').trim();
    h.hidden = !empty; h.querySelector('b').textContent = fbHint(k, d);
    const inp = document.getElementById('sp-' + k); if (inp) inp.placeholder = fbHint(k, d).replace(/ \(.*\)$/, '');
  });
}
function onFocus(e) { if (e.target.dataset && e.target.dataset.msave !== undefined) lastField = e.target.id; }
function onChange(e) {
  const t = e.target, c = curCampaign();
  if (t.id === 'sp-business_id') { const sel = A.$('#sp-avatar_id'), bid = +t.value || null; if (sel) { sel.innerHTML = avOpts(bid, null); A.$('#sp-avf').hidden = !avatarsOf(bid).length; spAvSync(); } return; }
  if (t.id === 'sp-avatar_id') { spAvSync(); return; }
  if (t.dataset?.spf && SP_CHECKED.includes(t.dataset.spf)) { spCheckField(t.dataset.spf); return; }
  if (t.dataset?.apk || t.id === 'ap-pat' || t.id === 'ap-phone') {
    if (t.dataset.apk === 'phone' || t.id === 'ap-phone') { const r = normPhone(t.value); if (r.value) t.value = r.value; }
    if (t.dataset.apk === 'email') { const r = normEmail(t.value); if (r.value) t.value = r.value; }
    apCheck(false); return;
  }
  if (t.dataset.ssave && c) { const k = t.dataset.ssave; const v = ['daily_limit', 'window_start', 'window_end'].includes(k) ? +t.value : k === 'sender_id' ? (+t.value || null) : t.value; saveSetting(c, { [k]: v }); return; }
  if (['nc-from', 'nc-until'].includes(t.id)) { ncSum(); return; }
  if (t.name === 'ftpl' && c) { saveSetting(c, { file_template: t.value }).then(() => { const cc = curCampaign(); if (cc && cp(cc.id).tab === 'settings') A.$('#c-tab').innerHTML = tabHTML(cc); }); return; }
  if (t.name === 'pace' && c) { t.closest('.acseg').querySelectorAll('label').forEach(o => o.classList.toggle('on', o.querySelector('input').checked)); const h = A.$('#pace-help'); if (h) h.textContent = PACE_HELP[t.value]; saveSetting(c, { pace: t.value }); return; }
  const dl = t.closest && t.closest('[data-dl]');
  if (dl) {
    const key = dl.dataset.dl, custom = A.$(`[name="dl-${key}"][value="custom"]`).checked, n = A.$(`#dl-${key}-n`);
    dl.querySelectorAll('.acseg label').forEach(o => o.classList.toggle('on', o.querySelector('input[type=radio]').checked));
    n.disabled = !custom; n.closest('.dlin').hidden = !custom; if (custom && t.type === 'radio') { n.focus(); n.select(); }
    if (key === 'nc') { ncSum(); return; }
    if (key === 'settings' && c) saveSetting(c, { daily_limit: limitVal('settings') });
    return;
  }
  if (t.id === 'nt-stage') { NT.tag = t.value; ntRefresh(); return; }
  if (t.id === 'sp-biz' || t.id === 'sp-show') { SP[t.id === 'sp-biz' ? 'biz' : 'show'] = t.value; spRefresh(); return; }
  if (t.id === 'nt-biz') { const n = NT.notes.find(x => x.id === NT.sel); if (n) { n.business_id = +t.value || null; ntFlush({ business_id: n.business_id }).then(m => { const fs = A.$('#nt-folder'); if (m && fs) fs.innerHTML = folderSelect(m); }); } return; }
  if (t.id === 'nt-folder') { const n = NT.notes.find(x => x.id === NT.sel); if (n) ntFlush({ folder_id: +t.value || null }).then(m => m && A.toast(m.folder_id ? `Moved to ${noteLabel(folderOf(m))}` : 'Taken out of the folder')); return; }
  if (t.id === 'm-sender' && c) { variantOp(c, 'sender', +t.value || null); return; }
  if (t.name === 'accamp') { AC.cid = +t.value; AC.summary = null; acModal(); acSummary(); return; }
  const pick = t.closest && t.closest('[data-spick]');
  if (pick) {
    const key = pick.dataset.spick; t.closest('.spchip')?.classList.toggle('on', t.checked);
    if (key === 'nc') { NC.order = pickedSenders('nc', NC.order); spickRefresh('nc', NC.order.length); limitRefresh('nc', NC.order); ncSum(); return; }
    if (key === 'settings' && c) {
      const next = pickedSenders('settings', campSenderIds(c));
      if (!next.length) { t.checked = true; t.closest('.spchip')?.classList.add('on'); A.toast('Keep at least one sender profile.', 'alert'); return; }
      spickRefresh('settings', next.length); limitRefresh('settings', next);
      saveSetting(c, { senders: next }).then(() => refreshCampaignChrome(curCampaign()));
    }
    return;
  }
  if (t.name === 'smode' && c) { saveSetting(c, { mode: t.value }).then(() => { A.render(); loadOutreach(); }); return; }
  if (t.name === 'stwhen' || t.id === 'st-date' || t.id === 'st-time') { if (t.id === 'st-date' || t.id === 'st-time') A.$('#st-later').checked = true; const later = A.$('#st-later').checked; A.$('#st-o1').classList.toggle('on', !later); A.$('#st-o2').classList.toggle('on', later); A.$('#st-pick').hidden = !later; A.$('#st-go').textContent = later ? 'Schedule campaign' : 'Start campaign'; return; }
  if (t.id === 'ac-inc') { AC.includeContacted = t.checked; if (AC.fixed) { const r = sourceLeads(AC.src); AC.ids = r.ids; AC.pre = r.pre; } acSummary(); return; }
  if (t.id === 'ac-src') { pickSource(t.value); const nm = A.$('#ac-name'); if (nm) nm.value = AC.name; acSummary(); return; }
  if (t.name === 'aclim') { AC.limitOn = t.value === 'some'; if (AC.limitOn && AC.ids.length > 1 && AC.limit >= AC.ids.length) AC.limit = Math.ceil(AC.ids.length / 2); acModal(); if (AC.limitOn) { const i = A.$('#ac-limit'); if (i) { i.focus(); i.select(); } } return; }
  if (t.id === 'ac-limit') { const v = Math.max(1, Math.min(20000, Math.round(+t.value || 0))); t.value = v; AC.limit = v; AC.limitOn = true; const r = document.querySelector('[name="aclim"][value="some"]'); if (r) r.checked = true; acRefreshSum(); return; }
  if (t.name === 'acwhen' || t.id === 'ac-date' || t.id === 'ac-time') {
    if (t.id === 'ac-date') AC.date = t.value; if (t.id === 'ac-time') AC.time = t.value;
    if (t.name === 'acwhen') { AC.when = t.value; acModal(); }
    return;
  }
  if (t.id === 'mq-camp') { MQ.camp = +t.value || 0; mqRender(['list', 'detail']); return; }
}
function onKey(e) {
  if (RV.open && document.querySelector('.rvm')) {
    if (/INPUT|TEXTAREA/.test(e.target.tagName)) return;
    const b = document.querySelector(`.rvm [data-rvkey="${e.key}"]`);
    if (b) { e.preventDefault(); b.click(); return; }
    if (e.key === 'ArrowRight') { e.preventDefault(); rvGo(1); return; }
    if (e.key === 'ArrowLeft') { e.preventDefault(); rvGo(-1); return; }
  }
  if (document.querySelector('.pbmenu')) {   // a card's menu: Escape closes it, arrows move through it
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); ntMenuClose(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { const its = [...document.querySelectorAll('.pbmenu button')], i = its.indexOf(document.activeElement); e.preventDefault(); its[(i + (e.key === 'ArrowDown' ? 1 : -1) + its.length) % its.length]?.focus(); return; }
  }
  if (e.target.dataset?.apk && apKey(e)) return;
  if (e.key === 'Enter' && e.target.closest?.('.drawer') && e.target.dataset?.spf) { e.preventDefault(); document.querySelector('[data-o="savesender"]')?.click(); return; }
  if (e.target.id === 'nt-subj' && e.key === 'Enter') { e.preventDefault(); A.$('#nt-body')?.focus(); return; }   // a subject is one line
  if (e.target.id === 'nt-fname' && e.key === 'Enter') { e.preventDefault(); e.target.blur(); return; }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('.paper[data-note]')) { e.preventDefault(); e.target.click(); return; }
  if (e.target.id === 'del-in' && e.key === 'Enter') { e.preventDefault(); document.querySelector('[data-o="delcampok"]:not([disabled])')?.click(); return; }
  if (A.currentView() !== 'manual' || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || document.querySelector('.scrim') || e.metaKey || e.ctrlKey) return;
  const k = e.key.toLowerCase();
  if (k === 'j' || e.key === 'ArrowDown') { e.preventDefault(); mqMove(1); }
  else if (k === 'k' || e.key === 'ArrowUp') { e.preventDefault(); mqMove(-1); }
  else if (k === 's') { e.preventDefault(); mqAction('sent'); }
  else if (k === 'r') { const it = MQ.items[MQ.sel], c = it && OS.campaigns.find(x => x.id === it.campaign_id); if (c && c.mode !== 'manual') { e.preventDefault(); mqAction('retry'); } }
  else if (k === 'x') { e.preventDefault(); mqAction('skip'); }
  else if (k === 'f') { const a = document.querySelector('a.mqopen'); if (a) { e.preventDefault(); mqOpened(); window.open(a.href, '_blank', 'noopener'); } }
}

/* ------------------------------------------------------------------ lead panel: campaign history */
let openFor = null;   // campaign to expand when the lead panel opens from a campaign
const EVK = { sent: 'Sent', submitted: 'Sent (no confirmation)', sent_manual: 'Sent by you', failed: 'Didn’t go through', manual: 'Moved to your Manual queue', stopped: 'Sequence stopped', call_talked: 'Call: talked', call_voicemail: 'Call: left a voicemail', call_noanswer: 'Call: no answer' };
function seqTimeline(it, L) {
  const total = 1 + (it.steps || []).length;
  if (total < 2 && !(it.events || []).length) return '';
  const rows = (it.events || []).map(e => `<li class="ev-${e.kind.replace(/_.*/, '')}"><b>Step ${e.step}</b> ${EVK[e.kind] || e.kind}${e.detail && !/^Call:/.test(e.detail) ? ` <span>“${A.esc(e.detail.slice(0, 80))}”</span>` : ''}<small>${A.esc(A.whenPT(e.at).replace(' PT', ''))}</small></li>`);
  const nextSt = (it.steps || []).find(x => x.step === it.step);
  if (it.next_at && nextSt) rows.push(`<li class="ev-next"><b>Step ${it.step}</b> ${chOf(nextSt.channel).title} scheduled<small>${A.esc(A.whenPT(it.next_at).replace(' PT', ''))}</small></li>`);
  else if (L.status === 4 && total > 1) rows.push(`<li class="ev-stopped"><b>Replied</b> follow-ups stopped</li>`);
  return rows.length ? `<div class="ldo-tl"><h6>Sequence${total > 1 ? ` · ${total} steps` : ''}</h6><ul>${rows.join('')}</ul></div>` : '';
}
export async function leadOutreachInto(el, L) {
  if (!el) return;
  const expand = openFor; openFor = null;
  try {
    const r = await A.api('GET', `/api/leads/${L.id}/outreach`);
    if (!document.body.contains(el)) return;
    if (!r.items.length) { el.innerHTML = ''; return; }
    const ind = A.ST.industries.find(d => d.id === L.industry_id);
    const lead = { name: L.name, city: L.city, state: L.region, industry: ind ? ind.name : '' };
    el.innerHTML = `<div class="ldout">${L.status === 1 ? `<span class="help">In a campaign. This is set automatically.</span>` : ''}${r.items.map(it => {
      const why = it.status === 'sent' ? it.evidence : it.status === 'submitted' ? reasonText(it.reason || 'sent-no-confirmation') : reasonText(it.reason);
      const sentOrWill = SENT.includes(it.status) ? 'Message sent' : it.status === 'queued' || it.status === 'sending' ? 'Message that will be sent' : 'Message';
      const answers = (it.answers || '').split(' · ').filter(Boolean);
      const when = (lbl, t) => t ? `<div class="dk"><dt>${lbl}</dt><dd>${A.esc(A.whenPT(t))}</dd></div>` : '';
      return `<details class="ldo" ${expand === it.campaign_id || r.items.length === 1 ? 'open' : ''}><summary><div><b>${A.esc(it.campaign)}</b>${why ? `<small>${A.esc(why)}</small>` : ''}</div><div class="ldo-r">${pill(it.status)}<small class="num">${A.esc(A.whenPT(it.sent_at || it.updated_at).replace(' PT', ''))}</small></div></summary>
        <div class="ldo-b">
          <dl class="ld-dl">${when('Added', it.created_at)}${it.test_status ? `<div class="dk"><dt>Test run</dt><dd>${it.test_status === 'ready' ? 'Ready to send' : A.esc(reasonText(it.test_reason) || it.test_status)}</dd></div>` : ''}${when(it.status === 'sent_manual' ? 'Sent by you' : 'Sent', it.sent_at)}
            ${it.evidence && it.status !== 'queued' ? `<div class="dk"><dt>Site replied</dt><dd>“${A.esc(it.evidence)}”</dd></div>` : ''}
            ${it.form_url ? `<div class="dk"><dt>Form</dt><dd><a href="${A.esc(it.form_url)}" target="_blank" rel="noopener">${A.esc(domain(it.form_url))}${A.esc((() => { try { return new URL(it.form_url).pathname.replace(/\/$/, ''); } catch { return ''; } })())}</a></dd></div>` : ''}</dl>
          <div class="ldo-msg"><h6>${sentOrWill}${(() => { const snd = OS.senders.find(x => x.id === it.sender_id), cc = OS.campaigns.find(x => x.id === it.campaign_id); return `${cc && (cc.variants || []).length ? ` · variant ${A.esc(it.variant || 'A')}` : ''}${snd ? ` · as ${A.esc(snd.first_name)} ${A.esc(snd.last_name)}` : ''}`; })()}</h6><b>${A.esc(personalize(it.subject, lead, itemSender(it, OS.campaigns.find(x => x.id === it.campaign_id))))}</b><p>${A.esc(personalize(it.message, lead, itemSender(it, OS.campaigns.find(x => x.id === it.campaign_id))))}</p></div>
          ${answers.length ? `<div class="ldo-ans"><h6>Other answers the robot gave</h6><ul>${answers.map(a => { const i = a.indexOf(': '); return `<li><span>${A.esc(i > 0 ? a.slice(0, i) : 'Field')}</span><b>${A.esc(i > 0 ? a.slice(i + 2) : a)}</b></li>`; }).join('')}</ul></div>` : ''}
          ${seqTimeline(it, L)}
          <div class="row" style="justify-content:space-between">${SENT.concat('manual').includes(it.status) && L.status !== 4 && L.status !== 3 ? `<button class="btn sm" data-ldreplied="${it.id}">${A.ic('messages', 13)}Mark replied${it.steps && it.steps.length ? ' (stops follow-ups)' : ''}</button>` : '<span></span>'}<span class="row" style="gap:12px">${SENT.includes(it.status) ? `<button class="linkbtn muted" data-ldunsend="${it.id}" title="Marked sent by mistake? It goes back to waiting, or its follow-up step is due again">Mark not sent</button>` : ''}<a class="linkbtn muted" href="#campaign/${it.campaign_id}">Open campaign</a></span></div>
        </div></details>`;
    }).join('')}</div>`;
  } catch { el.innerHTML = ''; }
}

/* ------------------------------------------------------------------ install */
export function install(ctx) {
  A = ctx;
  // The old #messages address still works and lands on the Playbook.
  Object.assign(ctx.V, { campaigns: campaignsView, campaign: campaignView, manual: manualView, playbook: messagesView, messages: () => { setTimeout(() => { location.replace('#playbook'); }, 0); return loading(); }, senders: sendersView });
  Object.assign(ctx.MOUNT, {
    campaign: mountCampaign,
    campaigns: () => { if (!pollT && OS.loaded && OS.campaigns.some(c => jobActive(c.job))) pollT = setInterval(() => { if (!document.hidden) loadOutreach().then(() => A.currentView() === 'campaigns' && A.render()); }, 6000); },
    // Back on the queue with nothing changed since: keep what's loaded and only ask for new forms (after 5 minutes).
    manual: () => { if (MQ.loaded && MQ.loadedAt > Date.now() - 10 * 60e3 && !(A.api.wroteAt > MQ.loadedAt)) mqBack(); else if (MQ.loaded && !MQ.fresh && !MQ.quiet) { MQ.fresh = true; loadManual().then(() => { MQ.fresh = false; }); } },   // coming to the page, not a redraw
    playbook: () => { if (NT.loaded && !NT.fresh && !document.querySelector('.sheet')) { NT.fresh = true; loadNotes().then(() => { NT.fresh = false; }); } },
  });
  Object.assign(ctx.TITLES, { campaigns: 'Campaigns', campaign: 'Campaign', manual: 'Manual queue', playbook: 'Playbook', messages: 'Playbook', senders: 'Sender profiles' });
  ctx.CRUMBS.campaign = (arg) => { const c = OS.campaigns.find(x => x.id === +arg); return `<a href="#campaigns">Campaigns</a><span>›</span><b>${A.esc(c ? c.name : 'Campaign')}</b>`; };
  ctx.NAV_ACTIVE.campaign = 'campaigns';
  installVarPicker();
  document.addEventListener('click', onClick);
  document.addEventListener('input', onInput);
  document.addEventListener('focusin', onFocus);
  document.addEventListener('change', onChange);
  document.addEventListener('keydown', onKey);
  document.addEventListener('paste', e => { if (e.target.dataset?.apk) apPaste(e); });
  document.addEventListener('pointerdown', ntPointerDown);
  document.addEventListener('pointermove', ntPointerMove);
  document.addEventListener('pointerup', ntPointerUp);
  document.addEventListener('pointercancel', ntPointerUp);
  document.addEventListener('touchmove', (e) => { if (ntDrag.started || ntDrag.armed && ntDrag.card) e.preventDefault(); }, { passive: false });
  window.addEventListener('hashchange', () => { stopPoll(); flushSave(); ntFlush(); flushSteps(); ntMenuClose(); });
  addEventListener('scroll', () => document.querySelector('.pbmenu') && ntMenuClose(), { passive: true });
  document.addEventListener('pointerdown', (e) => { if (document.querySelector('.pbmenu') && !e.target.closest?.('.pbmenu, [data-nmenu], [data-bizmenu]')) ntMenuClose(); }, true);
  document.addEventListener('lh-ext-ready', () => { if (A.currentView() === 'manual' && MQ.loaded) mqPaint(); });
  document.addEventListener('lh-ext-pending', mqExtPending);
  setInterval(() => { if (!document.hidden && mqBox().length) mqFlush(); }, 5 * 60e3);   // marks kept in this browser, while the page is open
  document.addEventListener('click', (e) => { if (e.target.closest?.('[data-mqopened]')) mqOpened(); }, true);
  document.addEventListener('visibilitychange', mqBack);
  window.addEventListener('beforeunload', () => { if (pendingSave) navigator.sendBeacon && flushSave(); });
}
// Campaigns dot: only for problems with a campaign you haven't dismissed (a full Manual queue already has its own count).
const navDot = () => { const al = (OS.alerts || []).filter(a => a.key !== 'manual' && !dismissedAlert(a.key)); return al.some(a => a.level === 'bad') ? 'bad' : al.length ? 'warn' : ''; };
export const outreachNav = () => [['campaigns', 'Campaigns', 'campaigns', 0, navDot()], ['manual', 'Manual queue', 'manual', OS.manual], ['playbook', 'Playbook', 'playbook'], ['senders', 'Sender profiles', 'senders']];


/* ------------------------------------------------------------------ review test results (the accuracy answer key) */
const RV = { open: false, list: [], i: 0, done: 0 };
const RV_Q = {
  ready: ['Did the robot fill the right form correctly?', [['right', 'Yes, right form and fields'], ['wrong_fields', 'Some fields wrong or empty'], ['not_contact', 'Not the contact form']]],
  captcha: ['Is there a CAPTCHA a person has to solve?', [['captcha_ok', 'Yes, there is'], ['captcha_wrong', 'No CAPTCHA here']]],
  none: ['Is there really no contact form here?', [['correct_none', 'Right, no form'], ['missed_form', 'There is a form']]],
};
const rvKind = it => it.test_status === 'ready' ? 'ready' : it.test_reason === 'captcha' ? 'captcha' : 'none';
async function openReview(c) {
  if (!c) return;
  RV.open = true; RV.cid = c.id; RV.list = []; RV.i = 0; RV.done = 0;
  rvRender();
  try {
    const r = await A.api('GET', `/api/outreach/items?campaign=${c.id}&test=1&limit=500`);
    RV.list = r.items.filter(i => i.shot_at).sort((a, b) => (a.review ? 1 : 0) - (b.review ? 1 : 0));
  } catch (e) { A.toast(e.message, 'alert'); }
  rvRender();
}
function rvGo(d) { RV.i = Math.max(0, Math.min(RV.list.length, RV.i + d)); rvRender(); }
async function rvVerdict(v) {
  const it = RV.list[RV.i]; if (!it) return;
  try { const r = await A.api('POST', `/api/outreach/${it.id}/review`, { review: v }); if (!it.review) RV.done++; it.review = v; RV.score = r; } catch (e) { A.toast(e.message, 'alert'); return; }
  rvGo(1);
}
function rvRender() {
  const it = RV.list[RV.i], n = RV.list.length;
  const head = `<div class="rv-h"><div><h2>Review test results</h2><p>${n ? `${Math.min(RV.i + 1, n)} of ${n} · ${RV.list.filter(x => x.review).length} checked` : 'Loading…'}</p></div><button class="btn ghost sm" data-act="close" aria-label="Close">${A.ic('x')}</button></div>`;
  let body;
  if (!n) body = `<div class="rv-empty">${RV.list === null ? '' : '<span class="spin"></span>'}</div>`;
  else if (!it) body = `<div class="rv-empty"><b>All checked</b><span>Thanks. Your answers set the form detection and field accuracy on the Usage page scorecard.</span><button class="btn primary" data-act="close">Done</button></div>`;
  else {
    const k = rvKind(it), [q, opts] = RV_Q[k];
    const said = k === 'ready' ? `Filled the form, ready to send${it.evidence ? `: ${A.esc(it.evidence.replace(/^Filled /, '').replace(/, ready.*$/, ''))}` : ''}` : k === 'captcha' ? 'Found a CAPTCHA, so it would go to your Manual queue' : `Found no usable contact form${it.test_reason && it.test_reason !== 'no-form' ? ` (${A.esc(reasonText(it.test_reason))})` : ''}`;
    body = `<div class="rv-b">
      <div class="rv-shot"><img src="/api/outreach/${it.id}/shot" alt="What the robot saw on ${A.esc(it.name)}"></div>
      <div class="rv-side">
        <div><b class="rv-name">${A.esc(it.name)}</b><a class="rv-site" href="${A.esc(it.form_url || it.website || '#')}" target="_blank" rel="noopener noreferrer">${A.esc(domain(it.form_url || it.website))} ${A.ic('ext', 12)}</a></div>
        <div class="rv-said"><span>The robot says</span><b>${said}</b></div>
        ${k === 'ready' && it.answers ? `<div class="rv-ans"><span>Extra answers it chose</span><p>${A.esc(it.answers)}</p></div>` : ''}
        <div class="rv-q"><span>${q}</span>${opts.map(([v, l], i) => `<button class="btn ${it.review === v ? 'primary' : ''}" data-rv="${v}" data-rvkey="${i + 1}"><kbd>${i + 1}</kbd>${l}</button>`).join('')}</div>
        <p class="help">The picture shows the page as the robot left it. Open the site if you're unsure.</p>
        <div class="rv-nav"><button class="btn ghost sm" data-o="rvprev" ${RV.i ? '' : 'disabled'}>${A.ic('back', 13)}Back</button><button class="btn ghost sm" data-o="rvskip">Skip ${A.ic('arrow', 13)}</button></div>
      </div></div>`;
  }
  A.$('#overlay').innerHTML = `<div class="scrim modal-scrim" data-act="close"><div class="modal rvm" data-stop role="dialog" aria-label="Review test results">${head}${body}</div></div>`;
}
document.addEventListener('click', (e) => { const b = e.target.closest('[data-rv]'); if (b && RV.open) rvVerdict(b.dataset.rv); });

/* Manual queue panes fill the window below them once (on open and resize, never on scroll), and scroll inside. */
function fitMq() {
  const g = document.querySelector('.mqgrid'); if (!g) return;
  if (innerWidth <= 900) { g.style.removeProperty('--mqh'); return; }
  const h = Math.max(420, Math.round(innerHeight - (g.getBoundingClientRect().top + scrollY) - 20)) + 'px';
  if (g.style.getPropertyValue('--mqh') !== h) g.style.setProperty('--mqh', h);
}
addEventListener('resize', fitMq);
new MutationObserver(() => { const g = document.querySelector('.mqgrid'); if (g && !g.style.getPropertyValue('--mqh')) fitMq(); }).observe(document.documentElement, { childList: true, subtree: true });
