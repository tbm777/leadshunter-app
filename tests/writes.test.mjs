// Guards against campaign edits rewriting every lead in the campaign (Cloudflare's free plan limits rows written per day).
// A fake database records the SQL each call runs. For real numbers on the same engine as Cloudflare, run
// `node scripts/d1-writes.mjs`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { saveCampaign, saveVariants, addLeads } from '../src/outreach.js';

const CAMPAIGN = { id: 1, name: 'Manual test', sender_id: 7, subject: 'Hello', message: 'Hi there, a quick idea for your website.', file_template: 'bat-marketing',
  mode: 'manual', daily_limit: 100, window_start: 8, window_end: 18, weekdays: '12345', status: 'draft', msg_version: 1, start_at: null };

function fakeEnv(rows = {}) {
  const sql = [];
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a),
    first: async () => { sql.push(q); if (/FROM campaigns WHERE id/.test(q)) return { ...CAMPAIGN }; if (/FROM senders WHERE id/.test(q)) return { id: 7 }; if (/RETURNING CAST/.test(q)) return { v: 100 + (args[0] || 0) }; return null; },
    all: async () => {
      sql.push(q);
      for (const [k, v] of Object.entries(rows)) if (q.includes(k)) return { results: v };
      if (/^SELECT \* FROM campaigns WHERE id/.test(q)) return { results: [{ ...CAMPAIGN }] };
      if (/^SELECT COUNT\(\*\) AS n/.test(q)) return { results: [{ n: 0 }] };
      return { results: [] };
    },
    run: async () => { sql.push(q); return { meta: { changes: 0 } }; },
    raw: async () => { sql.push(q); return []; },
  });
  return { sql, env: { DB: { prepare: q => stmt(q), batch: async ss => Promise.all(ss.map(s => s.all())) } } };
}
const outreachWrites = sql => sql.filter(q => /^\s*UPDATE outreach/.test(q));

test('editing the message or settings writes no outreach rows', async () => {
  for (const patch of [{ message: 'Hi there, a quick idea for your website. Edited.' }, { subject: 'New subject' }, { name: 'Renamed' }, { weekdays: '123456' }]) {
    const { sql, env } = fakeEnv();
    await saveCampaign(env, patch, 1);
    assert.deepEqual(outreachWrites(sql), [], `saving ${JSON.stringify(patch)} should not touch the campaign's leads`);
  }
});

test('changing the sender only rewrites rows whose sender or variant changes', async () => {
  const { sql, env } = fakeEnv();
  await saveCampaign(env, { sender_id: 8 }, 1);
  const w = outreachWrites(sql);
  assert.equal(w.length, 2);
  assert.match(w[0], /AND variant IS NOT /);
  assert.match(w[1], /AND sender_id IS NOT /);
});

test('saving variants only rewrites rows that change', async () => {
  const { sql, env } = fakeEnv();
  await saveVariants(env, 1, { variants: [{ subject: 'B', message: 'A second version of the message to test.', sender_id: null }] });
  for (const q of outreachWrites(sql)) assert.match(q, /IS NOT /);
});

test('new campaign leads start with the campaign sender', async () => {
  const leads = [1, 2, 3].map(id => ({ id, status: 0, website: `https://b${id}.example.com/`, site_status: 0, form_status: 0, form_url: null, deleted: 0 }));
  const { sql, env } = fakeEnv({ 'FROM leads WHERE id IN': leads });
  await addLeads(env, 1, { ids: [1, 2, 3] });
  const inserts = sql.filter(q => /INSERT OR IGNORE INTO outreach/.test(q));
  assert.equal(inserts.length, 3);
  for (const q of inserts) assert.match(q, /sender_id/);
  for (const q of outreachWrites(sql)) assert.match(q, /IS NOT /);
});
