// A local stand-in for Cloudflare D1 on Node's built-in SQLite, with every migration applied, so tests run the app's real
// SQL. Only what the app uses: prepare().bind().first() / .all() / .run(), and batch() (all statements in one transaction).
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const MIG = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'migrations');
const returnsRows = q => /^\s*(SELECT|WITH)\b/i.test(q) || /\bRETURNING\b/i.test(q);
const clean = a => a.map(v => (v === undefined ? null : typeof v === 'boolean' ? +v : v));

export function d1() {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(MIG).filter(f => f.endsWith('.sql')).sort()) db.exec(readFileSync(join(MIG, f), 'utf8'));
  const exec = (q, args) => {
    if (args.length > 100) throw new Error(`D1_ERROR: too many SQL variables (${args.length}): SQLITE_ERROR`);   // Cloudflare's own limit
    const st = db.prepare(q);
    if (returnsRows(q)) { const results = st.all(...clean(args)); return { results, meta: { changes: results.length } }; }
    const r = st.run(...clean(args)); return { results: [], meta: { changes: Number(r.changes) } };
  };
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a),
    first: async () => exec(q, args).results[0] ?? null,
    all: async () => exec(q, args),
    run: async () => exec(q, args),
    raw: async () => exec(q, args).results.map(r => Object.values(r)),
    _exec: () => exec(q, args),
  });
  const DB = {
    prepare: q => stmt(q),
    batch: async ss => { db.exec('BEGIN'); try { const out = ss.map(s => s._exec()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; } },
  };
  return { db, env: { DB, DEV_NO_DISPATCH: '1' } };
}
