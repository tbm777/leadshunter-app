// Send pacing: how many forms a campaign may start right now.
// Pure functions (no database), so a whole day can be simulated in tests.

// Measured on real runs: a runner starts in about 12 s and fills about 15 forms a minute (8 at a time).
export const PER_RUNNER = 100;  // forms per GitHub runner: about 7 minutes of work
export const MAX_RUNNERS = 12;  // runners sending at once across all campaigns (GitHub allows 20; searches need some)
export const MIN_BATCH = 5;     // "Spread" pace only: wait to gather at least this many, so a small limit doesn't start a runner every 10 minutes
export const TOOL_CAP = 2000;   // default forms per day across the whole tool

/** Forms a day a sender profile sends unless you change it. */
export const PROFILE_LIMIT = 40;
/** A sender profile's daily limit: the number set on it, or the default. */
export const profileCap = max => (+max > 0 ? Math.floor(+max) : PROFILE_LIMIT);
/** A campaign's daily limit: the number you set, or automatically the total of its profiles' limits. */
export const campaignCap = (dailyLimit, profileMaxes) => (+dailyLimit > 0 ? Math.floor(+dailyLimit) : profileMaxes.reduce((n, m) => n + profileCap(m), 0) || PROFILE_LIMIT);

/** Split a number of forms into runner-sized parts that run at the same time: 250 → [100, 100, 50]. */
export function runnerSplit(n, free = MAX_RUNNERS) {
  const parts = [];
  for (let left = Math.max(0, Math.floor(n)); left > 0 && parts.length < free; left -= PER_RUNNER) parts.push(Math.min(PER_RUNNER, left));
  return parts;
}

/* ------------------------------------------------------------------ "Fast" pace
 * A steady speed you set (forms a minute), one form after another at uneven gaps, in short runs that follow each other.
 * Every sender profile waits about PROFILE_GAP minutes between its own forms, so few profiles means a lower speed. */
export const SPEED = 5;           // forms a minute, unless the campaign has its own number
export const SPEED_MAX = 20;
export const PROFILE_GAP = 5;     // minutes between two forms of the same profile
const ROBOT_SPEED = 10;           // forms a minute one runner keeps up with easily (it manages about 15)
export const speedOf = v => (+v > 0 ? Math.max(1, Math.min(SPEED_MAX, Math.round(+v))) : SPEED);
/** The speed a campaign really gets with this many profiles that can still send today. */
export const realSpeed = (perMinute, profiles) => Math.min(speedOf(perMinute), Math.max(1, profiles) / PROFILE_GAP);
/**
 * Plan a fast run: { parts: forms per runner, gapMs: time between two starts on one runner, perProfile: forms each
 * profile may send in it }. once: a "Send now", which has no next run to follow it, so it may last up to 4 hours.
 */
export function planFast({ left, perMinute, profiles, once = false, free = MAX_RUNNERS }) {
  const speed = realSpeed(perMinute, profiles), robots = Math.ceil(speed / ROBOT_SPEED), size = once ? 250 : PER_RUNNER;
  let n = Math.min(Math.max(0, Math.floor(left || 0)), Math.max(1, Math.floor(speed * (once ? 240 : 60))), once ? Infinity : size * robots);
  const k = Math.min(Math.max(1, free), Math.max(Math.ceil(n / size), Math.min(robots, Math.ceil(n / 20))));
  n = Math.min(n, k * size);
  const parts = n ? Array.from({ length: k }, (_, i) => Math.floor(n / k) + (i < n % k ? 1 : 0)) : [];
  return { n, parts, gapMs: Math.round(k / speed * 60e3), perProfile: Math.max(1, Math.ceil(n / speed / PROFILE_GAP)) };
}

