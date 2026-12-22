// The runner's pace: map searches end as soon as gosom has answered, failed ones are asked again, starts are spaced out,
// and the snapshot is updated from what changed instead of reading every lead again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { d1 } from './helpers/d1.mjs';
import worker from '../src/worker.js';
import { settleJobs } from '../src/outreach.js';
import { Pacer, browserSlotsFor, gosomState } from '../runner/lib/pace.mjs';
import { runLanes } from '../runner/lib/spread.mjs';
import { requestKind, sendMarks } from '../runner/forms/requests.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..'), SECRET = 's';
async function world(cells) {
  const { db, env } = d1(), kv = new Map(), calls = [];
  Object.assign(env, { RUNNER_SECRET: SECRET, KV: {
    put: async (k, v, o) => { kv.set(k, { v: v instanceof ReadableStream ? new Uint8Array(await new Response(v).arrayBuffer()) : v, m: o?.metadata }); },
    get: async k => kv.get(k)?.v ?? null,
    getWithMetadata: async k => (kv.has(k) ? { value: new Response(kv.get(k).v).body, metadata: kv.get(k).m } : { value: null }) } });
  const add = (id, cs) => db.prepare(`INSERT INTO searches (id, kind, name, params, cells, status, total_tasks, created_at) VALUES (?, 'search', 'x', ?, ?, 'queued', ?, ?)`)
    .run(id, JSON.stringify({ terms: ['roofer'], depth: 0, website: 'any', form: 'any', countries: ['US'], nCells: cs.length }), JSON.stringify(cs), cs.length, Date.now());
  const srv = createServer(async (q, r) => { const b = []; for await (const c of q) b.push(c); calls.push(q.url);
    const w = await worker.fetch(new Request('http://127.0.0.1' + q.url, { method: q.method, headers: q.headers, body: q.method === 'GET' ? undefined : Buffer.concat(b) }), env, { waitUntil() {} });
    r.writeHead(w.status, Object.fromEntries(w.headers)); r.end(Buffer.from(await w.arrayBuffer())); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const run = (id, extra = {}) => new Promise(res => { let out = ''; const c = spawn(process.execPath, [join(ROOT, 'runner/run.mjs')], { env: { ...process.env, LH_API: `http://127.0.0.1:${srv.address().port}`, RUNNER_SECRET: SECRET, JOB_ID: String(id), GMAPS_BIN: join(ROOT, 'tests/helpers/fake-gosom.mjs'), MAP_GAP_MS: '0', FAKE_GOSOM_MS: '5', FAKE_GOSOM_N: '3', ...extra } });
    c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; }); c.on('close', code => res({ code, out })); });
  const snap = () => ({ ...JSON.parse(gunzipSync(kv.get('snapshot').v).toString()), meta: kv.get('snapshot').m });
  if (cells) add(1, cells);
  return { db, env, add, run, snap, calls, close: () => srv.close() };
}
const cell = i => [30 + i, -97, 1000, 15, 0, 'US'];

test('a map search ends once its answer is written, without waiting for gosom to notice', async () => {
  const w = await world([cell(0), cell(1), [-5, 10, 1000, 15, 0, 'US']]);
  const t = Date.now(), r = await w.run(1, { FAKE_GOSOM_LINGER_MS: '20000' });
  w.close();
  assert.equal(r.code, 0, r.out);
  assert.ok(Date.now() - t < 10000, 'did not wait for gosom to exit');
  assert.deepEqual({ ...w.db.prepare('SELECT status, done_tasks, new_count FROM searches WHERE id = 1').get() }, { status: 'done', done_tasks: 3, new_count: 6 });
});

test('a failed map search is asked again: its area never counts as empty', async () => {
  const w = await world([cell(0)]);
  const f = join(tmpdir(), `lh-fail-${process.pid}`); writeFileSync(f, '1');
  const r = await w.run(1, { FAKE_GOSOM_FAIL_FILE: f, BLOCK_WAIT_MS: '50' });
  w.close();
  assert.equal(r.code, 0, r.out);
  assert.equal(w.db.prepare('SELECT new_count FROM searches WHERE id = 1').get().new_count, 3);
});

test('the snapshot is updated from the changes: new leads in, deleted leads out, no full read', async () => {
  const w = await world([cell(0)]);
  await w.run(1);
  assert.equal(w.snap().rows.length, 3);
  const gone = w.db.prepare('SELECT id FROM leads ORDER BY id').get().id;
  w.db.prepare("UPDATE meta SET v = CAST(v AS INTEGER) + 1 WHERE k = 'seq'").run();
  w.db.prepare("UPDATE leads SET deleted = 1, seq = (SELECT CAST(v AS INTEGER) FROM meta WHERE k = 'seq') WHERE id = ?").run(gone);
  w.add(2, [cell(5)]); w.calls.length = 0;
  const r = await w.run(2);
  w.close();
  assert.match(r.out, /changes read/);
  assert.ok(!w.calls.some(u => u.includes('/export')), 'no full export');
  const s = w.snap(), live = w.db.prepare('SELECT id, seq FROM leads WHERE deleted = 0 ORDER BY id').all();
  assert.deepEqual(s.rows.map(x => [x[0], x[1]]), live.map(x => [x.id, x.seq]));
  assert.equal(s.seq, Math.max(...w.db.prepare('SELECT seq FROM leads').all().map(x => x.seq)));
});

