// Lead searches: start, cancel, resume, map searches that find nothing, and what the app shows while leads come in.
// The server parts run the app's real SQL on the local D1 stand-in; the end-to-end tests also run the real runner
// (runner/run.mjs) against the real Worker, with a stand-in for the Google Maps scraper.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { d1 } from './helpers/d1.mjs';
import worker, { retrySearch, cancelSearch, lastSign } from '../src/worker.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = 'runner-secret';
const MIN = 60e3;

function setup() {
  const { db, env } = d1();
  const kv = new Map();
  Object.assign(env, { RUNNER_SECRET: SECRET, KV: { put: async (k, v) => { kv.set(k, v); }, get: async k => kv.get(k) ?? null } });
  return { db, env };
}
/** A search row with n map searches (cells). Cells at a negative latitude find nothing in the stand-in scraper. */
function addSearch(db, { id = 1, cells = 4, status = 'queued', form = 'any', depth = 0, limit = 0, created = Date.now(), started = null, emptyCells = [] } = {}) {
  const list = Array.from({ length: cells }, (_, i) => [emptyCells.includes(i) ? -10 - i : 30 + i, -97, 1000, 15, 0, 'US']);
  const params = { terms: ['roofer'], depth, emails: false, signals: [], minReviews: 0, maxReviews: null, website: 'any', form, countries: ['US'], locationLabels: [], nCells: cells, circles: [{ lat: 30, lon: -97, r: 5, country: 'US' }] };
  db.prepare(`INSERT INTO searches (id, kind, name, params, cells, status, limit_n, total_tasks, created_at, started_at) VALUES (?, 'search', 'Roofers', ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, JSON.stringify(params), JSON.stringify(list), status, limit, cells, created, started);
}
const row = (db, id = 1) => db.prepare('SELECT * FROM searches WHERE id = ?').get(id);
const liveLeads = (db, id = 1) => db.prepare('SELECT COUNT(*) n FROM leads WHERE search_id = ? AND deleted = 0').get(id).n;
const place = (i, cell = 0) => ({ place_id: `pl_${cell}_${i}`, name: `Biz ${cell} ${i}`, address: '1 Main St, Austin, TX 78701', website: `https://biz-${cell}-${i}.example`, reviews: 5 });
/** Call the runner API the way runner/run.mjs does. */
async function runner(env, method, path, body) {
  const res = await worker.fetch(new Request('https://app.test' + path, { method, headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil() {} });
  return { status: res.status, body: await res.json() };
}

test('start: the runner marks the search running and its map searches add leads', async () => {
  const { db, env } = setup();
  addSearch(db);
  assert.deepEqual((await runner(env, 'POST', '/api/runner/jobs/1/start', { run_url: 'https://github.com/o/r/actions/runs/1' })).body, { proceed: true });
  assert.equal(row(db).status, 'running');
  const r = await runner(env, 'POST', '/api/runner/jobs/1/cell', { cell: 0, places: [place(1), place(2)] });
  assert.equal(r.body.new, 2); assert.equal(r.body.stop, false);
  assert.equal(liveLeads(db), 2);
  assert.equal(row(db).done_tasks, 1);
});

test('a map search that finds nothing is counted as done, adds nothing and does not stop the search', async () => {
  const { db, env } = setup();
  addSearch(db, { status: 'running' });
  const r = await runner(env, 'POST', '/api/runner/jobs/1/cell', { cell: 2, places: [] });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.new, r.body.stop], [0, false]);
  const s = row(db);
  assert.deepEqual([s.status, s.done_tasks, s.new_count, s.found], ['running', 1, 0, 0]);
  // The same map search posted again (a resumed run) isn't counted twice.
  await runner(env, 'POST', '/api/runner/jobs/1/cell', { cell: 2, places: [] });
  assert.equal(row(db).done_tasks, 1);
});

test('cancel: what the runner was already sending is kept, and it is told to stop', async () => {
  const { db, env } = setup();
  addSearch(db, { status: 'running' });
  await cancelSearch(env, 1);
  assert.equal(row(db).status, 'cancelled');
  const r = await runner(env, 'POST', '/api/runner/jobs/1/cell', { cell: 0, places: [place(1)] });
  assert.equal(r.body.stop, true);
  assert.equal(liveLeads(db), 1, 'leads found so far are kept');
  const f = await runner(env, 'POST', '/api/runner/jobs/1/finish', {});
  assert.equal(f.body.status, 'cancelled');
});

test('resume while the old run is still going: its results are refused and nothing changes under "Starting"', async () => {
  const { db, env } = setup();
  addSearch(db, { status: 'running', form: 'form', depth: 2, started: Date.now() - 30 * MIN });
  await runner(env, 'POST', '/api/runner/jobs/1/cell', { cell: 0, places: [place(1), place(2)] });
  await cancelSearch(env, 1);
  await retrySearch(env, 1);
  const before = row(db);
  assert.equal(before.status, 'queued');
  // The old run posts another map search and a batch of website checks: refused, told to stop, nothing written.
  const c = await runner(env, 'POST', '/api/runner/jobs/1/cell', { cell: 1, places: [place(1, 1)] });
  assert.deepEqual([c.body.stop, c.body.refused], [true, true]);
  const ids = db.prepare('SELECT id FROM leads ORDER BY id').all().map(r => r.id);
  const k = await runner(env, 'POST', '/api/runner/jobs/1/checks', { results: ids.map(id => ({ id, site: 0, form: 0 })) });
  assert.deepEqual([k.body.stop, k.body.refused], [true, true]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM leads WHERE checked_at IS NOT NULL').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM leads').get().n, 2);
  const h = await runner(env, 'POST', '/api/runner/jobs/1/heartbeat');
  assert.equal(h.body.status, 'queued', 'the old run learns it is no longer its search');
  // Its finish doesn't end the resumed search, wipe its map searches or hide its unchecked leads.
  const f = await runner(env, 'POST', '/api/runner/jobs/1/finish', {});
  assert.equal(f.body.superseded, true);
  const after = row(db);
  assert.deepEqual([after.status, after.cells, after.done_bits, after.done_tasks, after.new_count], [before.status, before.cells, before.done_bits, before.done_tasks, before.new_count]);
  assert.equal(liveLeads(db), 2);
  // The new run starts, sees the map search already done, and carries on from there.
  assert.equal((await runner(env, 'POST', '/api/runner/jobs/1/start', {})).body.proceed, true);
  assert.equal(row(db).status, 'running');
  const job = (await runner(env, 'GET', '/api/runner/jobs/1')).body;
  assert.ok(job.done_bits && Buffer.from(job.done_bits.replace(/-/g, '+').replace(/_/g, '/'), 'base64')[0] & 1, 'map search 0 stays done');
  const pend = (await runner(env, 'GET', '/api/runner/jobs/1/pending-checks')).body;
  assert.equal(pend.leads.length, 2, 'the unchecked leads are checked by the new run');
  const c2 = await runner(env, 'POST', '/api/runner/jobs/1/cell', { cell: 1, places: [place(1, 1)] });
  assert.equal(c2.body.new, 1);
});

