// Read-only: counts for today's searches (no names, URLs or contact details: logs are public).
const TOKEN = process.env.CLOUDFLARE_API_TOKEN, ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;
const cf = async (method, path, body) => { const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const j = await r.json(); if (!j.success) throw new Error(JSON.stringify(j.errors)); return j.result; };
const db = (await cf('GET', '/d1/database?name=leadshunter')).find(d => d.name === 'leadshunter');
const q = async (sql) => (await cf('POST', `/d1/database/${db.uuid}/query`, { sql }))[0].results;
const show = (t, rows) => { console.log(`\n== ${t}`); for (const r of rows) console.log('  ' + JSON.stringify(r)); };
show('Erased leads (lead_purges): count, first, last', await q('SELECT COUNT(*) n, MIN(at) first, MAX(at) last FROM lead_purges'));
show('Search 81 rows by deleted, checked (deleted | checked | count)', await q('SELECT deleted, checked_at IS NOT NULL c, COUNT(*) n FROM leads WHERE search_id = 81 GROUP BY 1, 2'));
show('Lead id range for search 81 (min | max | count)', await q('SELECT MIN(id) a, MAX(id) b, COUNT(*) n FROM leads WHERE search_id = 81'));
show('sqlite_sequence for leads', await q("SELECT seq FROM sqlite_sequence WHERE name = 'leads'"));
