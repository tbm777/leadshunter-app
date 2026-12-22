// Today's sending runs, side by side: what each run was given, how it ended and why forms didn't go through.
// Totals only (campaigns by number; no names, messages, addresses or websites): GitHub logs on a public repo are public.
// Env: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, HOURS (how far back, default 24).
const TOKEN = process.env.CLOUDFLARE_API_TOKEN, ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID, SINCE = Date.now() - (+process.env.HOURS || 24) * 36e5;
const cf = async (method, path, body) => { const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const j = await r.json(); if (!j.success) throw new Error(JSON.stringify(j.errors)); return j.result; };
const db = (await cf('GET', '/d1/database?name=leadshunter')).find(d => d.name === 'leadshunter');
let read = 0;
const q = async (sql) => { const r = (await cf('POST', `/d1/database/${db.uuid}/query`, { sql }))[0]; read += r.meta?.rows_read || 0; return r.results; };
const at = ms => ms ? new Date(ms).toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles', hour12: false }) : '-';
const table = (title, rows) => { console.log(`\n== ${title}`); for (const r of rows) console.log('  ' + Object.values(r).map(v => (v === null || v === '' ? '-' : String(v))).join(' | ')); };
const mask = s => String(s || '-').replace(/\S+@\S+/g, '[email]').replace(/https?:\/\/\S+/g, '[url]').replace(/\d/g, '#').slice(0, 110);

const runs = await q(`SELECT s.id, s.campaign_id, s.status, s.to_check, s.checked, s.created_at, s.started_at, s.finished_at, s.error, json_extract(s.params, '$.spread_ms') AS spread, m.data
  FROM searches s LEFT JOIN job_metrics m ON m.job_id = s.id WHERE s.kind = 'outreach' AND s.created_at >= ${SINCE} ORDER BY s.id`);
table('Searches, last 14 days (search | kind | status | areas done/all | new leads | minutes | error)', (await q(`SELECT id, kind, status, done_tasks, total_tasks, new_count, started_at, finished_at, error FROM searches WHERE kind != 'outreach' AND created_at >= ${Date.now() - 14 * 864e5} ORDER BY id DESC LIMIT 40`))
  .map(r => ({ a: r.id, b: r.kind, c: r.status, d: `${r.done_tasks}/${r.total_tasks}`, e: r.new_count, f: r.finished_at && r.started_at ? Math.round((r.finished_at - r.started_at) / 6e4) : '-', g: r.error ? mask(r.error) : '' })));
table('Every campaign (campaign | status | mode | pace | daily limit | hours | days | first profile set | message length | subject length | start date set | created)', (await q('SELECT id, status, mode, pace, daily_limit, window_start, window_end, weekdays, sender_id, LENGTH(message) ml, LENGTH(subject) sl, start_at, created_at FROM campaigns ORDER BY id'))
  .map(r => ({ a: r.id, b: r.status, c: r.mode, d: r.pace, e: r.daily_limit, f: `${r.window_start}-${r.window_end}`, g: r.weekdays, h: r.sender_id ? 'yes' : 'no', i: r.ml, j: r.sl, k: at(r.start_at), l: new Date(r.created_at).toISOString().slice(0, 16) })));
