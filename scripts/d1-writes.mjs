// Counts the D1 "rows written" (the number Cloudflare's free plan limits) for one manual campaign, on a local copy of the
// database that runs on the same engine as Cloudflare. Nothing touches your Cloudflare account.
//
//   npm ci && node scripts/d1-writes.mjs [leads]      (default 300 leads; keep it under 400, the local copy can't take
//                                                     the app's 400-statement batches, Cloudflare itself can)
//
// It builds a fresh local database from migrations/, adds a sender and N leads with open contact forms, then times each
// step of a normal manual campaign: create it, add the leads, edit the message (the editor saves after each pause in
// typing), change two settings, send 10 forms from the Manual queue, and send one with the browser extension.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const N = Math.min(399, Math.max(1, +process.argv[2] || 300));
const DIR = join(ROOT, '.wrangler', 'measure');
rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true });
const CONFIG = join(DIR, 'wrangler.toml');
writeFileSync(CONFIG, `name = "leadshunter-measure"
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

// A D1 wrapper that adds up meta.rows_written for every statement (first() and raw() go through all() so we see meta).
let written = 0, read = 0;
const add = r => { written += r?.meta?.rows_written || 0; read += r?.meta?.rows_read || 0; return r; };
const wrap = s => ({
  _s: s,
  bind: (...a) => wrap(s.bind(...a)),
  run: async () => add(await s.run()),
  all: async () => add(await s.all()),
  first: async col => { const r = add(await s.all()).results[0] ?? null; return col ? r?.[col] ?? null : r; },
  raw: async () => add(await s.all()).results.map(o => Object.values(o)),
});
const DB = { prepare: q => wrap(raw.prepare(q)), batch: async ss => { const r = await raw.batch(ss.map(x => x._s)); r.forEach(add); return r; } };
const env = { ...proxy.env, DB, RUNNER_SECRET: 'measure' };

// Seed (not counted): a sender profile and N leads with an open form.
const t0 = Date.now();
const sender = (await raw.prepare("INSERT INTO senders (label, first_name, last_name, email, phone, created_at) VALUES ('Me', 'Pat', 'Lee', 'pat@example.com', '555', ?) RETURNING id").bind(t0).first()).id;
const seed = [];
for (let i = 1; i <= N; i++) seed.push(raw.prepare(`INSERT INTO leads (seq, place_id, name, website, domain, site_status, form_status, form_url, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?)`).bind(1000 + i, 'p' + i, 'Biz ' + i, `https://biz${i}.example.com/`, `biz${i}.example.com`, `https://biz${i}.example.com/contact`, t0, t0));
for (let i = 0; i < seed.length; i += 500) await raw.batch(seed.slice(i, i + 500));
await raw.prepare("UPDATE meta SET v = ? WHERE k = 'seq'").bind(String(1000 + N)).run();
const leadIds = (await raw.prepare('SELECT id FROM leads ORDER BY id').all()).results.map(r => r.id);

const O = await import('../src/outreach.js');
const rows = [];
async function step(label, fn) { const w0 = written, r0 = read; await fn(); rows.push([label, written - w0, read - r0]); }

let cid;
await step('Create the manual campaign', async () => { cid = (await (await O.saveCampaign(env, { name: 'Manual test', sender_id: sender, subject: 'Hello', message: '', mode: 'manual' })).json()).campaign.id; });
await step(`Add ${N} leads`, () => O.addLeads(env, cid, { ids: leadIds }));
const msg = 'Hi [Company Name] team, I spotted a few quick wins on your website that could bring you more calls this month.';
await step('Write the message (30 autosaves)', async () => { for (let i = 1; i <= 30; i++) await O.saveCampaign(env, { message: msg.slice(0, 40 + i * 2) }, cid); });
await step('Change 2 settings', async () => { await O.saveCampaign(env, { name: 'Manual test 2' }, cid); await O.saveCampaign(env, { weekdays: '123456' }, cid); });
await step('Launch it', () => O.setCampaignStatus(env, cid, { status: 'active' }));
const oids = (await raw.prepare("SELECT id FROM outreach WHERE campaign_id = ? AND status = 'manual' ORDER BY id LIMIT 10").bind(cid).all()).results.map(r => r.id);
await step('Send 10 forms from the Manual queue', async () => { for (const oid of oids) await O.itemAction(env, oid, { action: 'sent' }); });
// The extension path: Fill form only opens the site (nothing reaches Cloudflare); the extension then reports the send once.
const queue = () => Promise.all([O.listItems(env, new URL('http://x/?status=manual&order=recent&limit=500&tokens=1')), O.outreachOverview(env)]);
let tok;
await step('Open the Manual queue', async () => { const [r] = await queue(); tok = (await r.json()).items.find(i => !oids.includes(i.id)); });
await step('Fill form, extension marks it sent', () => O.extSent(env, { oid: tok.id, token: tok.fill_token, evidence: 'Thank you for your message' }));
await step('Extension reports the same form again', () => O.extSent(env, { oid: tok.id, token: tok.fill_token, evidence: 'Thank you' }));
await step('Back to the queue: check the opened form', () => O.listItems(env, new URL(`http://x/?ids=${tok.id}`)));
await step('Back after 5 minutes: full queue reload', queue);

const w = Math.max(...rows.map(r => r[0].length)), col = n => String(n).padStart(9);
console.log(`\nD1 rows, manual campaign with ${N} leads\n\n  ${''.padEnd(w)}    written       read`);
for (const [l, n, r] of rows) console.log(`  ${l.padEnd(w)}  ${col(n)}  ${col(r)}`);
console.log(`  ${'Total'.padEnd(w)}  ${col(rows.reduce((s, r) => s + r[1], 0))}  ${col(rows.reduce((s, r) => s + r[2], 0))}\n`);
await proxy.dispose();
