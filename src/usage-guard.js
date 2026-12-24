// Stops campaigns from starting new sending runs once today's Cloudflare database allowance is nearly used up.
// Cloudflare's own numbers are asked for (no database rows), only when a run is about to start. Once the limit is reached,
// one small row remembers it for the rest of Cloudflare's day, so nothing is asked again until midnight UTC.
import { d1Today } from './worker.js';

export const D1_LIMITS = { read: 5000000, written: 100000 };   // free plan, a day
export const USAGE_STOP = 90;                                  // percent, unless changed on the Usage page
const DAY = 864e5, FRESH = 60e3;
export const stopPct = v => (Number.isFinite(+v) && +v > 0 ? Math.max(10, Math.min(100, Math.round(+v))) : USAGE_STOP);
const utcDay = t => new Date(t).toISOString().slice(0, 10);
const parse = v => { try { return JSON.parse(v) || {}; } catch { return {}; } };

/** What the database remembers: the percent to stop at, today's stop (or null), and when the last stop ended. */
async function remembered(env, at) {
  const by = Object.fromEntries((await env.DB.prepare("SELECT k, v FROM meta WHERE k IN ('outreach_settings', 'usage_hold')").all()).results.map(r => [r.k, parse(r.v)]));
  const stop = stopPct(by.outreach_settings?.usage_stop), h = by.usage_hold, end = h?.day ? Date.parse(h.day) + DAY : 0;
  // Raising the limit above what was used lets campaigns go again; the next check asks Cloudflare for the newest numbers.
  return { stop, hold: h && h.day === utcDay(at) && h.pct >= stop ? { pct: h.pct, until: end } : null, ended: end && end <= at ? end : 0 };
}
export const usageHold = (env, at = Date.now()) => remembered(env, at);

const last = new WeakMap();   // one reading serves every campaign checked within a minute
async function reading(env, at) {
  const day = utcDay(at), c = last.get(env.DB);
  if (c && c.day === day && Math.abs(at - c.at) < FRESH) return c.v;
  // No numbers (not connected, or Cloudflare didn't answer): sending goes on as usual.
  const v = await d1Today(env, day).catch(e => { console.error('usage check', e.message); return null; });
  last.set(env.DB, { day, at, v });
  return v;
}
/** Called right before a run starts: { pct, until } when today's rows read or written reached the limit, otherwise null. */
export async function usageGuard(env, at = Date.now()) {
  const m = await remembered(env, at); if (m.hold) return m.hold;
  const u = await reading(env, at); if (!u) return null;
  const pct = Math.floor(Math.max(u.read / D1_LIMITS.read, u.written / D1_LIMITS.written) * 100);
  if (pct < m.stop) return null;
  await env.DB.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('usage_hold', ?)").bind(JSON.stringify({ day: utcDay(at), pct })).run();
  return { pct, until: Date.parse(utcDay(at)) + DAY };
}
/** Midnight UTC on a Los Angeles clock: "4 PM PT" (5 PM in summer). */
export const resetLabel = until => `${new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric' }).format(new Date(until))} PT`;
