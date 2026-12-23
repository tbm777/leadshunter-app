// The sprint at the top of the Overview: the main target, a goal for each week, and what came in.
// Every change is kept in this browser first and then sent. When LeadsHunter can't take it (over its daily Cloudflare
// allowance, or offline) it stays here and goes out with the next Campaigns refresh, so this never needs its own polling.
import { merge, same, saveSprint, saveWeek, addEntry, removeEntry, sprintView, formula, addDays, mondayOf, DEFAULT_HANDS } from './shared/sprint.js';

let A, S = null, sending = false, failed = false, known = false;   // S = { doc, dirty }; known: we heard from the server
const KEY = 'lh-sprint', WORDS = { hand: 'YES', customer: 'BOOM' };
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const dFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }), dLong = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric' });
const day = (d, f = dFmt) => f.format(new Date(d + 'T12:00:00Z'));
const usd = n => '$' + A.fmt(n), plural = (n, w) => `${A.fmt(n)} ${w}${n === 1 ? '' : 's'}`;
const $ = s => A.$(s), esc = s => A.esc(s);

/* ---- keep and send */
function read() { try { const b = JSON.parse(localStorage.getItem(KEY) || 'null'); if (b?.doc) return { doc: merge(b.doc, null), dirty: +b.dirty || 0 }; } catch { /* storage blocked */ } return null; }
function load() {   // another tab may have saved since: take both
  const b = read(); if (!b) return S ||= { doc: { sprints: [] }, dirty: 0 };
  return S = S ? { doc: merge(b.doc, S.doc), dirty: Math.max(b.dirty, S.dirty) } : b;
}
function store() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { /* kept in memory until it is sent */ } }
function change(f) { load(); S = { doc: f(S.doc), dirty: Date.now() }; store(); draw(); push(); }
async function push() {
  if (sending || !S?.dirty) return;
  sending = true; const was = S.dirty;
  try {
    const r = await A.api('POST', '/api/sprint', S.doc);
    load(); S.doc = merge(S.doc, r.sprint); if (S.dirty === was) S.dirty = 0;
    // The other tab's copy is the one marked "to send": clear that mark too, but only for what was just sent.
    store(); failed = false;
  } catch { failed = true; }
  sending = false; draw();
  if (!failed && S.dirty) push();   // changed again while sending
}
/** What the server has, with every Campaigns refresh. It answered, so anything waiting here can go out now. */
export function sprintFrom(doc) {
  if (doc === undefined) return;
  load(); known = true;
  if (doc && !same(doc, S.doc)) { S.doc = merge(S.doc, doc); store(); }
  draw(); push();
}
/** Signing out: nothing about the sprint stays in this browser, unless it was never sent. */
export async function sprintSignOut() { load(); await push(); if (!S.dirty) { try { localStorage.removeItem(KEY); } catch { /* ignore */ } S = null; known = false; } }

