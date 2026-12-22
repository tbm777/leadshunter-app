import test from 'node:test';
import assert from 'node:assert/strict';
import { d1 } from './helpers/d1.mjs';
import { resumeStopped } from '../src/worker.js';

test('a search whose machine stopped resumes by itself, twice at most; yours to decide otherwise', async () => {
  const { db, env } = d1(), t = Date.now(), M = 6e4;
  const add = (id, status, error, ago) => db.prepare("INSERT INTO searches (id, name, params, kind, status, error, created_at, finished_at) VALUES (?, 'x', '{\"terms\":[\"a\"]}', 'search', ?, ?, ?, ?)").run(id, status, error, t - 200 * M, t - ago * M);
  const st = id => db.prepare('SELECT status FROM searches WHERE id = ?').get(id).status;
  add(1, 'failed', 'The runner stopped responding. Nothing was lost; press Retry to continue where it stopped.', 5);
  add(2, 'cancelled', null, 5); add(3, 'failed', 'GitHub rejected GH_TOKEN as invalid', 5);
  add(4, 'failed', 'Google is limiting requests right now.', 20); add(5, 'failed', 'Google is limiting requests right now.', 65);
  await resumeStopped(env, t);
  assert.deepEqual([1, 2, 3, 4, 5].map(st), ['queued', 'cancelled', 'failed', 'failed', 'queued']);
  const again = () => db.prepare("UPDATE searches SET status = 'failed', error = 'The runner stopped responding.', finished_at = ? WHERE id = 1").run(t);
  again(); await resumeStopped(env, t); assert.equal(st(1), 'queued');
  again(); await resumeStopped(env, t); assert.equal(st(1), 'failed');   // third time: something is wrong, so it waits for you
  assert.deepEqual(JSON.parse(db.prepare('SELECT params FROM searches WHERE id = 1').get().params), { terms: ['a'], auto_resumed: 2 });
});
