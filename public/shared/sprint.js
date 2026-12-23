// The sprint: a main target ($) over a few weeks, a goal for each week, and what came in. Pure, used by the browser and by
// the server. Everything is one small document (one database row), and two copies of it can always be merged: each part
// keeps its newest version and every "interested" or "customer" is its own entry. So a change made in a browser while
// LeadsHunter can't save (over its daily Cloudflare allowance, or offline) is simply sent later and nothing is counted twice.

const DAY = 86400e3, MAX_WEEKS = 12, MAX_LOG = 5000;
const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
const int = (v, lo, hi, d) => { const n = Math.round(+v); return v !== '' && v !== null && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const okId = v => typeof v === 'string' && /^[a-z0-9]{4,24}$/.test(v);
const okDay = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + 'T12:00:00Z')) && new Date(v + 'T12:00:00Z').toISOString().slice(0, 10) === v;

export const DEFAULT_HANDS = 20;
export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(10)), b => (b % 36).toString(36)).join('');
export const addDays = (day, n) => new Date(Date.parse(day + 'T12:00:00Z') + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / DAY);
/** The Monday of the week `day` is in. */
export const mondayOf = day => addDays(day, -((new Date(day + 'T12:00:00Z').getUTCDay() + 6) % 7));

const cleanWeek = w => ({ goal: str(w.goal, 160), hands: int(w.hands, 0, 9999, DEFAULT_HANDS), hit: w.hit ? 1 : 0, won: str(w.won, 3000), notes: str(w.notes, 3000), need: str(w.need, 3000), closed: w.closed ? 1 : 0, at: int(w.at, 0, 9e15, 0) });
const cleanEntry = e => ({ id: e.id, w: int(e.w, 0, MAX_WEEKS - 1, 0), k: e.k === 'customer' ? 'customer' : 'hand', n: e.k === 'customer' ? 1 : int(e.n, 1, 999, 1), amt: e.k === 'customer' ? int(e.amt, 0, 1e9, 0) : 0, t: int(e.t, 0, 9e15, 0), off: e.off ? 1 : 0, at: int(e.at, 0, 9e15, 0) });
/** Only what the app knows, within sane sizes. */
export function clean(doc) {
  const out = [];
  for (const s of Array.isArray(doc?.sprints) ? doc.sprints.slice(0, 200) : []) {
    if (!isObj(s) || !okId(s.id) || !okDay(s.start)) continue;
    const wk = {};
    for (let i = 0; i < MAX_WEEKS; i++) if (isObj(s.wk?.[i])) wk[i] = cleanWeek(s.wk[i]);
    out.push({ id: s.id, start: s.start, weeks: int(s.weeks, 1, MAX_WEEKS, 3), first: int(s.first, 1, 999, 1), target: int(s.target, 0, 1e9, 0), details: str(s.details, 1000), at: int(s.at, 0, 9e15, 0),
      wk, log: (Array.isArray(s.log) ? s.log : []).filter(e => isObj(e) && okId(e.id)).slice(-MAX_LOG).map(cleanEntry) });
  }
  return { sprints: out };
}

// Same time stamp on both sides: the same one wins whichever way they are merged.
const newer = (a, b) => (!a ? b : !b ? a : a.at !== b.at ? (a.at > b.at ? a : b) : JSON.stringify(a) >= JSON.stringify(b) ? a : b);
const head = ({ wk, log, ...h }) => h;
/** Merge two copies. The order doesn't matter, and merging the same thing again changes nothing. */
export function merge(a, b) {
  a = clean(a); b = clean(b);
  const by = new Map();
  for (const s of [...a.sprints, ...b.sprints]) {
    const o = by.get(s.id); if (!o) { by.set(s.id, s); continue; }
    const wk = {}; for (let i = 0; i < MAX_WEEKS; i++) { const w = newer(o.wk[i], s.wk[i]); if (w) wk[i] = w; }
    const log = new Map(); for (const e of [...o.log, ...s.log]) log.set(e.id, newer(log.get(e.id), e));
    by.set(s.id, { ...newer(head(o), head(s)), wk, log: [...log.values()] });
  }
  const out = [...by.values()].sort((x, y) => (x.start < y.start ? -1 : x.start > y.start ? 1 : x.id < y.id ? -1 : 1));
  for (const s of out) s.log = s.log.sort((x, y) => x.t - y.t || (x.id < y.id ? -1 : 1));
  return { sprints: out };
}
export const same = (a, b) => JSON.stringify(merge(a, a)) === JSON.stringify(merge(b, b));

