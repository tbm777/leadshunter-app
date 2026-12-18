// Sent marks that LeadsHunter couldn't take right away (its daily Cloudflare allowance was used up, or the connection
// dropped) wait here, in this browser, and go out when it answers again. LeadsHunter ignores a mark for a form that's
// already marked sent, so sending one twice does no harm. Pure functions: the background passes in fetch and the list.
export const KEY = 'lhOutbox';
export const MAX = 2000;
export const RETRY_MINUTES = 15;
const same = (a, b) => a.api === b.api && a.oid === b.oid;

/** Send one mark. keep: LeadsHunter couldn't take it now (no answer, over its limit, a server error), so keep it for later.
 *  A refused mark (code expired, form no longer there) is not kept: trying again would never work. */
export async function post(fetchFn, m) {
  try {
    const res = await fetchFn(`${m.api}/api/ext/sent`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ oid: m.oid, token: m.token, evidence: m.evidence || '', at: m.at }) });
    const j = await res.json().catch(() => ({}));
    if (res.ok) return { ok: true };
    return { ok: false, keep: res.status >= 500 || res.status === 429, error: j.error };
  } catch { return { ok: false, keep: true, error: 'LeadsHunter could not be reached.' }; }
}
/** The list with this mark added (one per form). */
export function add(box, m) { return [...box.filter(x => !same(x, m)), m].slice(-MAX); }
/** A mark's code has run out: LeadsHunter would refuse it. */
const expired = (m, t) => +String(m.token || '').split('.')[0] <= t;
/**
 * Send what's waiting, oldest first. Stops at the first mark LeadsHunter can't take yet (it's most likely still over its
 * limit) and moves that one to the end, so one that keeps failing never holds up the rest.
 * Returns { done: marks that went out or were refused, stuck: the mark it stopped at }.
 */
export async function flush(fetchFn, box, t = Date.now()) {
  const done = [];
  for (const m of box) {
    if (expired(m, t)) { done.push(m); continue; }
    const r = await post(fetchFn, m);
    if (r.keep) return { done, stuck: m };
    done.push(m);
  }
  return { done, stuck: null };
}
/** The list after a flush, keeping marks added while it ran. */
export function after(box, { done, stuck }) {
  const left = box.filter(x => !done.some(d => same(d, x)));
  const i = stuck ? left.findIndex(x => same(x, stuck)) : -1;
  return i < 0 ? left : [...left.slice(0, i), ...left.slice(i + 1), left[i]];
}