/* ---- the card */
const hour = () => +new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: '2-digit', hourCycle: 'h23' }).format(new Date());
const view = () => sprintView(load().doc.sprints.at(-1), today(), hour());
const wd = (d, w = 'short') => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: w }).format(new Date(d + 'T12:00:00Z'));
/** How many a day, and on which days: Friday and Saturday never count. */
function pace(v) {
  const n = A.fmt(v.toGo), t = today(), d = v.days, now = d[0] === t;
  if (!d.length) return `${n} more this week`;
  if (d.length === 1) return `${n} more ${now ? 'today' : `on ${wd(d[0], 'long')}`}`;
  if (v.toGo < d.length) return `${n} more by ${wd(d.at(-1), 'long')}`;
  const l = d.map(x => (x === t ? 'today' : wd(x)));
  return `${n} more, ${v.toGo % d.length ? 'about ' : ''}<b class="num">${A.fmt(v.perDay)} a day</b> ${now ? 'for' : 'on'} ${l.slice(0, -1).join(', ')} and ${l.at(-1)}`;
}
const bar = (n, of) => `<div class="sn-bar" aria-hidden="true"><i style="width:${of > 0 ? Math.min(100, n / of * 100).toFixed(1) : 0}%"></i></div>`;
const HAND = '<path class="f" stroke="none" d="M6 14V6a2 2 0 0 1 4 0V4a2 2 0 0 1 4 0v2a2 2 0 0 1 4 0v2a2 2 0 0 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-6-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L6 14z"/><path d="M18 11V6a2 2 0 0 0-4 0"/><path d="M14 10V4a2 2 0 0 0-4 0v2"/><path d="M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/>';
/** A small crowd of solid hands: rows of them fan out behind one in front, smaller and lighter towards the back. */
const FINGERS = 'M7.7 13V5.6M11.5 13V3.6M15.3 13V4.2M19.1 13V6.6', THUMB = 'M8.6 18.4 3.6 13.6', PALM = 'M6 12.4h14.8v3.4a6.2 6.2 0 0 1-6.2 6.2h-1.4a7.2 7.2 0 0 1-7.2-7.2z';
const one = (x, y, size, turn, fill, arm) => { const draw = (c, more) => `${arm ? `<path d="M13.2 17V${arm}" stroke="${c}" stroke-width="${8.6 + more}"/>` : ''}<path d="${FINGERS}" stroke="${c}" stroke-width="${2.9 + more}"/><path d="${THUMB}" stroke="${c}" stroke-width="${3.2 + more}"/><path d="${PALM}" fill="${c}" stroke="${c}" stroke-width="${more || 0.2}"/>`;
  return `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${turn.toFixed(1)}) scale(${(size / 24).toFixed(3)}) translate(-13 -22)" fill="none" stroke-linecap="round" stroke-linejoin="round">${draw('var(--surface)', 2.6)}${draw(fill, 0)}</g>`; };