test('starts are spaced out, and further apart after Google pushes back', async () => {
  const p = new Pacer(30), t = Date.now();
  await Promise.all([p.turn(), p.turn(), p.turn(), p.turn()]);
  assert.ok(Date.now() - t >= 85);
  const q = new Pacer(350); q.slowDown(); assert.equal(q.gap, 1050); q.slowDown(); q.slowDown(); assert.equal(q.gap, 2800);
});

test('browser checks: three per core, half while the machine is overloaded', () => {
  assert.equal(browserSlotsFor(4, 2), 12); assert.equal(browserSlotsFor(4, 11), 6); assert.equal(browserSlotsFor(2, 9), 4); assert.equal(browserSlotsFor(64, 0), 16); assert.equal(browserSlotsFor(4, 99, 7), 7);
});

test('gosom output: a half-written line is not an answer, an empty area is', () => {
  assert.equal(gosomState('[{"title":"A"', ''), 'running'); assert.equal(gosomState('null\n', ''), 'done'); assert.equal(gosomState('[{"title":"A"}]\n', ''), 'done');
  assert.equal(gosomState('', '{"level":"error","message":"error while processing job"}'), 'failed');
});

test('only the request carrying the form decides a send', () => {
  const marks = sendMarks({ email: 'jo@acme.com', message: 'Hi there,\n\nA quick question about "calls".' });
  const k = (url, body, type = 'fetch') => requestKind({ url, body, type }, marks);
  assert.equal(k('https://x.com/_api/wix-forms/v1/submit', JSON.stringify({ a: 'jo@acme.com' })), 'form');
  assert.equal(k('https://x.com/send', 'm=' + encodeURIComponent('Hi there,\n\nA quick question about "calls".').replace(/%20/g, '+')), 'form');
  assert.equal(k('https://x.com/send', JSON.stringify({ m: 'Hi there,\n\nA quick question about "calls".' })), 'form');
  assert.equal(k('https://frog.wix.com/bolt', JSON.stringify({ email: 'jo@acme.com' })), 'noise');
  assert.equal(k('https://forms.hubspot.com/collected-forms/v1', 'jo@acme.com'), 'noise');
  assert.equal(k('https://x.com/_api/token', '{"v":1}'), 'other');
  assert.equal(k('https://x.com/send', null), 'unknown');
  assert.equal(k('https://x.com/send', null, 'document'), 'form');
});

test('forms left by an ended run are settled through the small in-flight index', async () => {
  const { db, env } = d1();
  db.prepare("INSERT INTO searches (id, kind, name, params, cells, status, created_at) VALUES (50, 'outreach', 'x', '{}', '[]', 'failed', 1)").run();
  const lead = +db.prepare("INSERT INTO leads (seq, place_id, name, created_at, updated_at) VALUES (900001, 'zz', 'Z', 1, 1)").run().lastInsertRowid;
  const o = +db.prepare("INSERT INTO outreach (campaign_id, lead_id, status, job_id, created_at, updated_at) VALUES (77, ?, 'sending', 50, 1, 1)").run(lead).lastInsertRowid;
  await settleJobs(env);
  assert.equal(db.prepare('SELECT status FROM outreach WHERE id = ?').get(o).status, 'queued');
});

test('spread sending: every form gets one slot, and the run ends with its last form', async () => {
  for (const n of [1, 3, 8, 25]) {
    const list = Array.from({ length: n }, (_, i) => i), done = [], gap = 400 / n, t = Date.now();
    let last = 0;
    await runLanes(list, { lanes: 8, gap, rand: () => 0.5, tick: 5, work: async i => { done.push(i); last = Date.now(); } });
    assert.deepEqual(done.sort((a, b) => a - b), Array.from({ length: n }, (_, i) => i));
    assert.ok(Date.now() - last < 40, `${n} forms: ended ${Date.now() - last} ms after the last one`);   // it used to wait up to 7 more gaps
    assert.ok(Date.now() - t < 400 + 150);
  }
});
test('spread sending: a stopped run starts nothing more', async () => {
  let stop = false; const done = [];
  await runLanes([1, 2, 3, 4, 5, 6], { lanes: 3, gap: 30, rand: () => 0.5, tick: 5, halted: () => stop, work: async i => { done.push(i); if (i === 2) stop = true; } });
  assert.deepEqual(done, [1, 2]);
});
