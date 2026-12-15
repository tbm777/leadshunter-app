// Resetting the Engine scorecard: runs and test results from before the reset are ignored, later ones count.
import test from 'node:test';
import assert from 'node:assert/strict';
import { d1 } from './helpers/d1.mjs';
import { scorecard } from '../src/scorecard.js';

test('after a reset the scorecard counts only newer runs and test results', async () => {
  const { db, env } = d1();
  assert.ok(db.prepare("SELECT v FROM meta WHERE k = 'score_from'").get(), 'the reset migration sets score_from');
  db.prepare("DELETE FROM meta WHERE k = 'score_from'").run();
  const now = Date.now(), day = 864e5;
  const run = (id, at, items) => db.prepare("INSERT INTO job_metrics (job_id, kind, mode, campaign_id, started_at, finished_at, status, data) VALUES (?, 'outreach', 'send', 1, ?, ?, 'done', ?)")
    .run(id, at - 60000, at, JSON.stringify({ items, wall_ms: 60000, raw: { total: [100] } }));
  run(1, now - 3 * day, 40);
  db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('score:false_sent', ?)").run(JSON.stringify({ pct: 0, n: 51, at: new Date(now - 3 * day).toISOString().slice(0, 10) }));
  let s = await scorecard(env, 7);
  assert.equal(s.detail.forms, 40); assert.equal(s.lines.find(l => l.id === 'false_sent').value, 0); assert.equal(s.from, null);
  db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('score_from', ?)").run(String(now - day));
  s = await scorecard(env, 7);
  assert.equal(s.detail.forms, 0); assert.equal(s.detail.outreach_jobs, 0);
  assert.equal(s.lines.find(l => l.id === 'false_sent').value, null);
  assert.equal(s.from, now - day);
  run(2, now - 1000, 7);
  s = await scorecard(env, 7);
  assert.equal(s.detail.forms, 7);
});
