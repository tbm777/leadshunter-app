// Lead search speed: full map areas that earlier searches already covered get one probe instead of four smaller
// searches, more map searches run at once (fewer after Google pushes back), and the card counts areas, not searches.
// The end-to-end tests run the real runner (runner/run.mjs) against the real Worker with a stand-in Maps scraper.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { d1 } from './helpers/d1.mjs';
import worker, { searchOut } from '../src/worker.js';
import { splitCell } from '../public/shared/grid.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = 'runner-secret';
const CELL = [30, -97, 6000, 12, 0, 'US'];

function setup() {
  const { db, env } = d1();
  const kv = new Map();
  Object.assign(env, { RUNNER_SECRET: SECRET, KV: { put: async (k, v) => { kv.set(k, v); }, get: async k => kv.get(k) ?? null } });
  return { db, env };
}
function addSearch(db, { id = 1, cells = [CELL], status = 'queued', maxReviews = null, limit = 0 } = {}) {
  const params = { terms: ['roofer'], depth: 0, emails: false, signals: [], minReviews: 0, maxReviews, website: 'any', form: 'any', countries: ['US'], locationLabels: [], nCells: cells.length, circles: [{ lat: 30, lon: -97, r: 5, country: 'US' }] };
  db.prepare(`INSERT INTO searches (id, kind, name, params, cells, status, limit_n, total_tasks, created_at) VALUES (?, 'search', 'Roofers', ?, ?, ?, ?, ?, ?)`)
    .run(id, JSON.stringify(params), JSON.stringify(cells), status, limit, cells.length, Date.now());
}
const row = (db, id = 1) => db.prepare('SELECT * FROM searches WHERE id = ?').get(id);
async function runner(env, method, path, body) {
  const res = await worker.fetch(new Request('https://app.test' + path, { method, headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil() {} });
  return { status: res.status, body: await res.json() };
}
/** The places the stand-in scraper returns for a cell (same ids, so a test can put them in Leads beforehand). */
const fakePlaces = ([lat, lon], n = 20) => Array.from({ length: n }, (_, i) => ({ place_id: `p_${lat}_${lon}_roofer_${i}`, name: `Biz ${lat} ${lon} ${i}`, address: '1 Main St, Austin, TX 78701', reviews: 10 }));
/** Put these cells' businesses in Leads through an earlier search (id 99), the way a real earlier search would. */
async function knownFrom(db, env, cells) {
  addSearch(db, { id: 99, cells, status: 'running' });
  for (let i = 0; i < cells.length; i++) await runner(env, 'POST', '/api/runner/jobs/99/cell', { cell: i, places: fakePlaces(cells[i]) });
}
async function serve(env) {
  const srv = createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const r = await worker.fetch(new Request('http://127.0.0.1' + req.url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body }), env, { waitUntil() {} });
    res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/json' });
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { srv, api: `http://127.0.0.1:${srv.address().port}` };
}
function runRunner(api, extraEnv = {}) {
  const child = spawn(process.execPath, [join(ROOT, 'runner', 'run.mjs')], {
    env: { ...process.env, LH_API: api, RUNNER_SECRET: SECRET, JOB_ID: '1', GMAPS_BIN: join(ROOT, 'tests', 'helpers', 'fake-gosom.mjs'), RUN_URL: '', HEARTBEAT_MS: "300", MAP_GAP_MS: "0", FAKE_GOSOM_MS: '10', FAKE_GOSOM_N: '20', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = ''; child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { out += d; });
  return new Promise(r => child.on('close', code => r({ code, out })));
}
async function run(db, env, extraEnv) {
  const { srv, api } = await serve(env);
  try { const r = await runRunner(api, extraEnv); assert.equal(r.code, 0, r.out); return r; } finally { srv.close(); }
}

test('/known counts places earlier searches put in Leads, not the ones this search found', async () => {
  const { db, env } = setup();
  const [a, b] = splitCell(CELL);
  await knownFrom(db, env, [a]);
  addSearch(db, { status: 'running' });
  await runner(env, 'POST', '/api/runner/jobs/1/cell', { cell: 0, places: fakePlaces(b, 3) });
  const ids = [...fakePlaces(a, 4), ...fakePlaces(b, 3), { place_id: 'nope' }].map(p => p.place_id);
  assert.deepEqual((await runner(env, 'POST', '/api/runner/jobs/1/known', { ids })).body, { known: 4 });
  assert.deepEqual((await runner(env, 'POST', '/api/runner/jobs/1/known', {})).body, { known: 0 });
});

test('a new busy area is split fully: 1 + 4 + 16 map searches', async () => {
  const { db, env } = setup();
  addSearch(db);
  const r = await run(db, env);
  const s = row(db);
  assert.deepEqual([s.status, s.done_tasks, s.total_tasks], ['done', 21, 21]);
  assert.match(r.out, /1 split fully|5 split fully/);
});

test('a busy area earlier searches covered: one probe per level instead of four (3 map searches, not 21)', async () => {
  const { db, env } = setup();
  const c0 = splitCell(CELL)[0], g0 = splitCell(c0)[0];
  await knownFrom(db, env, [CELL, c0, g0]);
  addSearch(db);
  const r = await run(db, env);
  const s = row(db);
  assert.deepEqual([s.status, s.done_tasks, s.total_tasks], ['done', 3, 3]);
  assert.match(r.out, /2 already covered/);
});

test('the probe finds businesses Leads does not have: the rest of the area is searched after all', async () => {
  const { db, env } = setup();
  await knownFrom(db, env, [CELL]);   // only the big search's top 20 are known; the smaller areas are new
  addSearch(db);
  await run(db, env);
  assert.equal(row(db).total_tasks, 21);
});

test('known businesses this search would filter out (too many reviews) never count as covered', async () => {
  const { db, env } = setup();
  const c0 = splitCell(CELL)[0], g0 = splitCell(c0)[0];
  await knownFrom(db, env, [CELL, c0, g0]);
  addSearch(db, { maxReviews: 5 });   // the stand-in's businesses have 10 reviews
  await run(db, env);
  assert.equal(row(db).total_tasks, 21);
});

test('Google pushes back: the run drops to 4 map searches at once and keeps going instead of stopping', async () => {
  const { db, env } = setup();
  const cells = Array.from({ length: 12 }, (_, i) => [30 + i, -97, 1000, 15, 0, 'US']);
  addSearch(db, { cells });
  const flag = join(tmpdir(), `lh-block-${process.pid}-${Date.now()}`);
  writeFileSync(flag, '1');
  const r = await run(db, env, { FAKE_GOSOM_N: '3', FAKE_GOSOM_BLOCK_FILE: flag, BLOCK_WAIT_MS: '50' });
  assert.match(r.out, /4 map searches at once from now on/);
  const s = row(db);
  assert.deepEqual([s.status, s.done_tasks, s.error], ['done', 12, null]);
});

test('the search card counts map areas (split searches excluded) and this run\'s start', async () => {
  const { db, env } = setup();
  addSearch(db, { cells: [CELL, [31, -97, 1000, 15, 0, 'US'], [32, -97, 1000, 15, 0, 'US']] });
  await runner(env, 'POST', '/api/runner/jobs/1/start', {});
  await runner(env, 'POST', '/api/runner/jobs/1/cell', { cell: 0, places: fakePlaces(CELL), extra: 20 });
  const s = row(db);
  assert.deepEqual([s.done_tasks, s.total_tasks, s.run_areas, s.run_got], [21, 23, 0, 0]);
  assert.ok(s.run_at > 0);
  const o = searchOut(s);
  assert.deepEqual([o.n_areas, o.areas_done, o.done, o.total], [3, 1, 21, 23]);
});