table('Leads in every campaign (campaign | status | leads)', await q("SELECT campaign_id, k, n FROM outreach_counts WHERE n > 0 ORDER BY 1, 3 DESC"));
table('Batches of every campaign (campaign | batch | held | added)', await q('SELECT campaign_id, id, held, added FROM campaign_batches ORDER BY 1, 2'));
table('Industries of leads in campaigns other than 1 (campaign | industry | state | status | leads)', await q("SELECT o.campaign_id, i.name, l.region, o.status, COUNT(*) n FROM outreach o JOIN leads l ON l.id = o.lead_id LEFT JOIN industries i ON i.id = l.industry_id WHERE o.campaign_id != 1 GROUP BY 1, 2, 3, 4 ORDER BY n DESC LIMIT 20"));
table('Daily limit of the whole tool', await q("SELECT v FROM meta WHERE k = 'outreach_settings'"));
const cids = [...new Set(runs.map(r => r.campaign_id))].map(Number).filter(Boolean);
table('Runs (run | campaign | status | forms given/tried | created | started | finished | spread min | outcome | reasons | error)', runs.map(r => {
  const d = JSON.parse(r.data || '{}'), c = d.counts || {}, f = o => Object.entries(o || {}).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ');
  return { a: r.id, b: r.campaign_id, c: r.status, d: `${r.to_check}/${r.checked}`, e: at(r.created_at), f: at(r.started_at), g: at(r.finished_at), h: r.spread ? Math.round(r.spread / 6e4) : 'fast', i: f(c.outcome), j: f(c.reason), k: mask(r.error) };
}));
if (cids.length) {
  const IN = cids.join(',');
  table('Campaigns (campaign | status | mode | pace | daily limit | hours | days | extra profiles | message length | links in message | next run)', await q(`SELECT id, status, mode, pace, daily_limit, window_start || '-' || window_end AS h, weekdays,
    CASE WHEN COALESCE(extra_senders, '') = '' THEN 0 ELSE LENGTH(extra_senders) - LENGTH(REPLACE(extra_senders, ',', '')) + 1 END AS n, LENGTH(message) AS len,
    (LENGTH(LOWER(message)) - LENGTH(REPLACE(LOWER(message), 'http', ''))) / 4 AS links, next_send_at FROM campaigns WHERE id IN (${IN})`).then(x => x.map(r => ({ ...r, next_send_at: at(r.next_send_at) }))));
  table('Leads by campaign (campaign | status | reason | count)', await q(`SELECT campaign_id, status, reason, COUNT(*) n FROM outreach WHERE campaign_id IN (${IN}) AND updated_at >= ${SINCE} GROUP BY 1, 2, 3 ORDER BY 1, n DESC`));
  table('Site builder of the forms tried (campaign | builder | result | count)', await q(`SELECT o.campaign_id, COALESCE(l.platform, '?') p, o.status, COUNT(*) n FROM outreach o JOIN leads l ON l.id = o.lead_id
    WHERE o.campaign_id IN (${IN}) AND o.updated_at >= ${SINCE} AND o.attempt_at IS NOT NULL GROUP BY 1, 2, 3 ORDER BY 1, n DESC LIMIT 60`));
  // Leads two campaigns share: what the other campaign already knew about each lead this one tried or has waiting.
  table('Same lead in another campaign (campaign | this result | other campaign | its result | its reason | done before this try | count)', await q(`SELECT o.campaign_id, CASE WHEN o.sent_at IS NOT NULL THEN 'sent' WHEN o.attempt_at IS NOT NULL THEN 'tried, not sent' ELSE o.status END AS st, x.campaign_id AS xc, x.status AS xs, x.reason AS xr,
    CASE WHEN o.attempt_at IS NULL THEN '-' WHEN x.updated_at < o.attempt_at THEN 'yes' ELSE 'no' END AS bf, COUNT(*) n
    FROM outreach o LEFT JOIN outreach x ON x.lead_id = o.lead_id AND x.campaign_id != o.campaign_id WHERE o.campaign_id = (SELECT MAX(id) FROM campaigns WHERE id IN (${IN})) GROUP BY 1, 2, 3, 4, 5, 6 ORDER BY n DESC LIMIT 50`));
  table('Same message and profiles? (campaign | created | subject length | variants | variant lengths | profiles in variants)', (await q(`SELECT c.id, c.created_at, LENGTH(c.subject) sl, (SELECT COUNT(*) FROM campaign_variants v WHERE v.campaign_id = c.id) vn, (SELECT GROUP_CONCAT(LENGTH(v.message)) FROM campaign_variants v WHERE v.campaign_id = c.id) vl,
    (SELECT COUNT(DISTINCT m.message) FROM campaigns m WHERE m.id IN (${IN})) dm, (SELECT COUNT(DISTINCT m.extra_senders) FROM campaigns m WHERE m.id IN (${IN})) ds FROM campaigns c WHERE c.id IN (${IN})`)).map(r => ({ ...r, created_at: new Date(r.created_at).toISOString() })));
  // The newest campaign's tried leads: were they tried before (event history outlives a move or a duplicate), and where are they from?
  const NEW = Math.max(...cids), tried = `SELECT id, lead_id, attempt_at, sent_at FROM outreach WHERE campaign_id = ${NEW} AND attempt_at IS NOT NULL`;
  table('Tried in the newest campaign: earlier tries of the same lead (result now | earlier campaign | earlier event | reason | leads)', await q(`SELECT CASE WHEN o.sent_at IS NULL THEN 'not sent' ELSE 'sent' END st, e.campaign_id c, e.kind k, SUBSTR(e.detail, 1, 40) d, COUNT(DISTINCT o.lead_id) n
    FROM (${tried}) o LEFT JOIN outreach_events e ON e.lead_id = o.lead_id AND e.at < o.attempt_at AND e.kind NOT IN ('sent','submitted') GROUP BY 1, 2, 3, 4 ORDER BY n DESC LIMIT 25`));
  for (const c of cids) table(`Leads of campaign ${c} tried in this period (found by search | found on | form check | builder known | tried | sent)`, await q(`SELECT l.search_id, DATE(l.created_at / 1000, 'unixepoch') d, l.form_status f, l.platform IS NOT NULL p, COUNT(*) n, SUM(o.sent_at IS NOT NULL) ok FROM outreach o JOIN leads l ON l.id = o.lead_id
    WHERE o.campaign_id = ${c} AND o.attempt_at >= ${SINCE} GROUP BY 1, 2, 3, 4 ORDER BY n DESC LIMIT 15`));
  table('Batches (campaign | batch | added | created | first id | last id)', (await q(`SELECT campaign_id, id, added, created_at, first_id, last_id FROM campaign_batches WHERE campaign_id IN (${IN}) ORDER BY id DESC LIMIT 12`)).map(r => ({ ...r, created_at: new Date(r.created_at).toISOString() })));
  const SR = (await q(`SELECT DISTINCT l.search_id s FROM outreach o JOIN leads l ON l.id = o.lead_id WHERE o.campaign_id IN (${IN}) AND o.attempt_at >= ${SINCE} AND l.search_id IS NOT NULL`)).map(r => +r.s);
  table('Every try so far, by the search its leads came from (search | campaign | result | reason | count)', await q(`SELECT l.search_id s, o.campaign_id c, CASE WHEN o.sent_at IS NOT NULL THEN 'went out' ELSE o.status END st, CASE WHEN o.sent_at IS NULL THEN o.reason END r, COUNT(*) n
    FROM outreach o JOIN leads l ON l.id = o.lead_id WHERE l.search_id IN (${SR.join(',') || 0}) GROUP BY 1, 2, 3, 4 HAVING n >= 5 ORDER BY 1, 2, n DESC`));
  table('Kind of business in those searches (search | category | state | leads, top 4 each)', (await q(`SELECT search_id s, category c, region r, COUNT(*) n FROM leads WHERE search_id IN (${SR.join(',') || 0}) GROUP BY 1, 2, 3 ORDER BY 1, n DESC`)).filter((r, i, all) => all.filter(x => x.s === r.s).indexOf(r) < 4));
  table('Sending runs of deleted campaigns (runs | forms tried | first | last)', (await q("SELECT COUNT(*) n, SUM(checked) f, MIN(created_at) a, MAX(created_at) b FROM searches WHERE kind = 'outreach' AND campaign_id IS NULL")).map(r => ({ n: r.n, f: r.f, a: r.a && new Date(r.a).toISOString(), b: r.b && new Date(r.b).toISOString() })));
  const J = {}; for (const r of await q("SELECT DATE(m.started_at / 1000, 'unixepoch') d, m.campaign_id c, m.data FROM job_metrics m WHERE m.kind = 'outreach' AND m.mode = 'send'")) { const c = JSON.parse(r.data || '{}').counts || {}, k = `${r.d} | ${r.c}`, x = (J[k] ||= { runs: 0, ok: 0, bad: 0, spam: 0, stuck: 0 }); x.runs++; for (const [o, n] of Object.entries(c.outcome || {})) x[o === 'confirmed' || o === 'submitted' ? 'ok' : 'bad'] += n; x.spam += c.reason?.['blocked-by-spam-check'] || 0; x.stuck += c.reason?.['gave-up-after-retries'] || 0; }
  table('Every sending day so far (day | campaign | runs | went out | did not | of those: spam filter | kept asking)', Object.entries(J).map(([k, v]) => ({ k, ...v })));
  // Leftovers of a deleted campaign: contacted leads that no campaign holds any more, next to the ones the newest campaign tried.
  // Runs take leads in order, so tried leads sitting inside the contacted range were passed over (not sent) the first time.
  table('Leads marked contacted that no campaign holds (search | leads | first position | last position)', await q(`WITH x AS (SELECT id, search_id, status, ROW_NUMBER() OVER (PARTITION BY search_id ORDER BY id) pos FROM leads WHERE search_id IN (SELECT DISTINCT l.search_id FROM outreach o JOIN leads l ON l.id = o.lead_id WHERE o.campaign_id = ${NEW}))
    SELECT x.search_id s, COUNT(*) n, MIN(pos) a, MAX(pos) b FROM x WHERE x.status = 2 AND NOT EXISTS (SELECT 1 FROM outreach o WHERE o.lead_id = x.id) GROUP BY 1`));
  table('Newest campaign, by the search its leads came from (search | state | leads | first position | last position)', await q(`WITH x AS (SELECT id, search_id, ROW_NUMBER() OVER (PARTITION BY search_id ORDER BY id) pos FROM leads WHERE search_id IN (SELECT DISTINCT l.search_id FROM outreach o JOIN leads l ON l.id = o.lead_id WHERE o.campaign_id = ${NEW}))
    SELECT x.search_id s, CASE WHEN o.attempt_at IS NULL THEN o.status || ', not tried' WHEN o.sent_at IS NULL THEN 'tried, not sent' ELSE 'sent' END st, COUNT(*) n, MIN(pos) a, MAX(pos) b FROM outreach o JOIN x ON x.id = o.lead_id WHERE o.campaign_id = ${NEW} GROUP BY 1, 2 ORDER BY 1, 3 DESC`));
  // Does a run get worse as it goes on? Results by the minute they came in, for runs of 20+ forms.
  const mins = {}; for (const r of await q(`SELECT o.job_id j, o.status st, o.reason r, o.updated_at - s.started_at ms, o.updated_at - o.attempt_at took, o.evidence e, l.form_url IS NOT NULL u, l.platform p FROM outreach o JOIN searches s ON s.id = o.job_id JOIN leads l ON l.id = o.lead_id WHERE o.campaign_id IN (${IN}) AND o.attempt_at >= ${SINCE} AND o.attempt_at >= s.started_at AND s.checked >= 20`)) (mins[r.j] ||= []).push(r);
  for (const [j, rs] of Object.entries(mins)) {
    const by = {}; for (const r of rs) { const k = Math.floor(r.ms / 12e4) * 2, x = (by[k] ||= { n: 0, ok: 0, noform: 0, slow: 0, spam: 0, other: 0 }); x.n++; x[['sent', 'submitted'].includes(r.st) ? 'ok' : r.r === 'no-form' ? 'noform' : r.r === 'site-too-slow' ? 'slow' : r.r === 'blocked-by-spam-check' ? 'spam' : 'other']++; }
    table(`Run ${j} by minute (minute | forms | went out | no form | too slow | spam filter | other)`, Object.entries(by).sort((a, b) => a[0] - b[0]).map(([k, v]) => ({ k, ...v })));
    const nf = {}; for (const r of rs) if (['no-form', 'site-too-slow'].includes(r.r)) { const k = `${r.r} | ${r.u ? 'form page known' : 'form page not known'} | ${r.p || '?'} | ${Math.round(r.took / 5000) * 5}s | ${mask(r.e)}`; nf[k] = (nf[k] || 0) + 1; }
    table(`Run ${j}: no form and too slow (reason | form page | builder | time taken | note | count)`, Object.entries(nf).sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ k, n })));
  }
  // "No form" at sites whose form was seen when they were scraped: open those pages again (one visit each) and count what comes back.
  if (process.env.REVISIT !== 'off') {
    const pages = await q(`SELECT COALESCE(l.form_url, l.website) u, o.job_id j FROM outreach o JOIN leads l ON l.id = o.lead_id WHERE o.campaign_id IN (${IN}) AND o.attempt_at >= ${SINCE} AND o.reason = 'no-form' LIMIT 80`), seen = {};
    await Promise.all(Array.from({ length: 10 }, async () => { for (let x; (x = pages.pop());) {
      let k; try { const r = await fetch(x.u, { signal: AbortSignal.timeout(12000), headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36', accept: 'text/html' } }), h = await r.text();
        k = `HTTP ${r.status} | ${/<textarea|type=["']?email/i.test(h) ? 'form in the page' : 'no form in the page'} | ${h.length < 3000 ? 'tiny page' : 'full page'} | ${/sgcaptcha/i.test(h) ? 'SiteGround check' : /cf-chl|just a moment|challenge-platform/i.test(h) && r.status !== 200 ? 'Cloudflare check' : /wordfence/i.test(h) && r.status !== 200 ? 'Wordfence' : 'server ' + (r.headers.get('server') || '-').replace(/[^a-z ]/gi, '').slice(0, 14)}`;
      } catch (e) { k = `did not load (${e.name})`; }
      seen[k] = (seen[k] || 0) + 1; } }));
    table('No-form sites opened again (answer | form | size | who | sites)', Object.entries(seen).sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ k, n })));
  }
  const ev = {};
  for (const r of await q(`SELECT campaign_id, reason, evidence FROM outreach WHERE campaign_id IN (${IN}) AND updated_at >= ${SINCE} AND sent_at IS NULL AND evidence IS NOT NULL`)) { const k = `${r.campaign_id} | ${r.reason} | ${mask(r.evidence)}`; ev[k] = (ev[k] || 0) + 1; }
  table('What the sites said (campaign | reason | message | count, 3+ only)', Object.entries(ev).filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k, n]) => ({ k, n })));
  table('Auto-pauses (key | why)', (await q(`SELECT k, v FROM meta WHERE k IN (${cids.map(i => `'autopause:${i}'`).join(',')})`)).map(r => { const v = JSON.parse(r.v || '{}'); return { k: r.k, at: at(v.at), w: mask(v.why) }; }));
}
console.log(`\nRows read: ${read}`);