/* ------------------------------------------------------------------ "Spread" pace
 * The day's forms go out in small runs at irregular times, not on a fixed clock and never in one burst:
 *  - a run every 20 to 60 minutes (picked at random each time), each run's forms spread over the minutes until the next;
 *  - each run sends its share of what is left today, weighted toward business hours in the leads' own time zone
 *    (busiest 9 to 11 AM and 1 to 4 PM, lighter at lunch and in the evening);
 *  - "what is left today" is worked out fresh before every run from the leads that are ready and every daily limit, so
 *    adding leads, a pause, a late start or a new limit only changes the next runs: there is no catch-up burst;
 *  - the last run of the day is sized so everything planned for today finishes before the window closes.
 * Pure functions (no database, the random source passed in), so whole days are simulated in tests. */
export const GAP_MIN = 20;      // minutes between runs, at least
export const GAP_MAX = 60;      // and at most (longer only when there is too little to send for a batch of 3)
export const BATCH_MIN = 3;     // forms in a run, at least (unless fewer are left today)
export const BATCH_MAX = 15;    // and at most, while the day's forms still fit in the window (more runs come first)
export const LAST_MINUTES = 3;  // no run starts in the window's last 3 minutes
export const LEASE_MS = 5 * 60e3;   // how long a tick holds a campaign's slot while it starts a run (the lock)

// How busy each local hour is (relative): starts of the ranges, in the leads' local time.
const BUSY = [[0, 0.3], [7, 0.5], [8, 0.8], [9, 1.5], [11, 1.1], [12, 0.6], [13, 1.4], [16, 1.0], [17, 0.7], [19, 0.45], [22, 0.3]];
/** Relative traffic for a local hour of the day (h with a fraction). */
export function hourWeight(h) {
  h = ((h % 24) + 24) % 24;
  let w = BUSY[0][1];
  for (const [from, v] of BUSY) if (h >= from) w = v;
  return w;
}
/** Traffic between two Pacific times (hours), for leads whose clock is off hours ahead of Pacific. */
export function weightBetween(a, b, off = 0) {
  if (!(b > a)) return 0;
  let s = 0;
  for (let x = a; x < b; x += 1 / 60) s += hourWeight(x + off) * Math.min(1 / 60, b - x);
  return s;
}
/**
 * Plan the next run of a "spread" campaign. left: forms that may still go out today (ready leads and every limit);
 * nowH and endH: Pacific hours (with a fraction); off: hours the leads' clock is ahead of Pacific.
 * want: forms to try today so that left of them go out, as some fail (left when every waiting lead is tried anyway).
 * Returns { n: forms to send now, gapMin: minutes until the next run, spreadMin: minutes to spread this run's forms over }.
 */
export function planRun({ left, want = left, nowH, endH, off = 0, rand = Math.random }) {
  const minsLeft = (endH - nowH) * 60;
  left = Math.max(0, Math.floor(left || 0));
  if (!left || minsLeft < LAST_MINUTES) return { n: 0, gapMin: 0, spreadMin: 0 };
  const total = weightBetween(nowH, endH, off);
  const share = g => weightBetween(nowH, Math.min(endH, nowH + g / 60), off) / total;
  let gap = GAP_MIN + rand() * (GAP_MAX - GAP_MIN);
  // A big day: shorter gaps first, so runs stay small.
  while (gap > GAP_MIN && want * share(gap) > BATCH_MAX) gap = Math.max(GAP_MIN, gap - 5);
  // A small day: longer gaps, so a run still has a few forms (10 leads a day go out as a few small runs, not 10 runs of 1).
  while (want * share(gap) < BATCH_MIN && minsLeft - gap >= GAP_MIN) gap += 10;
  let n;
  if (minsLeft - gap < GAP_MIN) {   // no room for another run after this one: everything left for today goes now
    n = left; gap = minsLeft;
  } else {
    n = Math.round(want * share(gap) * (0.75 + rand() * 0.5));   // uneven sizes
    n = Math.max(Math.min(BATCH_MIN, left), Math.min(n, left));
  }
  // Spread this run's forms over most of the gap, ending at least 2 minutes before the window closes (an hour at most).
  const spreadMin = Math.max(1, Math.min(gap * 0.85, minsLeft - 2, 60));
  return { n, gapMin: gap, spreadMin };
}

