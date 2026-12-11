// Counts the Cloudflare D1 rows read and written by each feature of the app, on a local copy of the database that runs on
// the same engine as Cloudflare. Nothing touches your Cloudflare account or GitHub.
//
//   npm ci && node scripts/d1-usage.mjs
//
// It builds a fresh local database from migrations/, fills it with a realistic account (3,000 leads, 12 lead searches,
// an automatic campaign with 600 leads and 30 past sending runs, a manual campaign with 300 leads), then calls the app's
// own API the way the browser, the extension, the robot and the 10-minute background job do.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = join(ROOT, '.wrangler', 'usage');
rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true });
const CONFIG = join(DIR, 'wrangler.toml');
writeFileSync(CONFIG, `name = "leadshunter-usage"
main = "../../src/worker.js"
compatibility_date = "2025-01-15"
[[d1_databases]]
binding = "DB"
database_name = "leadshunter"
database_id = "00000000-0000-0000-0000-000000000000"
migrations_dir = "../../migrations"
[[kv_namespaces]]
binding = "KV"
id = "00000000000000000000000000000000"
`);
const PERSIST = join(DIR, 'state');
execFileSync(join(ROOT, 'node_modules', '.bin', 'wrangler'), ['d1', 'migrations', 'apply', 'leadshunter', '--local', '--config', CONFIG, '--persist-to', PERSIST],
  { stdio: 'ignore', env: { ...process.env, CI: '1' } });
const { getPlatformProxy } = await import('wrangler');
const proxy = await getPlatformProxy({ configPath: CONFIG, persist: { path: join(PERSIST, 'v3') } });   // --persist-to keeps its data under v3/
const raw = proxy.env.DB;

// DEBUG=1 lists every query that reads more than 50 rows, under the step that ran it.
let written = 0, read = 0;
const add = (r, sql) => {
  written += r?.meta?.rows_written || 0; read += r?.meta?.rows_read || 0;
  if (process.env.DEBUG && (r?.meta?.rows_read || 0) > 50) console.log(`    ${String(r.meta.rows_read).padStart(6)}  ${sql.replace(/\s+/g, ' ').slice(0, 150)}`);
  if (process.env.WDEBUG && (r?.meta?.rows_written || 0) > 0) console.log(`    w${String(r.meta.rows_written).padStart(5)}  ${sql.replace(/\s+/g, ' ').slice(0, 150)}`);
  return r;
};
const wrap = (s, sql) => ({
  _s: s, sql,
  bind: (...a) => wrap(s.bind(...a), sql),
  run: async () => add(await s.run(), sql),
  all: async () => add(await s.all(), sql),
  first: async col => { const r = add(await s.all(), sql).results[0] ?? null; return col ? r?.[col] ?? null : r; },
  raw: async () => add(await s.all(), sql).results.map(o => Object.values(o)),
});
const DB = { prepare: sql => wrap(raw.prepare(sql), sql), batch: async ss => { const r = await raw.batch(ss.map(x => x._s)); r.forEach((x, i) => add(x, ss[i].sql)); return r; } };
const env = { ...proxy.env, DB, APP_PASSWORD: 'pw', RUNNER_SECRET: 'rs', DEV_NO_DISPATCH: '1', GH_REPO: 'x/y' };

