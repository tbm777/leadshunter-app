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

/**
 * "Spread" pace: forms a campaign may start now so that its daily limit is spread evenly across the sending window.
 * nowH, startH and endH are hours of the day in Pacific time (nowH with a fraction, e.g. 9.5 = 9:30).
 * The allowance includes the current 10-minute slot; it catches up after a pause but never bursts.
 */
export function paceAllowance({ limit, sent, startH, endH, nowH }) {
  if (!(endH > startH) || nowH < startH || nowH >= endH || sent >= limit) return 0;
  const span = endH - startH;
  const f = Math.min(1, (nowH - startH + 1 / 6) / span);
  const target = Math.min(limit, Math.ceil(limit * f));
  const due = target - sent;
  if (due <= 0) return 0;
  // Gather a worthwhile batch, unless the window is about to close or the day's limit is reached.
  const lastSlot = endH - nowH <= 1 / 6 + 1e-9;
  if (due < MIN_BATCH && target < limit && !lastSlot) return 0;
  return due;
}

/** The most a campaign may send now, given every limit that applies. */
export function allowedNow({ pace, campaignLeft, senderLeft, toolLeft }) {
  return Math.max(0, Math.min(pace, campaignLeft, senderLeft, toolLeft));
}