// US states (codes and names) and Canadian provinces: hours ahead of Pacific time.
const TZ = {};
const zone = (off, list) => list.split(',').forEach(x => { TZ[x.trim().toLowerCase()] = off; });
zone(0, 'CA,California,WA,Washington,OR,Oregon,NV,Nevada,BC,British Columbia');
zone(1, 'AZ,Arizona,CO,Colorado,UT,Utah,NM,New Mexico,ID,Idaho,MT,Montana,WY,Wyoming,AB,Alberta');
zone(2, 'TX,Texas,IL,Illinois,MN,Minnesota,WI,Wisconsin,IA,Iowa,MO,Missouri,AR,Arkansas,LA,Louisiana,MS,Mississippi,AL,Alabama,OK,Oklahoma,KS,Kansas,NE,Nebraska,SD,South Dakota,ND,North Dakota,TN,Tennessee,MB,Manitoba,SK,Saskatchewan');
zone(3, 'NY,New York,NJ,New Jersey,PA,Pennsylvania,MA,Massachusetts,CT,Connecticut,RI,Rhode Island,VT,Vermont,NH,New Hampshire,ME,Maine,DE,Delaware,MD,Maryland,DC,District of Columbia,VA,Virginia,WV,West Virginia,NC,North Carolina,SC,South Carolina,GA,Georgia,FL,Florida,OH,Ohio,MI,Michigan,IN,Indiana,KY,Kentucky,ON,Ontario,QC,Quebec');
zone(4, 'NS,Nova Scotia,NB,New Brunswick,PE,Prince Edward Island');
zone(-1, 'AK,Alaska');
zone(-2, 'HI,Hawaii');
/** Hours a lead's clock is ahead of Pacific: from its state, else from its longitude, else null. */
export function leadOffset(region, lon) {
  const k = String(region || '').trim().toLowerCase();
  if (k in TZ) return TZ[k];
  if (Number.isFinite(+lon) && lon !== null && lon !== '' && +lon > -170 && +lon < -50) {
    const x = +lon;
    return x > -87.5 ? 3 : x > -101 ? 2 : x > -114.5 ? 1 : x > -140 ? 0 : -1;
  }
  return null;
}
/** The time zone most of a campaign's waiting leads are in (hours ahead of Pacific); Pacific when unknown. */
export function commonOffset(rows) {
  const n = {};
  for (const r of rows) { const o = leadOffset(r.region, r.lon); if (o != null) n[o] = (n[o] || 0) + 1; }
  const best = Object.entries(n).sort((a, z) => z[1] - a[1])[0];
  return best ? +best[0] : 0;
}
export const DAY_START = 8, DAY_END = 18;   // a business's own working day, local time
/** Which waiting leads go first at Pacific hour nowH: those in their own working day, the ones whose day ends soonest first
 *  (East before West), then the rest, busiest local hour first. off: used when a lead's place is unknown. Order is kept on ties. */
export function byLocalTime(rows, nowH, off = 0) {
  const rank = r => {
    const o = leadOffset(r.region, r.lon) ?? off, h = (((nowH + o) % 24) + 24) % 24;
    return h >= DAY_START && h < DAY_END ? 100 + o : hourWeight(h);
  };
  return rows.map(r => [rank(r), r]).sort((a, z) => z[0] - a[0]).map(x => x[1]);
}
/** Order a run's forms so the same sender profile is never used twice in a row when another one is waiting. */
export function interleave(items, key) {
  const groups = new Map();
  for (const x of items) { const k = key(x); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x); }
  const out = []; let prev;
  while (out.length < items.length) {
    // The profile with the most forms left goes next (not the one just used), so none of them bunch up at the end.
    let best = null, most = 0;
    for (const [k, list] of groups) if (k !== prev && list.length > most) { best = k; most = list.length; }
    if (best === null) best = prev;   // only the profile just used has forms left
    out.push(groups.get(best).shift()); prev = best;
  }
  return out;
}

/** The most a campaign may send now, given every limit that applies. */
export function allowedNow({ pace, campaignLeft, senderLeft, toolLeft }) {
  return Math.max(0, Math.min(pace, campaignLeft, senderLeft, toolLeft));
}
