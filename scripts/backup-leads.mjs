// Backs up every lead (live and hidden) to a gzipped CSV in the app's KV storage, apart from the database: the app never
// reads it back into Leads. Download it in the app at /api/backups/<name>. Also prints the database's Cloudflare restore
// point (Time Travel bookmark). Prints counts only, never lead data (GitHub logs on a public repo are public).
import { gzipSync, gunzipSync } from 'node:zlib';
const TOKEN = process.env.CLOUDFLARE_API_TOKEN, ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;
const NAME = `leads-backup-${process.env.BACKUP_DATE || new Date().toISOString().slice(0, 10)}.csv`;
const api = (path, init = {}) => fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${path}`, { ...init, headers: { authorization: `Bearer ${TOKEN}`, ...(init.headers || {}) } });
const cf = async (method, path, body) => { const j = await (await api(path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json(); if (!j.success) throw new Error(JSON.stringify(j.errors)); return j.result; };
const db = (await cf('GET', '/d1/database?name=leadshunter')).find(d => d.name === 'leadshunter');
const kv = (await cf('GET', '/storage/kv/namespaces?per_page=100')).find(k => k.title === 'leadshunter');
const q = async (sql, params) => (await cf('POST', `/d1/database/${db.uuid}/query`, { sql, params }))[0].results;
let bookmark = null;
try { bookmark = (await cf('GET', `/d1/database/${db.uuid}/time_travel/bookmark`))?.bookmark; } catch (e) { console.log('Time Travel bookmark unavailable'); }
const rows = []; let after = -1;
for (;;) { const r = await q('SELECT * FROM leads WHERE id > ? ORDER BY id LIMIT 2000', [after]); rows.push(...r); if (r.length < 2000) break; after = r[r.length - 1].id; }
const total = (await q('SELECT COUNT(*) n, SUM(deleted = 1) hidden FROM leads'))[0];
const cols = rows.length ? Object.keys(rows[0]) : [];
const cell = v => v === null || v === undefined ? '' : /[",\n\r]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
const csv = [cols.join(','), ...rows.map(r => cols.map(c => cell(r[c])).join(','))].join('\n') + '\n';
const gz = gzipSync(Buffer.from(csv));
const key = encodeURIComponent('backup:' + NAME);
const put = await (await api(`/storage/kv/namespaces/${kv.id}/values/${key}`, { method: 'PUT', body: gz })).json();
if (!put.success) throw new Error(JSON.stringify(put.errors));
// Read it back and count the rows (header and empty lines aside; no field holds a line break in practice), so the copy is known to be whole.
const back = gunzipSync(Buffer.from(await (await api(`/storage/kv/namespaces/${kv.id}/values/${key}`)).arrayBuffer())).toString();
const backRows = back === csv ? rows.length : -1;
console.log(JSON.stringify({ backup: NAME, database_leads: total.n, database_hidden: total.hidden, rows_saved: rows.length, read_back_matches: back === csv, kb: Math.round(gz.length / 1024), time_travel_bookmark: bookmark }));
if (backRows !== total.n || rows.length !== total.n) { console.error('Backup does not match the database.'); process.exit(1); }