const fan = (n, rx, ry, spread, size, shade, base) => Array.from({ length: n }, (_, i) => { const t = i / (n - 1) * 2 - 1, r = t * spread * Math.PI / 180; return one(60 + Math.sin(r) * rx, base - Math.cos(r) * ry, size, t * spread * 0.42, `color-mix(in srgb,var(--accent) ${shade}%,var(--surface))`); }).join('');
const CROWD = `<svg class="sn-crowd" viewBox="5 0 112 72" aria-hidden="true">${fan(9, 55, 52, 66, 12, 24, 67)}${fan(6, 45, 36, 62, 17, 40, 67)}${fan(4, 34, 18, 66, 23, 62, 70)}${one(60, 70, 34, 0, 'var(--accent)')}</svg>`;
/** The picture on the two dialogs that count something: arms going up one after another. Drawn 560 wide, cut at the sides on a narrow screen. */
const up = (i, inner, cls = '') => `<g class="up ${cls}" style="--i:${i}"><g>${inner}</g></g>`;
const tint = p => `color-mix(in srgb,var(--accent) ${p}%,var(--surface))`;
const row = (xs, y, size, p, from) => xs.map(([x, dy, turn], i) => up(from + (i * 5) % xs.length, one(x, y + dy, size, turn, tint(p), 110))).join('');
const art = inner => `<div class="sn-art" aria-hidden="true"><svg viewBox="0 0 560 120" preserveAspectRatio="xMidYMax slice">${inner}</svg></div>`;
const FAR = [[16, 4, -6], [58, -4, 5], [100, 3, -4], [141, -6, 6], [184, 1, -5], [228, -8, 3], [332, -8, -3], [376, 1, 5], [419, -6, -6], [460, 3, 4], [502, -4, -5], [544, 4, 6]], BACK = row(FAR, 66, 24, 24, 0);
const ART = {
  hand: art(BACK + row([[92, 4, -7], [152, -3, 5], [212, 3, -6], [348, 3, 6], [408, -3, -5], [468, 4, 7]], 98, 34, 50, 3) + up(8, one(280, 104, 66, 0, 'var(--accent)', 60), 'wave')),
  customer: art(row(FAR.filter(([x]) => Math.abs(x - 280) > 70), 66, 24, 24, 0) + up(4, one(252, 92, 66, 24, tint(72), 90), 'five l') + up(4, `<g transform="translate(560 0) scale(-1 1)">${one(252, 92, 66, 24, 'var(--accent)', 90)}</g>`, 'five r') + `<g class="ray" fill="none" stroke="var(--star)" stroke-width="4" stroke-linecap="round"><path d="M280 20V8M252 24l-6-10M308 24l6-10M228 38l-10-6M332 38l10-6"/></g>`),
};
/** One hand for each person needed this week, green once they showed interest. Past 40: the crowd and a bar, for any number. */
const hands = (got, of, fresh = 0) => !of ? '' : of > 40 ? `<div class="sn-many">${CROWD}${bar(got, of)}</div>` : `<div class="sn-hands" aria-hidden="true">${Array.from({ length: of }, (_, i) => `<svg class="${i < got ? 'on' : ''}${i < got && i >= got - fresh ? ' pop' : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${HAND}</svg>`).join('')}</div>`;
function weekCell(w, v) {
  const past = w.closed || w.i < v.cur, on = !v.done && w.i === v.cur;
  return `<button class="sn-wk ${on ? 'on' : past ? 'past' : ''}" data-sn="week" data-i="${w.i}"${on ? ' aria-current="step"' : ''}><span>Week ${w.n}${w.hit ? A.ic('check', 14) : ''}</span>
    <b class="${w.goal ? '' : 'none'}">${w.goal ? esc(w.goal) : past ? 'No goal was set' : 'Set a goal'}</b></button>`;
}
export function sprintCard(force) {
  if (!A) return '';
  const v = view();
  if (!v) return known || force ? `<section class="sn sn-none"><div><b>What are you aiming for?</b><span>Set one target for the next few weeks, and a goal for each week.</span></div><button class="btn primary" data-sn="plan">Set a target</button></section>` : '';
  const w = v.week, began = w.from <= today();
  const now = v.done
    ? `<div class="sn-top"><div><p>Weeks ${v.first} to ${v.first + v.weeks.length - 1}</p><h2>${v.reached ? 'You hit the target' : 'This sprint is finished'}</h2></div><div class="sn-act"><button class="btn primary" data-sn="next">Plan the next sprint</button></div></div>`
    : `<div class="sn-top"><div><p>Week ${w.n}, ${day(w.from, dLong)} to ${day(w.to, dLong)}</p><h2><button data-sn="week" data-i="${v.cur}">${w.goal ? esc(w.goal) : 'Set this week’s goal'}</button></h2></div>
        <div class="sn-act"><button class="btn" data-sn="customer">Customer landed</button><button class="btn primary" data-sn="hand">${A.ic('plus', 15)}Interested</button></div></div>
      ${hands(w.got, w.hands)}
      <div class="sn-say"><span><b class="num">${A.fmt(w.got)}${w.hands ? ` of ${A.fmt(w.hands)}` : ''}</b> ${w.got === 1 && !w.hands ? 'person' : 'people'} raised their hand</span>
        <span class="sn-pace">${v.late ? '' : `<span>${!began ? `Starts ${day(w.from, dLong)}` : !w.hands ? '' : !v.toGo ? 'Everyone you needed is in' : pace(v)}</span>`}
        ${v.due ? `<button class="linkbtn" data-sn="week" data-i="${v.due.i}">${v.late ? `Week ${v.due.n} is over. Write its review` : `Close week ${v.due.n}`}</button>` : ''}<button class="linkbtn" data-sn="math">See the math</button></span></div>`;
  const wait = S.dirty && failed ? `<p class="sn-sync">${A.ic('clock', 14)}Saved on this device. It syncs by itself when LeadsHunter is back.</p>` : '';
  return `<section class="sn ${v.weeks.length > 4 ? 'many' : ''}" aria-label="Sprint">${now}
    <div class="sn-sp" style="--n:${v.weeks.length}"><div class="sn-money"><div><b class="num">${usd(v.money)}</b> of ${usd(v.target)}</div>${bar(v.money, v.target)}<small><span>${v.reached ? 'Target reached' : `By ${day(v.end, dLong)}`}</span><span>${S.doc.sprints.length > 1 ? '<button class="linkbtn" data-sn="history">Past sprints</button>' : ''}<button class="linkbtn" data-sn="plan">Edit</button></span></small></div>
      <div class="sn-wks">${v.weeks.map(x => weekCell(x, v)).join('')}</div></div>
    ${v.details ? `<p class="sn-det">${esc(v.details)}</p>` : ''}${wait}</section>`;
}
/** Redraw only when something changed, so nothing under the pointer or the keyboard jumps. */
export function draw() {
  const el = document.getElementById('sn-wrap'); if (!el) return;
  const h = sprintCard(el.dataset.force === '1'); if (el._h === h) return;
  const f = el.contains(document.activeElement) ? document.activeElement : null, sel = f && `[data-sn="${f.dataset.sn}"]${f.dataset.i ? `[data-i="${f.dataset.i}"]` : ''}`;
  el.innerHTML = el._h = h; if (sel) el.querySelector(sel)?.focus();
}

