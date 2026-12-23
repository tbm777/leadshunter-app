// The sprint on the Overview page: one document in one database row. The browser sends its copy, the server merges it into
// the saved one and answers with the result (see public/shared/sprint.js). One row read, one row written per change.
import { merge } from '../public/shared/sprint.js';

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
export const SPRINT_SQL = "SELECT v FROM meta WHERE k = 'sprint'";
export const readSprint = row => { try { return row ? JSON.parse(row.v) : null; } catch { return null; } };

export async function syncSprint(env, doc) {
  if (JSON.stringify(doc ?? null).length > 1e6) return json({ error: 'The sprint is too large to save.' }, 413);
  for (let i = 0; i < 6; i++) {
    const row = await env.DB.prepare(SPRINT_SQL).first(), out = merge(readSprint(row), doc), v = JSON.stringify(out);
    if (row?.v === v) return json({ sprint: out });
    // Only if nobody saved in between; otherwise merge again with what they saved.
    const r = await env.DB.prepare("INSERT INTO meta (k, v) VALUES ('sprint', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE meta.v = ?").bind(v, row?.v ?? '').run();
    if (r.meta.changes) return json({ sprint: out });
  }
  return json({ error: 'Someone else is saving the sprint. It will be tried again.' }, 409);
}
