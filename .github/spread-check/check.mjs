// Read-only: how active campaigns are pacing tonight. Counts and times only (public log): no names, leads or contact details.
const TOKEN = process.env.CLOUDFLARE_API_TOKEN, ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;
const cf = async (method, path, body) => { const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const j = await r.json(); if (!j.success) throw new Error(JSON.stringify(j.errors)); return j.result; };
const db = (await cf('GET', '/d1/database?name=leadshunter')).find(d => d.name === 'leadshunter');
const q = async sql => (await cf('POST', `/d1/database/${db.uuid}/query`, { sql }))[0].results;
const pt = ms => (ms ? new Date(+ms).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '-');
const since = Date.now() - 8 * 36e5;
for (const c of await q("SELECT id, pace, mode, daily_limit, window_start, window_end, weekdays, start_at, next_send_at, sender_id FROM campaigns WHERE status = 'active'")) {
  console.log(`\n== campaign ${c.id}: pace ${c.pace}, mode ${c.mode}, limit ${c.daily_limit}, window ${c.window_start}-${c.window_end}, days ${c.weekdays}, next run ${pt(c.next_send_at)}`);
  console.log('  status counts:', JSON.stringify(await q(`SELECT status, COUNT(*) n FROM outreach WHERE campaign_id = ${c.id} GROUP BY status`)));
  console.log('  counts table:', JSON.stringify(await q(`SELECT k, n FROM outreach_counts WHERE campaign_id = ${c.id}`)));
  console.log('  queued by batch (batch | held | start | n):', JSON.stringify(await q(`SELECT o.batch_id b, b.held h, b.start_at s, COUNT(*) n FROM outreach o LEFT JOIN campaign_batches b ON b.id = o.batch_id WHERE o.campaign_id = ${c.id} AND o.status = 'queued' GROUP BY 1`)));
  console.log('  follow-ups scheduled:', JSON.stringify(await q(`SELECT step, COUNT(*) n, MIN(next_at) first FROM outreach WHERE campaign_id = ${c.id} AND next_at IS NOT NULL GROUP BY step`)).replace(/"first":(\d+)/g, (_, t) => `"first":"${pt(t)}"`));
  for (const j of await q(`SELECT id, status, to_check, created_at, started_at, finished_at, params, error FROM searches WHERE kind = 'outreach' AND campaign_id = ${c.id} AND created_at > ${since} ORDER BY id`))
    console.log(`  run ${j.id}: ${j.status}, ${j.to_check} forms, created ${pt(j.created_at)}, finished ${pt(j.finished_at)}, params ${j.params}${j.error ? ', error ' + String(j.error).slice(0, 120) : ''}`);
  console.log('  sent per hour today (PT):', JSON.stringify(await q(`SELECT strftime('%H', sent_at / 1000 - 8 * 3600, 'unixepoch') h, COUNT(*) n FROM outreach WHERE campaign_id = ${c.id} AND sent_at > ${since} GROUP BY 1`)));
}
console.log('\nsenders archived for active campaigns:', JSON.stringify(await q("SELECT COUNT(*) n FROM campaigns c JOIN senders s ON s.id = c.sender_id WHERE c.status = 'active' AND s.archived = 1")));
console.log('\nall campaigns (id | status | pace | next run | updated):');
for (const c of await q('SELECT id, status, pace, next_send_at, updated_at FROM campaigns ORDER BY updated_at DESC LIMIT 15')) console.log(`  ${c.id} | ${c.status} | ${c.pace} | ${pt(c.next_send_at)} | ${pt(c.updated_at)}`);
console.log('\noutreach runs in the last 8 hours (id | campaign | status | forms | created | finished | params):');
for (const j of await q(`SELECT id, campaign_id, status, to_check, created_at, finished_at, params FROM searches WHERE kind = 'outreach' AND created_at > ${since} ORDER BY id`)) console.log(`  ${j.id} | ${j.campaign_id} | ${j.status} | ${j.to_check} | ${pt(j.created_at)} | ${pt(j.finished_at)} | ${j.params}`);
console.log('\nstatus counts per campaign updated in 8h:', JSON.stringify(await q(`SELECT campaign_id c, status, COUNT(*) n FROM outreach WHERE campaign_id IN (SELECT id FROM campaigns WHERE updated_at > ${since}) GROUP BY 1, 2`)));
console.log('autopause notes:', JSON.stringify(await q("SELECT k, v FROM meta WHERE k LIKE 'autopause:%'")));
console.log('campaign 2 manual by reason:', JSON.stringify(await q("SELECT reason, COUNT(*) n FROM outreach WHERE campaign_id = 2 AND status = 'manual' GROUP BY 1 ORDER BY n DESC")));
