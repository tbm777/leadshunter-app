// Notifications you cleared, kept in this browser only. Something that happened once stays cleared; a state that is still true
// (leads ready, nothing sending) comes back after a day.
const KEY = 'lh-cleared', DAY = 864e5;
const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
const once = k => /^(job|autopause|search)-/.test(k);
export function isCleared(k, now = Date.now()) { const t = read()[k]; return !!t && (once(k) || now - t < DAY); }
export function clearIt(k, now = Date.now()) {
  const l = Object.fromEntries(Object.entries(read()).filter(([, t]) => now - t < 30 * DAY)); l[k] = now;
  try { localStorage.setItem(KEY, JSON.stringify(l)); } catch { /* private window: it comes back */ }
}