test('resume brings back the candidates a form-filter search hid unchecked when it stopped', async () => {
  const { db, env } = setup();
  addSearch(db, { status: 'running', form: 'form', depth: 2 });
  await runner(env, 'POST', '/api/runner/jobs/1/cell', { cell: 0, places: [place(1), place(2), place(3)] });
  const [a] = db.prepare('SELECT id FROM leads ORDER BY id').all().map(r => r.id);
  await runner(env, 'POST', '/api/runner/jobs/1/checks', { results: [{ id: a, site: 0, form: 0 }] });
  await cancelSearch(env, 1);
  await runner(env, 'POST', '/api/runner/jobs/1/finish', {});   // the old run ends normally: hides the two it hadn't checked
  assert.equal(liveLeads(db), 1);
  // A lead you deleted yourself (no website kept) stays deleted.
  db.prepare("INSERT INTO leads (seq, place_id, name, search_id, deleted, website, created_at, updated_at) VALUES (1, 'gone', 'Gone', 1, 1, NULL, 1, 1)").run();
  await retrySearch(env, 1);
  assert.equal(liveLeads(db), 3);
  assert.equal(db.prepare("SELECT deleted FROM leads WHERE place_id = 'gone'").get().deleted, 1);
  await runner(env, 'POST', '/api/runner/jobs/1/start', {});
  assert.equal((await runner(env, 'GET', '/api/runner/jobs/1/pending-checks')).body.leads.length, 2);
});

test('retry rules: a just-resumed search is not "not responding", even if it first started long ago', async () => {
  const { db, env } = setup();
  addSearch(db, { status: 'cancelled', started: Date.now() - 120 * MIN, created: Date.now() - 125 * MIN });
  await retrySearch(env, 1);
  assert.ok(Date.now() - lastSign(row(db)) < MIN);
  await assert.rejects(retrySearch(env, 1), /still running/);
  // Queued for more than 5 minutes (GitHub never started it): Retry is allowed.
  db.prepare('UPDATE searches SET created_at = ? WHERE id = 1').run(Date.now() - 6 * MIN);
  await retrySearch(env, 1);
  // Running with a fresh heartbeat: refused; silent for 6 minutes: allowed.
  db.prepare("UPDATE searches SET status = 'running', heartbeat_at = ? WHERE id = 1").run(Date.now());
  await assert.rejects(retrySearch(env, 1), /still running/);
  db.prepare('UPDATE searches SET heartbeat_at = ? WHERE id = 1').run(Date.now() - 6 * MIN);
  await retrySearch(env, 1);
  assert.equal(row(db).status, 'queued');
});