/* ---- dialogs. A click beside a form never closes it, so nothing written is lost by accident. */
const dialog = (label, inner, cls = '', free = false) => { $('#overlay').innerHTML = `<div class="scrim modal-scrim sn-scrim"${free ? ' data-act="close"' : ''}><div class="modal sn-m ${cls}"${free ? ' data-stop' : ''} role="dialog" aria-modal="true" aria-label="${label}">${inner}</div></div>`; };
const top = (h, p) => `<div class="card-h"><div><h2>${h}</h2>${p ? `<p>${p}</p>` : ''}</div><button class="btn ghost sm" data-act="close" aria-label="Close">${A.ic('x')}</button></div>`;
const foot = inner => `<div class="card-h sn-f"><span class="sn-err" id="sn-err" role="alert"></span>${inner}</div>`;
const err = (m, id) => { const e = $('#sn-err'); if (e) e.textContent = m; if (id) $(id)?.focus(); };
const val = id => ($(id)?.value || '').trim();
const num = id => { const t = val(id).replace(/[$,\s]/g, ''); return /^\d+(\.\d+)?$/.test(t) ? Math.round(+t) : null; };

let P = null;   // the sprint being planned
function plan(fresh) {
  const last = load().doc.sprints.at(-1), v = view();
  if (last && !fresh) P = { id: last.id, start: last.start, weeks: last.weeks, first: last.first, target: last.target, details: last.details, goals: v.weeks.map(w => ({ goal: w.goal, hands: w.hands })) };
  else {
    const next = last && addDays(last.start, last.weeks * 7), mon = mondayOf(today());
    P = { id: null, start: next && next > mon ? next : mon, weeks: last?.weeks || 3, first: last ? last.first + last.weeks : 1, target: last?.target || '', details: '', goals: [], after: last?.start };
  }
  dialog(P.id ? 'Edit sprint' : 'Plan a sprint', `${top(P.id ? 'Edit sprint' : 'Plan a sprint', 'One target, and a goal for each week. You can change all of it later.')}
    <div class="card-b sn-form"><div class="field"><label for="sn-target">Main target</label><div class="sn-usd"><span aria-hidden="true">$</span><input class="input big" id="sn-target" inputmode="numeric" autocomplete="off" value="${P.target === '' ? '' : A.fmt(P.target)}"></div></div>
      <div class="sn-3"><div class="field"><label for="sn-weeks">Length</label><div class="sn-in"><input class="input" id="sn-weeks" type="number" min="1" max="12" value="${P.weeks}" aria-label="Length in weeks"><span class="end" aria-hidden="true">weeks</span></div></div>
        <div class="field"><label for="sn-first">First week</label><div class="sn-in"><span aria-hidden="true">Week</span><input class="input wk" id="sn-first" type="number" min="1" max="999" value="${P.first}" aria-label="First week number"></div></div>
        <div class="field"><label for="sn-start">Starts on</label><input class="input" id="sn-start" type="date" value="${P.start}"></div></div>
      <div class="sn-goals" id="sn-goals"></div>
      <div class="field"><label for="sn-details">Details (optional)</label><textarea class="input" id="sn-details" rows="2" maxlength="1000">${esc(P.details)}</textarea></div></div>
    ${foot(`<button class="btn" data-act="close">Cancel</button><button class="btn primary" data-sn="plansave">${P.id ? 'Save changes' : 'Start sprint'}</button>`)}`);
  goals(); if (!P.id) $('#sn-target').focus();
}
function keepGoals() { document.querySelectorAll('#sn-goals [data-g]').forEach(r => { P.goals[+r.dataset.g] = { goal: r.querySelector('.g').value.trim(), hands: Math.max(0, Math.round(+r.querySelector('.h').value) || 0) }; }); }
function goals() {
  keepGoals();
  const n = Math.min(12, Math.max(1, num('#sn-weeks') || P.goals.length || 1)), first = num('#sn-first') || 1;
  $('#sn-goals').innerHTML = `<div class="sn-gh"><span>Goal for each week</span><span>Interested people</span></div>` + Array.from({ length: n }, (_, i) => { const g = P.goals[i] || { goal: '', hands: DEFAULT_HANDS };
    return `<div class="sn-g" data-g="${i}"><label for="sn-g${i}">Week ${first + i}</label><input class="input g" id="sn-g${i}" maxlength="160" value="${esc(g.goal)}" ${i ? '' : 'placeholder="For example: book five calls"'}><input class="input h" type="number" min="0" max="9999" value="${g.hands}" aria-label="Interested people needed in week ${first + i}"></div>`; }).join('')
    + '<p class="help">If 5 in 100 interested people become customers, one customer takes 20.</p>';
}
function planSave() {
  keepGoals();
  const target = num('#sn-target'), weeks = num('#sn-weeks'), first = num('#sn-first'), start = val('#sn-start');
  if (!target) return err('Add the target in dollars.', '#sn-target');
  if (!(weeks >= 1 && weeks <= 12)) return err('A sprint is 1 to 12 weeks.', '#sn-weeks');
  if (!(first >= 1 && first <= 999)) return err('Add the number of the first week.', '#sn-first');
  if (!/^\d{4}-\d\d-\d\d$/.test(start)) return err('Pick the day it starts.', '#sn-start');
  if (P.after && start <= P.after) return err('This has to start after the last sprint.', '#sn-start');
  const p = { ...P, target, weeks, first, start, details: val('#sn-details'), goals: P.goals.slice(0, weeks) }, isNew = !P.id;
  change(d => saveSprint(d, p)); A.closeOverlay(); A.toast(isNew ? 'Sprint started' : 'Sprint saved');
}