/* ---- changes: each returns a new document. A change always counts as newer than what it replaces, even if another
   computer's clock runs ahead. */
const stamp = (was, now) => Math.max(now, (was?.at || 0) + 1);
const edit = (doc, id, f) => ({ sprints: doc.sprints.map(s => (s.id === id ? f(s) : s)) });
export function saveSprint(doc, { id, start, weeks, first, target, details, goals = [] }, now = Date.now()) {
  const was = doc.sprints.find(s => s.id === id) || { id: id || newId(), wk: {}, log: [], at: 0 };
  const s = { ...was, start, weeks, first, target, details, at: stamp(was, now), wk: { ...was.wk } };
  goals.forEach((g, i) => { const w = was.wk[i]; if (!w || w.goal !== g.goal || w.hands !== g.hands) s.wk[i] = { ...w, ...g, at: stamp(w, now) }; });
  return merge({ sprints: [...doc.sprints.filter(x => x.id !== s.id), s] }, null);
}
export const saveWeek = (doc, id, i, patch, now = Date.now()) => merge(edit(doc, id, s => ({ ...s, wk: { ...s.wk, [i]: { ...s.wk[i], ...patch, at: stamp(s.wk[i], now) } } })), null);
export const addEntry = (doc, id, i, k, amt = 0, now = Date.now(), n = 1) => merge(edit(doc, id, s => ({ ...s, log: [...s.log, { id: newId(), w: i, k, n, amt, t: now, at: now }] })), null);
export const removeEntry = (doc, id, eid, now = Date.now()) => merge(edit(doc, id, s => ({ ...s, log: s.log.map(e => (e.id === eid ? { ...e, off: 1, at: stamp(e, now) } : e)) })), null);

/** The days still to come between two days that the daily number counts on: not Friday or Saturday, and not today once
 *  sending is over at 7 PM. */
const OFF = [5, 6], DAY_ENDS = 19;
export function countDays(from, to, today, hour = 0) {
  const out = [];
  for (let d = from > today ? from : today; d <= to; d = addDays(d, 1)) if (!OFF.includes(new Date(d + 'T12:00:00Z').getUTCDay()) && !(d === today && hour >= DAY_ENDS)) out.push(d);
  return out;
}
/** What it takes: customers, out of the interested people, out of the forms sent. */
export function formula({ customers = 1, yes = 3, buy = 5 } = {}) {
  const people = customers / (buy / 100), up = n => Math.ceil(n - 1e-9);
  return { people: up(people), forms: up(people / (yes / 1000)) };
}

/** Everything the page shows about one sprint, on Pacific day `today` (YYYY-MM-DD) at `hour`. */
export function sprintView(s, today, hour = 0) {
  if (!s) return null;
  const idx = Math.floor(daysBetween(s.start, today) / 7), end = addDays(s.start, s.weeks * 7 - 1);
  const weeks = Array.from({ length: s.weeks }, (_, i) => ({ goal: '', hands: DEFAULT_HANDS, hit: 0, won: '', notes: '', need: '', closed: 0, ...s.wk[i],
    i, n: s.first + i, from: addDays(s.start, i * 7), to: addDays(s.start, i * 7 + 6), got: 0, customers: 0, money: 0, log: [] }));
  let money = 0;
  for (const e of s.log) {
    if (e.off) continue;
    const w = weeks[Math.min(e.w, s.weeks - 1)];   // a sprint made shorter keeps what came in
    w.log.push(e);
    if (e.k === 'customer') { w.customers++; w.money += e.amt; money += e.amt; } else w.got += e.n;
  }
  // This week: by the calendar, or the next one once a week was closed early.
  const lastClosed = weeks.reduce((n, w) => (w.closed ? w.i : n), -1);
  const cur = Math.min(s.weeks - 1, Math.max(0, idx, lastClosed + 1));
  const over = idx >= s.weeks, done = weeks.every(w => w.closed) || (over && weeks[s.weeks - 1].closed === 1);
  const w = weeks[cur], days = countDays(w.from, w.to, today, hour), toGo = Math.max(0, w.hands - w.got);
  // The review to ask for: the oldest week that ended without one, or this week from its fifth day on.
  const past = weeks.find(x => !x.closed && x.to < today);
  const due = done ? null : past || (!w.closed && today >= addDays(w.from, 4) ? w : null);
  return { id: s.id, start: s.start, first: s.first, target: s.target, details: s.details, weeks, cur, week: w, days, soon: idx < 0, end, over, done, due, late: !!past, money,
    toGo, perDay: days.length ? Math.ceil(toGo / days.length) : 0, reached: s.target > 0 && money >= s.target };
}
