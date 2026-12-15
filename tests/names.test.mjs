// Business name cleaning with Workers AI: the model may only remove words, everything else falls back to the rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { acceptName, cleanNames } from '../src/names.js';
import { fillNames, cleanPendingNames } from '../src/outreach.js';
import { d1 } from './helpers/d1.mjs';
import { cleanCompanyName, personalize } from '../public/shared/personalize.js';

test('acceptName keeps answers that only remove words', () => {
  assert.equal(acceptName('Anytime Plumbing 365', 'Anytime Plumbing 365, Drain Cleaning & Repair'), 'Anytime Plumbing 365');
  assert.equal(acceptName('The Waterboy Plumbing Services', 'The Waterboy Plumbing Services San Antonio'), 'The Waterboy Plumbing Services');
  assert.equal(acceptName('C&R Plumbing Services', 'C&R Plumbing Services, LLC.'), 'C&R Plumbing Services');
  assert.equal(acceptName('Roto Rooter Plumbing', 'ROTO ROOTER PLUMBING'), 'Roto Rooter Plumbing');   // case change is fine
  assert.equal(acceptName("Mike's Plumbing", "Mike's Plumbing - 24/7 Emergency Plumber Austin TX"), "Mike's Plumbing");
});
test('acceptName rejects added, changed, reordered or generic answers', () => {
  assert.equal(acceptName('Anytime Plumbing Co', 'Anytime Plumbing 365, Drain Cleaning & Repair'), null);   // added a word
  assert.equal(acceptName('Waterboy Plumbers', 'The Waterboy Plumbing Services San Antonio'), null);        // changed a word
  assert.equal(acceptName('Plumbing Waterboy', 'The Waterboy Plumbing Services'), null);                    // reordered
  assert.equal(acceptName('Plumbing Services', 'The Waterboy Plumbing Services'), null);                    // only trade words
  assert.equal(acceptName('', 'ABC Plumbing'), null);
  assert.equal(acceptName(null, 'ABC Plumbing'), null);
});
const fakeAI = (answer) => ({ run: async (_m, input) => { const list = JSON.parse(input.messages[1].content); return { response: JSON.stringify(list.map(x => ({ i: x.i, name: answer(x.name) }))) }; } });
test('cleanNames uses the model when it only removed words, the rules otherwise', async () => {
  const leads = [
    { name: 'Anytime Plumbing 365, Drain Cleaning & Repair', city: 'Irving', region: 'TX', website: 'anytimeplumbing365.com' },
    { name: 'The Waterboy Plumbing Services San Antonio', city: 'San Antonio', region: 'TX' },
  ];
  const good = await cleanNames({ AI: fakeAI(n => n.split(/,| San/)[0]) }, leads);
  assert.deepEqual(good, [{ name: 'Anytime Plumbing 365', src: 'ai' }, { name: 'The Waterboy Plumbing Services', src: 'ai' }]);
  const made = await cleanNames({ AI: fakeAI(() => 'Totally Different Name') }, leads);
  assert.deepEqual(made.map(x => x.src), ['rules', 'rules']);
  assert.equal(made[0].name, 'Anytime Plumbing 365');   // the rules' answer
  const down = await cleanNames({ AI: { run: async () => { throw new Error('down'); } } }, leads);
  assert.deepEqual(down.map(x => x.src), [null, null]);  // not saved: tried again later
  const none = await cleanNames({}, leads);
  assert.deepEqual(none.map(x => x.src), [null, null]);
});
test('fillNames saves cleaned names and the saved name wins everywhere', async () => {
  const writes = [];
  const stmt = (q, a = []) => ({ bind: (...x) => stmt(q, x), first: async () => (/RETURNING CAST/.test(q) ? { v: 10 + a[0] } : null), all: async () => { writes.push({ q, a }); return { results: [] }; } });
  const env = { DB: { prepare: q => stmt(q), batch: async ss => Promise.all(ss.map(s => s.all())) }, AI: fakeAI(n => n.split(',')[0]) };
  const rows = [{ lead_id: 5, name: 'Anytime Plumbing 365, Drain Cleaning & Repair', city: 'Irving', region: 'TX' }, { lead_id: 6, name: 'Done Already', short_name: 'Done Already' }];
  assert.equal(await fillNames(env, rows), 1);
  assert.equal(rows[0].short_name, 'Anytime Plumbing 365');
  assert.equal(writes.length, 2); assert.match(writes[0].q, /UPDATE leads SET short_name/); assert.equal(writes[0].a[4], 5);
  assert.match(writes[1].q, /'names:today'/, 'one tally row rides in the same batch');
  assert.equal(cleanCompanyName('Whatever, Long Name', { short_name: 'Saved Name' }), 'Saved Name');
  assert.equal(personalize('Hi [Company]', { name: 'X, Y', short_name: 'Saved Name' }), 'Hi Saved Name');
});
test('when the rules remove more of the same words than the model, the rules win', async () => {
  const leads = [{ name: 'Anytime Plumbing 365, Drain Cleaning & Repair', city: 'Irving', region: 'TX', website: 'anytimeplumbing365.com' }, { name: 'Brightwater Plumbing San Diego', city: 'San Diego', region: 'CA' }];
  const r = await cleanNames({ AI: fakeAI(n => n.replace(' San Diego', '')) }, leads);
  assert.deepEqual(r, [{ name: 'Anytime Plumbing 365', src: 'ai' }, { name: 'Brightwater Plumbing', src: 'ai' }]);
});
test('the scheduled name cleaner reads only leads still waiting for a name, through the leads_unnamed index', async () => {
  const { db, env } = d1();
  const t = Date.now();
  db.exec("DELETE FROM leads; INSERT OR REPLACE INTO meta (k, v) VALUES ('seq', '1000');");
  const add = db.prepare('INSERT INTO leads (id, seq, place_id, name, status, deleted, short_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (let i = 1; i <= 30; i++) add.run(i, i, 'p' + i, `Biz ${i}, Plumbing & Drains`, i === 3 ? 1 : 0, i === 27 ? 1 : 0, i <= 25 ? `Biz ${i}` : null, t, t);
  add.run(31, 31, 'p31', 'In Campaign Plumbing, Drains', 1, 0, null, t, t);
  // The query the cron really sends, planned by SQLite: it must use the small index, never scan every lead.
  const sent = [];
  const spy = { ...env, AI: fakeAI(n => n.split(',')[0]), DB: { ...env.DB, prepare: q => { sent.push(q); return env.DB.prepare(q); } } };
  assert.equal(await cleanPendingNames(spy, 3), 3);
  const q = sent.find(x => /FROM leads WHERE short_name IS NULL/.test(x));
  const plan = db.prepare('EXPLAIN QUERY PLAN ' + q).all(3).map(r => r.detail).join(' | ');
  assert.match(plan, /USING INDEX leads_unnamed/);
  assert.doesNotMatch(plan, /SCAN leads(?! USING)/);
  // Leads in a campaign first, then newest; the deleted lead is skipped.
  assert.deepEqual(db.prepare('SELECT id FROM leads WHERE short_name IS NOT NULL AND id > 25 ORDER BY id').all().map(r => r.id), [29, 30, 31]);
  assert.equal(db.prepare('SELECT short_name FROM leads WHERE id = 31').get().short_name, 'In Campaign Plumbing');
  assert.equal(await cleanPendingNames(spy), 2);   // 26 and 28
  assert.equal(await cleanPendingNames(spy), 0, 'nothing left to clean');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM leads WHERE short_name IS NULL AND deleted = 0').get().n, 0);
  assert.equal(db.prepare('SELECT short_name FROM leads WHERE id = 27').get().short_name, null, 'deleted leads are left alone');
});