let W = null;   // the open week: { id, i, ro }
function entries(w) {
  if (!w.log.length) return '';
  return `<details class="sn-log"><summary>Fix a wrong count</summary>${w.log.slice().reverse().map(e => `<div><span>${e.k === 'customer' ? `Customer, ${usd(e.amt)}` : `${A.fmt(e.n)} interested`}</span><small>${A.whenPT(e.t)}</small><button class="linkbtn" data-sn="undo" data-e="${e.id}">Remove</button></div>`).join('')}</details>`;
}
const figures = w => `<div class="sn-fig" id="sn-fig"><div><b class="num">${A.fmt(w.got)}</b><span>interested</span></div><div><b class="num">${A.fmt(w.customers)}</b><span>customer${w.customers === 1 ? '' : 's'}</span></div><div><b class="num">${usd(w.money)}</b><span>earned</span></div></div>`;
function week(i, id) {
  const s = id ? load().doc.sprints.find(x => x.id === id) : load().doc.sprints.at(-1), v = sprintView(s, today()), w = v.weeks[i], nx = v.weeks[i + 1];
  W = { id: s.id, i };
  const future = !w.closed && i > v.cur, area = (k, l) => `<div class="field"><label for="sn-${k}">${l}</label><textarea class="input" id="sn-${k}" rows="2" maxlength="3000">${esc(w[k])}</textarea></div>`;
  dialog(`Week ${w.n}`, `${top(`Week ${w.n}`, `${day(w.from, dLong)} to ${day(w.to, dLong)}`)}
    <div class="card-b sn-form"><div class="sn-2"><div class="field"><label for="sn-goal">Goal</label><input class="input big" id="sn-goal" maxlength="160" value="${esc(w.goal)}"></div>
      <div class="field"><label for="sn-hands">Interested people</label><input class="input big" id="sn-hands" type="number" min="0" max="9999" value="${w.hands}"></div></div>
      ${future ? '' : `${figures(w)}<div id="sn-logw">${entries(w)}</div>
      <label class="sn-hit"><input type="checkbox" id="sn-hit" ${w.hit ? 'checked' : ''}><span>We reached this goal</span></label>
      ${area('won', 'Achievements')}${area('notes', 'Notes')}${area('need', 'What we need next week')}
      ${nx && !w.closed ? `<div class="field"><label for="sn-ngoal">Goal for week ${nx.n}</label><input class="input" id="sn-ngoal" maxlength="160" value="${esc(nx.goal)}"></div>` : ''}`}</div>
    ${foot(future || w.closed ? `${w.closed ? '<button class="btn ghost" data-sn="reopen">Reopen week</button>' : '<button class="btn" data-act="close">Cancel</button>'}<button class="btn primary" data-sn="weeksave">Save</button>`
      : `<button class="btn" data-sn="weeksave">Save for now</button><button class="btn primary" data-sn="weekclose">Close week ${w.n}</button>`)}`);
}
function weekSave(extra, msg) {
  const { id, i } = W, p = { goal: val('#sn-goal'), hands: Math.max(0, num('#sn-hands') ?? DEFAULT_HANDS), ...extra };
  if ($('#sn-hit')) Object.assign(p, { hit: $('#sn-hit').checked ? 1 : 0, won: val('#sn-won'), notes: val('#sn-notes'), need: val('#sn-need') });
  const ng = $('#sn-ngoal') && val('#sn-ngoal');
  change(d => { let n = saveWeek(d, id, i, p); if (ng !== null && ng !== (n.sprints.find(s => s.id === id).wk[i + 1]?.goal || '')) n = saveWeek(n, id, i + 1, { goal: ng }); return n; });
  A.closeOverlay(); A.toast(msg);
}
function history() {
  const all = load().doc.sprints.slice(0, -1).reverse().map(s => sprintView(s, today()));
  dialog('Past sprints', `${top('Past sprints')}<div class="card-b sn-hist">${all.map(v => `<div><div class="sn-hh"><b>${day(v.start)} to ${day(v.end)}</b><span class="num">${usd(v.money)} of ${usd(v.target)}</span></div>${v.weeks.map(w => `<button data-sn="week" data-i="${w.i}" data-id="${v.id}"><span>Week ${w.n}</span><b>${w.goal ? esc(w.goal) : 'No goal was set'}</b>${w.hit ? A.ic('check', 14) : ''}</button>`).join('')}</div>`).join('')}</div>`);
}

