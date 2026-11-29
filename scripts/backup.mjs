// Compresses a database export and stores it in the app's KV storage as backup:<time>, then keeps the newest 14.
// Prints sizes and row counts only (never the data). Env: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID. Arg: the .sql file.
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
const TOKEN = process.env.CLOUDFLARE_API_TOKEN, ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID, KEEP = 14;
const api = (path, init = {}) => fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${path}`, { ...init, headers: { authorization: `Bearer ${TOKEN}`, ...(init.headers || {}) } });
const sql = readFileSync(process.argv[2]);
const rows = {}; for (const m of sql.toString('utf8').matchAll(/^INSERT INTO "?([\w]+)"?/gm)) rows[m[1]] = (rows[m[1]] || 0) + 1;
const gz = gzipSync(sql, { level: 9 });
if (gz.length > 24 * 1024 * 1024) throw new Error(`Backup is ${(gz.length / 1048576).toFixed(1)} MB compressed, over the 25 MB storage limit for one item.`);
const kv = (await (await api('/storage/kv/namespaces?per_page=100')).json()).result.find(k => k.title === 'leadshunter');
const at = new Date(), key = 'backup:' + at.toISOString().replace(/[:.]/g, '-');
const meta = { at: at.getTime(), bytes: sql.length, gz: gz.length, leads: rows.leads || 0, campaigns: rows.campaigns || 0, outreach: rows.outreach || 0 };
const form = new FormData();
form.append('value', new Blob([gz], { type: 'application/gzip' }));
form.append('metadata', JSON.stringify(meta));
const put = await api(`/storage/kv/namespaces/${kv.id}/values/${encodeURIComponent(key)}`, { method: 'PUT', body: form });
const pj = await put.json(); if (!pj.success) throw new Error('Could not store the backup: ' + JSON.stringify(pj.errors));
console.log(`Stored backup: ${(sql.length / 1048576).toFixed(2)} MB (${(gz.length / 1048576).toFixed(2)} MB compressed), ${meta.leads} leads, ${meta.campaigns} campaigns, ${meta.outreach} outreach rows.`);
const keys = (await (await api(`/storage/kv/namespaces/${kv.id}/keys?prefix=backup:&limit=1000`)).json()).result.map(k => k.name).sort();
const old = keys.slice(0, Math.max(0, keys.length - KEEP));
for (const k of old) await api(`/storage/kv/namespaces/${kv.id}/values/${encodeURIComponent(k)}`, { method: 'DELETE' });
console.log(`Keeping ${keys.length - old.length} backups${old.length ? `, removed ${old.length} older` : ''}.`);
