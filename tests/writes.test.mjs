// Guards against campaign edits rewriting every lead in the campaign (Cloudflare's free plan limits rows written per day).
// A fake database records the SQL each call runs. For real numbers on the same engine as Cloudflare, run
// `node scripts/d1-writes.mjs`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { saveCampaign, saveVariants, addLeads } from '../src/outreach.js';

const CAMPAIGN = { id: 1, name: 'Manual test', sender_id: 7, subject: 'Hello', message: 'Hi there, a quick idea for your website.', file_template: 'bat-marketing',
  mode: 'manual', daily_limit: 100, window_start: 8, window_end: 18, weekdays: '12345', status: 'draft', msg_version: 1, start_at: null };

function fakeEnv(rows = {}) {
  const sql = [], calls = [];
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a),
    first: async () => { sql.push(q); calls.push({ q, args }); if (/FROM campaigns WHERE id/.test(q)) return { ...CAMPAIGN }; if (/FROM senders WHERE id/.test(q)) return { id: 7 }; if (/RETURNING CAST/.test(q)) return { v: 100 + (args[0] || 0) }; if (/INSERT INTO campaign_batches/.test(q)) return { id: 5 }; return null; },
    all: async () => {
      sql.push(q); calls.push({ q, args });
      for (const [k, v] of Object.entries(rows)) if (q.includes(k)) return { results: v };
      if (/^SELECT \* FROM campaigns WHERE id/.test(q)) return { results: [{ ...CAMPAIGN }] };
      if (/^SELECT COUNT\(\*\) AS n/.test(q)) return { results: [{ n: 0 }] };
      return { results: [] };
    },
    run: async () => { sql.push(q); calls.push({ q, args }); return { meta: { changes: 0 } }; },
    raw: async () => { sql.push(q); return []; },
  });
  return { sql, calls, env: { DB: { prepare: q => stmt(q), batch: async ss => Promise.all(ss.map(s => s.all())) } } };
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
  assert.match(w[1], /AND NOT COALESCE\(.*sender_id IN \(/);   // only rows not already going out as one of the profiles
});

test('saving variants only rewrites rows that change', async () => {
  const { sql, env } = fakeEnv();
  await saveVariants(env, 1, { variants: [{ subject: 'B', message: 'A second version of the message to test.', sender_id: null }] });
  for (const q of outreachWrites(sql)) assert.match(q, /IS NOT |AND NOT COALESCE\(/);
});

test('new campaign leads start with the campaign sender', async () => {
  const leads = [1, 2, 3].map(id => ({ id, status: 0, website: `https://b${id}.example.com/`, site_status: 0, form_status: 0, form_url: null, deleted: 0 }));
  const { sql, env } = fakeEnv({ 'FROM leads WHERE id IN': leads });
  await addLeads(env, 1, { ids: [1, 2, 3] });
  const inserts = sql.filter(q => /INSERT OR IGNORE INTO outreach/.test(q));
  assert.equal(inserts.length, 3);
  for (const q of inserts) assert.match(q, /sender_id/);
  for (const q of outreachWrites(sql)) assert.match(q, /IS NOT |AND NOT COALESCE\(/);
});

test('sites the robot cannot send to go to Manual with their reason, once per lead; do not contact stays out', async () => {
  const base = { status: 0, site_status: 0, form_status: 0, form_url: null, deleted: 0 };
  const leads = [
    { ...base, id: 1, website: 'https://a.example.com/', form_status: 2 },            // no contact form found
    { ...base, id: 2, website: 'https://www.yelp.com/biz/b' },                         // directory page
    { ...base, id: 3, website: 'https://c.example.com/', form_status: 1 },            // real CAPTCHA
    { ...base, id: 4, website: 'https://d.example.com/', status: 3 },                 // do not contact
  ];
  const { calls, env } = fakeEnv({ 'FROM leads WHERE id IN': leads });
  await addLeads(env, 1, { ids: [1, 2, 3, 4] });
  const inserts = calls.filter(c => /INSERT OR IGNORE INTO outreach/.test(c.q));
  assert.deepEqual(inserts.map(c => [c.args[1], c.args[2]]), [[1, 'no-contact-form'], [2, 'directory-page'], [3, 'captcha']]);
  for (const c of calls.filter(c => /^\s*UPDATE outreach/.test(c.q))) assert.match(c.q, /IS NOT |AND NOT COALESCE\(/);   // only rows that change
});

test('rows claimed and removed are counted with RETURNING, not meta.changes (it also counts the outreach_counts trigger writes)', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/outreach.js', import.meta.url), 'utf8').split('\n').map(l => l.replace(/\/\/.*$/, '')).join('\n');
  assert.equal(/\.meta\.changes/.test(src), false);
});
