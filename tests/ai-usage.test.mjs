// Workers AI on the Usage page: Cloudflare's own Neuron count, plus one tally row the name cleaner keeps per UTC day.
import test from 'node:test';
import assert from 'node:assert/strict';
import { d1 } from './helpers/d1.mjs';
import { fillNames } from '../src/outreach.js';
import { usage } from '../src/worker.js';

const fakeAI = (answer) => ({ run: async (_m, input) => { const list = JSON.parse(input.messages[1].content); return { response: JSON.stringify(list.map(x => ({ i: x.i, name: answer(x.name) }))) }; } });
const tally = db => JSON.parse(db.prepare("SELECT v FROM meta WHERE k = 'names:today'").get()?.v || 'null');

function withLeads(n) {
  const { db, env } = d1(); const t = Date.now();
  db.exec("DELETE FROM leads; INSERT OR REPLACE INTO meta (k, v) VALUES ('seq', '100');");
  const add = db.prepare('INSERT INTO leads (id, seq, place_id, name, status, deleted, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0, ?, ?)');
  for (let i = 1; i <= n; i++) add.run(i, i, 'p' + i, `Biz ${i} Plumbing, Drains & More`, t, t);
  const rows = () => db.prepare('SELECT id, name, city, region, website, short_name FROM leads WHERE short_name IS NULL').all();
  return { db, env, rows };
}

test('the name cleaner keeps one tally row per day: AI, rules and tries when the model was down', async () => {
  const { db, env, rows } = withLeads(6);
  // 4 answered well, 0 rejected
  assert.equal(await fillNames({ ...env, AI: fakeAI(n => n.split(',')[0]) }, rows().slice(0, 4)), 4);
  const day = new Date().toISOString().slice(0, 10);
  assert.deepEqual({ ...tally(db), wait_at: undefined }, { day, ai: 4, rules: 0, wait: 0, wait_at: undefined, err: null });
  // the model makes a name up: the rules' version is saved and counted as rules
  assert.equal(await fillNames({ ...env, AI: fakeAI(() => 'Invented Name') }, rows().slice(0, 1)), 1);
  assert.equal(tally(db).rules, 1); assert.equal(tally(db).ai, 4);
  // the model is down (allowance used up): nothing saved, the try is counted
  assert.equal(await fillNames({ ...env, AI: { run: async () => { throw new Error('limit'); } } }, rows()), 0);
  assert.equal(tally(db).wait, 1); assert.ok(tally(db).wait_at > 0);
  assert.equal(tally(db).err, 'limit', 'the reason is kept so the Usage page can show it');
  // an error that repeats our input keeps only its first part, never a lead name
  const { whyFailed } = await import('../src/names.js');
  assert.equal(whyFailed(new Error('5007: No such model @cf/x')), '5007: No such model @cf/x');
  assert.equal(whyFailed(new Error('Bad input: "Biz 1 Plumbing" is too long')), 'Bad input:');
  assert.equal(whyFailed(new Error('AiError: 3010\n[{"name":"Biz 1"}]')), 'AiError: 3010');
  assert.equal(whyFailed(null), 'Unknown error');
  // a new UTC day starts the tally over
  db.prepare("UPDATE meta SET v = json_set(v, '$.day', '2000-01-01') WHERE k = 'names:today'").run();
  assert.equal(await fillNames({ ...env, AI: fakeAI(n => n.split(',')[0]) }, rows()), 1);
  assert.deepEqual([tally(db).day, tally(db).ai, tally(db).rules, tally(db).wait], [day, 1, 0, 0]);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM meta WHERE k LIKE 'names:%'").get().n, 1, 'one row, never one per name or per day');
});

test('the Usage API adds Neurons, calls and failures from Cloudflare, and today\'s tally', async () => {
  const { env } = withLeads(1);
  await fillNames({ ...env, AI: fakeAI(n => n.split(',')[0]) }, [{ id: 1, name: 'Biz 1 Plumbing, Drains' }]);
  const real = globalThis.fetch, asked = [];
  globalThis.fetch = async (url, init) => {
    const q = JSON.parse(init.body).query; asked.push(q);
    const rows = /aiInferenceAdaptiveGroups/.test(q)
      ? [{ count: 3, sum: { totalNeurons: 512.4, totalInputTokens: 6000, totalOutputTokens: 1800 }, dimensions: { modelId: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', errorCode: 0 } },
         { count: 1, sum: { totalNeurons: 0, totalInputTokens: 0, totalOutputTokens: 0 }, dimensions: { modelId: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', errorCode: 3036 } }]
      : [];
    return new Response(JSON.stringify({ data: { viewer: { accounts: [{ rows }] } } }), { status: 200 });
  };
  try {
    const u = await (await usage({ ...env, CF_ANALYTICS_TOKEN: 't', CF_ACCOUNT_ID: 'acc' })).json();
    assert.equal(Math.round(u.cloudflare.aiNeurons), 512); assert.equal(u.cloudflare.aiCalls, 4); assert.equal(u.cloudflare.aiFailed, 1);
    assert.equal(u.limits.aiNeurons, 10000);
    assert.equal(u.names.ai, 1);
    assert.equal(asked.filter(q => /aiInferenceAdaptiveGroups/.test(q)).length, 1, 'one extra analytics query per page load');
  } finally { globalThis.fetch = real; }
});
