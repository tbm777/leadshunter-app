// Read-only: counts for today's searches (no names, URLs or contact details: logs are public).
const TOKEN = process.env.CLOUDFLARE_API_TOKEN, ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;
const cf = async (method, path, body) => { const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const j = await r.json(); if (!j.success) throw new Error(JSON.stringify(j.errors)); return j.result; };
const db = (await cf('GET', '/d1/database?name=leadshunter')).find(d => d.name === 'leadshunter');
const q = async (sql) => (await cf('POST', `/d1/database/${db.uuid}/query`, { sql }))[0].results;
const show = (t, rows) => { console.log(`\n== ${t}`); for (const r of rows) console.log('  ' + JSON.stringify(r)); };
const since = Date.UTC(2026, 11, 15);
const ss = await q(`SELECT id, kind, status, limit_n, total_tasks, done_tasks, found, new_count, dup, excluded, filtered, qualified, to_check, checked, limit_reached, json_extract(params,'$.form') form, json_extract(params,'$.depth') depth, json_extract(params,'$.emails') emails, created_at, finished_at FROM searches WHERE created_at >= ${since} ORDER BY id`);
show('Searches since Dec 15 UTC', ss);
for (const s of ss.filter(x => x.kind === 'search')) show(`Leads tagged with search ${s.id} (deleted | count)`, await q(`SELECT deleted, COUNT(*) n FROM leads WHERE search_id = ${s.id} GROUP BY 1`));
show('All leads (deleted | count)', await q('SELECT deleted, COUNT(*) n FROM leads GROUP BY 1'));
show('Live leads sharing a place id / domain / phone with another live lead', [{
  place: (await q('SELECT COUNT(*) n FROM (SELECT place_id FROM leads GROUP BY place_id HAVING COUNT(*) > 1)'))[0].n,
  domain: (await q('SELECT COUNT(*) n, COALESCE(SUM(c),0) rows FROM (SELECT COUNT(*) c FROM leads WHERE domain IS NOT NULL AND deleted = 0 GROUP BY domain HAVING COUNT(*) > 1)'))[0],
  phone: (await q('SELECT COUNT(*) n, COALESCE(SUM(c),0) rows FROM (SELECT COUNT(*) c FROM leads WHERE phone_e164 IS NOT NULL AND deleted = 0 GROUP BY phone_e164 HAVING COUNT(*) > 1)'))[0],
}]);
show('Live leads with same name and city as another live lead (groups | rows)', await q('SELECT COUNT(*) n, COALESCE(SUM(c),0) rows FROM (SELECT COUNT(*) c FROM leads WHERE deleted = 0 GROUP BY lower(name), lower(city) HAVING COUNT(*) > 1)'));