test('resume stops the earlier GitHub run of the same search, and only one of this repository', async () => {
  const { db, env } = setup();
  Object.assign(env, { GH_TOKEN: 't', GH_REPO: 'tbm777/leadshunter-app', DEV_NO_DISPATCH: '1' });
  const calls = [], real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push([String(url), init && init.method]); return new Response(null, { status: 202 }); };
  try {
    addSearch(db, { id: 1, status: 'cancelled' });
    db.prepare("UPDATE searches SET run_url = 'https://github.com/tbm777/leadshunter-app/actions/runs/555' WHERE id = 1").run();
    await retrySearch(env, 1);
    assert.deepEqual(calls, [['https://api.github.com/repos/tbm777/leadshunter-app/actions/runs/555/cancel', 'POST']]);
    addSearch(db, { id: 2, status: 'failed' });
    db.prepare("UPDATE searches SET run_url = 'https://github.com/someone/else/actions/runs/9' WHERE id = 2").run();
    await retrySearch(env, 2);
    assert.equal(calls.length, 1, 'a run of another repository is never touched');
  } finally { globalThis.fetch = real; }
});

/* ------------------------------------------------------------ end to end: the real runner against the real Worker */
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
    env: { ...process.env, LH_API: api, RUNNER_SECRET: SECRET, JOB_ID: '1', GMAPS_BIN: join(ROOT, 'tests', 'helpers', 'fake-gosom.mjs'), RUN_URL: '', MAP_CONCURRENCY: '2', HEARTBEAT_MS: "300", MAP_GAP_MS: "0", ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = ''; child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { out += d; });
  const done = new Promise(r => child.on('close', code => r({ code, out })));
  return { child, done, log: () => out };
}
const until = async (fn, ms = 15000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('timed out'); await new Promise(r => setTimeout(r, 25)); } };

test('end to end: a search with some empty map searches runs to Done', async () => {
  const { db, env } = setup();
  addSearch(db, { cells: 6, emptyCells: [1, 4] });
  const { srv, api } = await serve(env);
  try {
    const { done } = runRunner(api, { FAKE_GOSOM_MS: '20' });
    const r = await done;
    assert.equal(r.code, 0, r.out);
    const s = row(db);
    assert.deepEqual([s.status, s.done_tasks, s.new_count], ['done', 6, 12]);
    assert.equal(liveLeads(db), 12);
  } finally { srv.close(); }
});

test('end to end: cancel, then resume while the old run is still busy: it stops, adds nothing while queued, and the new run finishes the search', async () => {
  const { db, env } = setup();
  addSearch(db, { cells: 12 });
  const { srv, api } = await serve(env);
  try {
    const first = runRunner(api, { FAKE_GOSOM_MS: '150' });
    await until(() => row(db).status === 'running' && row(db).done_tasks >= 2);
    await cancelSearch(env, 1);
    await retrySearch(env, 1);            // pressed straight after Cancel, before the old run noticed
    const leadsAtResume = db.prepare('SELECT COUNT(*) n FROM leads').get().n, tasksAtResume = row(db).done_tasks;
    const r1 = await first.done;
    assert.equal(r1.code, 0, r1.out);
    assert.match(r1.out, /resumed/);
    // While the search said "Starting" (queued), nothing was added and it wasn't ended by the old run.
    const mid = row(db);
    assert.equal(mid.status, 'queued');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM leads').get().n, leadsAtResume);
    assert.equal(mid.done_tasks, tasksAtResume);
    // The new run (GitHub starts it once the old one has ended) picks up where it stopped and finishes.
    const r2 = await runRunner(api, { FAKE_GOSOM_MS: '20' }).done;
    assert.equal(r2.code, 0, r2.out);
    const s = row(db);
    assert.deepEqual([s.status, s.done_tasks, s.new_count], ['done', 12, 36]);
    assert.equal(liveLeads(db), 36);
  } finally { srv.close(); }
});

test('end to end: cancel stops the runner quickly and keeps the leads found so far', async () => {
  const { db, env } = setup();
  addSearch(db, { cells: 40 });
  const { srv, api } = await serve(env);
  try {
    const run = runRunner(api, { FAKE_GOSOM_MS: '150' });
    await until(() => row(db).done_tasks >= 2);
    await cancelSearch(env, 1);
    const t = Date.now();
    const r = await run.done;
    assert.equal(r.code, 0, r.out);
    assert.ok(Date.now() - t < 5000, 'stopped within a few seconds');
    const s = row(db);
    assert.equal(s.status, 'cancelled');
    assert.ok(s.done_tasks < 40 && liveLeads(db) === s.new_count && s.new_count > 0);
  } finally { srv.close(); }
});