/* ---- counting someone: type the word, each letter lights up. Nothing is counted by a stray click. */
let C = null;
function ask(kind) {
  const v = view(); if (!v) return;
  C = { kind, i: v.cur, id: v.id, word: WORDS[kind], n: 0, done: false }; const c = kind === 'customer';
  dialog(c ? 'Customer landed' : 'Someone is interested', `<button class="btn ghost sm sn-x" data-act="close" aria-label="Close">${A.ic('x')}</button>${ART[kind]}<div class="sn-c" id="sn-c">
    <h2>${c ? 'You landed a customer' : 'Someone raised their hand'}</h2>
    ${c ? '<div class="field"><label for="sn-amt">What are they paying?</label><div class="sn-usd"><span aria-hidden="true">$</span><input class="input big" id="sn-amt" inputmode="numeric" autocomplete="off"></div></div>' : '<div class="sn-count"><label for="sn-count">How many?</label><input class="input" id="sn-count" type="number" inputmode="numeric" min="1" max="999" value="1"></div>'}
    <div class="sn-type"><label for="sn-word">Type ${C.word} to count ${c ? 'it' : 'them'}</label><div class="sn-tiles" id="sn-tiles"><input id="sn-word" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="12">${[...C.word].map(l => `<i aria-hidden="true">${l}</i>`).join('')}</div></div>
    <span class="sn-err" id="sn-err" role="alert"></span></div>`, 'sn-cm');
  $(c ? '#sn-amt' : '#sn-word').focus();
}
function typed(inp) {
  if (!C || C.done) return;
  const t = inp.value.toUpperCase().replace(/[^A-Z]/g, ''); let n = 0; while (n < C.word.length && t[n] === C.word[n]) n++;
  const box = $('#sn-tiles');
  if (n && $('#sn-err').textContent && num(C.kind === 'hand' ? '#sn-count' : '#sn-amt')) err('');
  if (t.length > n) { inp.value = C.word.slice(0, n); box.classList.remove('no'); void box.offsetWidth; box.classList.add('no'); }
  C.n = n; box.querySelectorAll('i').forEach((el, i) => el.classList.toggle('on', i < n));
  if (n === C.word.length) count();
}
function count() {
  const c = C.kind === 'customer', amt = c ? num('#sn-amt') : 0, n = c ? 1 : num('#sn-count');
  if (c ? !amt : !(n >= 1 && n <= 999)) { $('#sn-word').value = ''; C.n = 0; $('#sn-tiles').querySelectorAll('i').forEach(el => el.classList.remove('on')); return c ? err('Add the amount first, then type the word.', '#sn-amt') : err('Add a number from 1 to 999, then type the word.', '#sn-count'); }
  C.done = true; change(d => addEntry(d, C.id, C.i, C.kind, amt, Date.now(), n));
  const v = view(), w = v.week;
  $('#sn-c').innerHTML = `<div class="sn-tiles won" aria-hidden="true">${[...C.word].map((l, i) => `<i class="on" style="--i:${i}">${l}</i>`).join('')}${c ? `<em>${Array.from({ length: 16 }, (_, i) => `<s style="--a:${i * 22.5}deg;--d:${70 + (i * 37) % 60}px"></s>`).join('')}</em>` : ''}</div>
    <div role="status"><div class="sn-big num">${c ? usd(v.money) : A.fmt(w.got)} <small>of ${c ? usd(v.target) : `${A.fmt(w.hands)} interested`}</small></div>${c ? bar(v.money, v.target) : hands(w.got, w.hands, n)}
    <p>${c ? (v.reached ? 'You hit the target.' : `${usd(v.target - v.money)} to go.`) : v.toGo ? `${A.fmt(v.toGo)} to go this week.` : 'Everyone you needed this week is in.'}</p></div>
    <div class="sn-act"><button class="btn" data-sn="${C.kind}">Add another</button><button class="btn primary" data-act="close" id="sn-ok">Done</button></div>`;
  $('#sn-ok').focus();
}

