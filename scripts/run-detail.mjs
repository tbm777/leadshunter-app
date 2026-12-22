// What the robot saw in today's larger runs, from the stats each run saved: totals only.
const TOKEN = process.env.CLOUDFLARE_API_TOKEN, ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;
const cf = async (method, path, body) => (await (await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json()).result;
const db = (await cf('GET', '/d1/database?name=leadshunter')).find(d => d.name === 'leadshunter');
for (const r of (await cf('POST', `/d1/database/${db.uuid}/query`, { sql: `SELECT job_id, data FROM job_metrics WHERE kind = 'outreach' AND started_at > ${Date.now() - 24 * 36e5} ORDER BY job_id` }))[0].results) {
  const d = JSON.parse(r.data), c = d.counts || {}, g = d.groups || {};
  const tools = Object.entries(g.tool_reason || {}).filter(([, v]) => v['no-form']).map(([k, v]) => `${k} ${v['no-form']}`).join(', ');
  console.log(`== ${r.job_id} | forms ${d.meta?.items ?? d.items ?? '-'} | no form, by form tool seen: ${tools || '-'} | pages opened: ${JSON.stringify(c.pages || {})} | retries ${JSON.stringify(c.retry || {})} -> ${JSON.stringify(c.retry_result || {})} | open/settle/find p50: ${['open', 'settle', 'find'].map(k => d.stages?.[k]?.p50).join('/')} | refused ${JSON.stringify(c.refused_by || {})}`);
  if (c.reason?.['no-form'] > 5) console.log('   keys', Object.keys(d).join(','), '| why no-form:', Object.entries(c.why || {}).filter(([k]) => k.startsWith('no-form')).map(([k, n]) => `${k} ×${n}`).join(' ; '), '| tools', JSON.stringify(g.tool || {}).slice(0, 900));
}