/* ---------------------------------------------------------------- seed (not counted) */
const T = Date.now(), DAY = 864e5, ins = [];
const q = (sql, ...a) => ins.push(raw.prepare(sql).bind(...a));
const flush = async () => { for (let i = 0; i < ins.length; i += 500) await raw.batch(ins.slice(i, i + 500)); ins.length = 0; };
const NLEADS = 3000;
q('DELETE FROM campaigns'); q('DELETE FROM senders');   // the migrations seed a test campaign and sender
for (let i = 1; i <= 12; i++) q(`INSERT INTO searches (kind, name, params, status, created_at, finished_at, found, new_count, checked) VALUES ('search', ?, '{}', 'done', ?, ?, 300, 250, 250)`, 'Search ' + i, T - i * DAY, T - i * DAY + 3600e3);
for (let i = 1; i <= NLEADS; i++) q(`INSERT INTO leads (seq, place_id, name, website, domain, site_status, form_status, form_url, status, search_id, checked_at, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, 0, ?, ?, 0, ?, ?, ?, ?)`, i, 'p' + i, 'Biz ' + i, `https://biz${i}.example.com/`, `biz${i}.example.com`, i % 10 === 0 ? 1 : 0, `https://biz${i}.example.com/contact`, 1 + (i % 12), T - 5 * DAY, T - (i % 30) * DAY, T - 5 * DAY);
q(`UPDATE meta SET v = '${NLEADS}' WHERE k = 'seq'`);
q("INSERT INTO senders (id, label, first_name, last_name, email, phone, created_at) VALUES (1, 'Me', 'Pat', 'Lee', 'pat@example.com', '555', ?)", T - 40 * DAY);
const notToday = String((new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Los_Angeles' })).getDay() + 3) % 7);
q(`INSERT INTO campaigns (id, name, sender_id, subject, message, mode, status, weekdays, created_at, updated_at) VALUES (1, 'Auto', 1, 'Hi', 'A message that is long enough to send.', 'auto', 'active', ?, ?, ?)`, notToday, T - 30 * DAY, T - 30 * DAY);
q(`INSERT INTO campaigns (id, name, sender_id, subject, message, mode, status, created_at, updated_at) VALUES (2, 'Manual', 1, 'Hi', 'A message that is long enough to send.', 'manual', 'active', ?, ?)`, T - 3 * DAY, T - 3 * DAY);
q("INSERT INTO campaign_steps (campaign_id, step, channel, delay_days, subject, message) VALUES (1, 2, 'form', 3, 'Hi again', 'A follow-up message that is long enough.')");
for (let j = 1; j <= 30; j++) q(`INSERT INTO searches (kind, name, params, status, campaign_id, created_at, finished_at, to_check, checked) VALUES ('outreach', 'Send: Auto', '{"mode":"send","campaign_id":1}', 'done', 1, ?, ?, 20, 20)`, T - j * DAY, T - j * DAY + 600e3);
for (let i = 1; i <= 600; i++) {
  const sent = i <= 400, st = sent ? 'sent' : i <= 550 ? 'queued' : 'manual', at = T - (i % 30) * DAY;
  q(`INSERT INTO outreach (campaign_id, lead_id, status, reason, sender_id, job_id, attempts, sent_at, step, next_at, created_at, updated_at) VALUES (1, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
    i, st, st === 'manual' ? 'captcha' : null, sent ? 13 + (i % 30) : null, sent ? 1 : 0, sent ? at : null, sent ? 2 : 1, sent && i % 2 ? at + 3 * DAY : null, T - 30 * DAY, at);
}
for (let i = 1; i <= 400; i++) q("INSERT INTO outreach_events (outreach_id, lead_id, campaign_id, step, kind, detail, at) VALUES (?, ?, 1, 1, 'sent', 'Thanks', ?)", i, i, T - (i % 30) * DAY);
for (let i = 601; i <= 900; i++) q("INSERT INTO outreach (campaign_id, lead_id, status, reason, sender_id, created_at, updated_at) VALUES (2, ?, 'manual', 'manual', 1, ?, ?)", i, T - 3 * DAY, T - 3 * DAY);
q("UPDATE leads SET status = 2 WHERE id <= 400"); q("UPDATE leads SET status = 1 WHERE id > 400 AND id <= 900");
q("INSERT OR REPLACE INTO meta (k, v) VALUES ('requeue_failed_v1', '0')");
for (let j = 1; j <= 30; j++) q("INSERT INTO job_metrics (job_id, kind, mode, campaign_id, finished_at, status, data) VALUES (?, 'outreach', 'send', 1, ?, 'done', '{}')", 12 + j, T - j * DAY);
await flush();

/* ---------------------------------------------------------------- the app's own API */
const worker = (await import('../src/worker.js')).default;
async function call(method, path, body, headers = {}) {
  const waits = [];
  const res = await worker.fetch(new Request('http://app.local' + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil: p => waits.push(p) });
  await Promise.all(waits);
  return res;
}
const cookie = (await call('POST', '/api/login', { password: 'pw' })).headers.get('set-cookie').split(';')[0];
const get = async p => (await call('GET', p, null, { cookie })).json();
const post = async (p, b) => (await call('POST', p, b, { cookie })).json();
const runner = async (m, p, b) => (await call(m, p, b, { authorization: 'Bearer rs' })).json();
const boot = await get('/api/bootstrap');   // once, so the app's origin is saved

// DUMP=file saves what the pages show, to compare two versions of the code (it reads nothing extra into the counts).
async function dump(file) {
  if (!process.env.DUMP) return;
  const strip = c => { if (!c) return null; const { vstats, ...x } = c; return x; };
  const o = await get('/api/outreach'), c1 = await get('/api/campaigns/1'), c2 = await get('/api/campaigns/2');
  const man = await get('/api/outreach/items?status=manual&order=recent&limit=500'), camp = await get('/api/outreach/items?campaign=1&limit=50&offset=0');
  writeFileSync(file, JSON.stringify({ campaigns: o.campaigns.map(strip), manual: o.manual, alerts: o.alerts, limits: o.limits, c1: strip(c1.campaign), c2: strip(c2?.campaign),
    manualIds: man.items.map(x => x.id), campIds: camp.items.map(x => x.id), today: (await get('/api/usage')).today,
    outreach: (await raw.prepare('SELECT id, campaign_id, status, reason, step, next_at IS NULL AS nonext, job_id, sender_id, attempts, sent_at IS NULL AS unsent FROM outreach ORDER BY id').all()).results.map(r => Object.values(r).join('|')),
    searches: (await raw.prepare('SELECT id, kind, status, to_check, checked FROM searches ORDER BY id').all()).results.map(r => Object.values(r).join('|')),
    leads: (await raw.prepare('SELECT id, status, seq FROM leads ORDER BY id').all()).results.map(r => Object.values(r).join('|')) }, null, 1));
}
await dump(process.env.DUMP + '.start');
const rows = [];
async function step(label, times, fn) { if (process.env.DEBUG) console.log(label); const w0 = written, r0 = read; await fn(); rows.push([label, times, read - r0, written - w0]); }

await step('Background job, one run (every 10 minutes)', '144/day', async () => {
  const waits = []; await worker.scheduled({}, env, { waitUntil: p => waits.push(p) }); await Promise.all(waits);
});
await step('Open the app', 'per visit', async () => {
  await get('/api/bootstrap'); await get('/api/views'); await get('/api/outreach'); await get('/api/lists');
  await get(`/api/changes?since=${boot.seq}&limit=5000`);
});
await step('App open, nothing changed (sync)', 'every 60 s', () => get(`/api/changes?since=${boot.seq}&limit=5000`));
await step('Campaigns page', 'per visit', () => get('/api/outreach'));
await step('Open a campaign (first 50 leads)', 'per visit', async () => { await get('/api/campaigns/1'); await get('/api/outreach/items?campaign=1&limit=50&offset=0'); });
await step('Manual queue', 'per visit', async () => { await get('/api/outreach'); await get('/api/outreach/items?status=manual&order=recent&limit=500&tokens=1'); });
await step('Lead details', 'per lead', () => get('/api/leads/5/outreach'));
await step('Usage page', 'per visit', () => get('/api/usage'));
await step('Searches list', 'per visit', () => get('/api/searches'));
const items = (await get('/api/outreach/items?status=manual&order=recent&limit=5&tokens=1')).items;
await step('Mark as sent in the Manual queue', 'per form', () => post(`/api/outreach/${items[0].id}`, { action: 'sent' }));
await step('Extension marks a form sent', 'per form', () => call('POST', '/api/ext/sent', { oid: items[1].id, token: items[1].fill_token, evidence: 'Thanks' }));
await step('Robot sends 10 forms (one run)', 'per run', async () => {
  await post('/api/campaigns/1/status', { status: 'paused' });
  await raw.prepare('UPDATE campaigns SET weekdays = ? WHERE id = 1').bind('0123456').run();
  await post('/api/campaigns/1/run', { mode: 'send', count: 10 });
  const job = (await raw.prepare("SELECT id FROM searches WHERE kind = 'outreach' AND status = 'queued' ORDER BY id DESC LIMIT 1").first()).id;
  await runner('POST', `/api/runner/jobs/${job}/start`, { run_url: '' });
  const data = await runner('GET', `/api/runner/jobs/${job}/outreach`);
  for (const it of data.items) {
    await runner('POST', `/api/runner/jobs/${job}/outreach-start`, { oid: it.oid });
    await runner('POST', `/api/runner/jobs/${job}/outreach-result`, { oid: it.oid, status: 'sent', evidence: 'Thank you' });
  }
  await runner('POST', `/api/runner/jobs/${job}/finish`, { metrics: { items: 10 } });
});
const tick = async () => { const waits = []; await worker.scheduled({}, env, { waitUntil: p => waits.push(p) }); await Promise.all(waits); };
await raw.prepare("UPDATE campaigns SET status = 'active', weekdays = '0123456', window_start = 0, window_end = 24, daily_limit = 500 WHERE id = 1").run();
await step('Background run in sending hours, starting a batch', 'per batch', tick);
await step('Background run in sending hours, batch running', 'every 10 min', tick);

if (process.env.DUMP) {   // more paths, compared between versions only (not measured)
  await raw.prepare("UPDATE searches SET status = 'failed', finished_at = ? WHERE kind = 'outreach' AND status IN ('queued','running')").bind(Date.now()).run();
  await tick();   // the robot's run died: its forms are settled
  await raw.prepare("INSERT INTO campaign_variants (campaign_id, variant, subject, message) VALUES (1, 'B', 'Hey', 'Another message that is long enough.')").run();
  await raw.prepare("UPDATE outreach SET variant = 'B' WHERE campaign_id = 1 AND id % 2 = 0").run();
  await raw.prepare('UPDATE leads SET status = 4 WHERE id IN (2, 4, 6, 8)').run();
  writeFileSync(process.env.DUMP + '.vstats', JSON.stringify((await get('/api/campaigns/1')).campaign));
  await call('DELETE', '/api/campaigns/2', { confirm: 'DELETE' }, { cookie });
}
await dump(process.env.DUMP + '.end');
// The per-campaign counts kept by triggers must match the rows themselves.
const real = (await raw.prepare("SELECT campaign_id, status AS k, COUNT(*) AS n FROM outreach GROUP BY 1, 2 UNION ALL SELECT campaign_id, '@next', COUNT(*) FROM outreach WHERE next_at IS NOT NULL GROUP BY 1").all()).results;
const kept = (await raw.prepare('SELECT campaign_id, k, n FROM outreach_counts WHERE n != 0').all().catch(() => ({ results: real }))).results;   // older code has no counts table
const key = r => `${r.campaign_id}:${r.k}=${r.n}`, a = real.map(key).sort().join(), b = kept.map(key).sort().join();
if (a !== b) { console.error('Counts out of step with the rows:\n  rows   ' + a + '\n  counts ' + b); process.exitCode = 1; }

const w = Math.max(...rows.map(r => r[0].length)), col = (n, k = 9) => String(n).padStart(k);
console.log(`\nCloudflare D1 rows per feature (3,000 leads, 900 in campaigns)\n\n  ${''.padEnd(w)}  ${'how often'.padStart(10)}       read    written`);
for (const [l, t, r, wr] of rows) console.log(`  ${l.padEnd(w)}  ${t.padStart(10)}  ${col(r)}  ${col(wr)}`);
const bg = rows[0];
console.log(`\n  Background job alone: about ${(bg[2] * 144).toLocaleString('en-US')} rows read and ${(bg[3] * 144).toLocaleString('en-US')} written a day.\n`);
await proxy.dispose();