/* ---- the math: a formula to play with, from the forms you send up to the customer. Nothing here is counted or saved. */
const LI = {
  mail: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m4 7.5 8 6 8-6"/>',
  chat: '<path d="M4 5.5h16v11h-8.5L7 20v-3.5H4z"/><path d="M8 9.5h8M8 12.5h5"/>',
  gift: '<path d="M4 11h16v9H4zM3 7.5h18V11H3zM12 7.5V20"/><path d="M12 7.5C9 7.5 7.5 6.3 7.5 4.9S9.7 3 10.6 4.3C11.3 5.3 12 7.5 12 7.5s.7-2.2 1.4-3.2c.9-1.3 3.1-.8 3.1.6S15 7.5 12 7.5z"/>',
  send: '<path d="M21 3 3 10.5l7 2.8L21 3Zm0 0-6.5 18-4.5-7.7"/>',
  cup: '<path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8.5 20h7M10 17h4"/>',
  up: '<path d="M12 21V4M7.5 8.5 12 4l4.5 4.5"/>',
};
const li = (n, s = 18) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${LI[n] || HAND}</svg>`;
const LESSONS = [['mail', 'Deliverability', 'Reach the inbox.'], ['chat', 'Messaging', 'Write high converting copy.'], ['gift', 'Offer', 'Build an irresistible offer.']];
const START = { customers: 1, yes: 3, buy: 5 }; let M = { ...START };
function math() {
  M = { ...START };
  const rate = (id, v, label, text) => `<div class="sn-mr">${li('up', 17)}<input class="input" id="${id}" inputmode="decimal" autocomplete="off" maxlength="6" value="${v}" aria-label="${label}"><span>${text}</span></div>`;
  dialog('The math', `<div class="card-h"><h2>The math</h2><div class="sn-mt"><button class="linkbtn" data-sn="mreset" id="sn-mreset" hidden>Reset</button><button class="btn ghost sm" data-act="close" aria-label="Close">${A.ic('x')}</button></div></div>
    <div class="sn-mf"><div class="sn-mb c"><button data-sn="mless" aria-label="One customer less">&minus;</button>${li('cup', 20)}<b class="num" id="sn-mc"></b><span id="sn-mcl"></span><button data-sn="mmore" aria-label="One customer more">+</button></div>
      ${rate('sn-buy', M.buy, 'How many of 100 interested people buy', 'of 100 buy')}
      <div class="sn-mb i">${li('hand', 20)}<b class="num" id="sn-mi"></b><span>interested people</span></div>
      ${rate('sn-yes', M.yes, 'How many of 1,000 forms get a yes', 'of 1,000 say yes')}
      <div class="sn-mb f">${li('send', 20)}<b class="num" id="sn-mn"></b><span>forms to send</span></div></div>
    <div class="sn-ml"><h3>What raises the rates</h3><div>${LESSONS.map(([i, t, d]) => `<section><i>${li(i, 22)}</i><h4>${t}</h4><p>${d}</p></section>`).join('')}</div></div>`, 'sn-mm', true);
  mathDraw();
}
function mathDraw() {
  const f = formula(M); if (!$('#sn-mc')) return;
  $('#sn-mc').textContent = A.fmt(M.customers); $('#sn-mcl').textContent = M.customers === 1 ? 'customer' : 'customers';
  $('#sn-mi').textContent = A.fmt(f.people); $('#sn-mn').textContent = A.fmt(f.forms);
  $('#sn-mreset').hidden = Object.keys(START).every(k => M[k] === START[k]);
}
function mathType(el) {
  const k = el.id === 'sn-yes' ? 'yes' : 'buy', v = parseFloat(el.value.replace(',', '.')), ok = v >= 0.01 && v <= (k === 'yes' ? 1000 : 100);
  el.classList.toggle('bad', !ok && el.value !== ''); if (ok) { M[k] = v; mathDraw(); }
}

export function installSprint(ctx) {
  A = ctx; load();
  document.addEventListener('click', e => {
    const b = e.target.closest?.('[data-sn]'); if (!b) return;
    const k = b.dataset.sn;
    if (k === 'hand' || k === 'customer') ask(k);
    else if (k === 'plan') plan(false); else if (k === 'next') plan(true);
    else if (k === 'week') week(+b.dataset.i, b.dataset.id);
    else if (k === 'plansave') planSave();
    else if (k === 'weeksave') weekSave({}, 'Week saved'); else if (k === 'weekclose') weekSave({ closed: 1 }, 'Week closed'); else if (k === 'reopen') weekSave({ closed: 0 }, 'Week reopened');
    else if (k === 'history') history(); else if (k === 'math') math();
    else if (k === 'mless' || k === 'mmore') { M.customers = Math.min(999, Math.max(1, M.customers + (k === 'mmore' ? 1 : -1))); mathDraw(); }
    else if (k === 'mreset') { M = { ...START }; for (const i of ['yes', 'buy']) { const el = $('#sn-' + i); el.value = M[i]; el.classList.remove('bad'); } mathDraw(); $('.sn-mb.c button:last-child').focus(); }
    else if (k === 'undo') { change(d => removeEntry(d, W.id, b.dataset.e)); const w = sprintView(S.doc.sprints.find(s => s.id === W.id), today()).weeks[W.i]; $('#sn-fig').outerHTML = figures(w); $('#sn-logw').innerHTML = entries(w).replace('<details', '<details open'); }
  });
  document.addEventListener('input', e => { if (e.target.id === 'sn-word') typed(e.target); else if (e.target.id === 'sn-yes' || e.target.id === 'sn-buy') mathType(e.target); else if (e.target.id === 'sn-weeks' || e.target.id === 'sn-first') { if (num('#' + e.target.id)) goals(); } });
  document.addEventListener('keydown', e => { if (e.key !== 'Enter') return; if (e.target.id === 'sn-amt' || e.target.id === 'sn-count') { e.preventDefault(); $('#sn-word').focus(); } });
  window.addEventListener('online', () => push());
  window.addEventListener('storage', e => { if (e.key === KEY && e.newValue) { load(); draw(); } });
}
