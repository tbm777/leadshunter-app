// How a send picks its leads: a fixed number of queries however many profiles and variants a campaign has, every
// variant and profile in turn, and never past a profile's room for the day.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { d1 } from './helpers/d1.mjs';
import { addLeads, runCampaign, saveCampaign, saveVariants, getCampaign, pickClaims } from '../src/outreach.js';

const rows = (db, q, ...a) => db.prepare(q).all(...a).map(r => ({ ...r }));
function setup({ profiles = 60, leads = 400, max = 40 } = {}) {
  const { db, env } = d1();
  const t = Date.now();
  db.exec("DELETE FROM senders; DELETE FROM campaigns; DELETE FROM outreach; DELETE FROM leads; INSERT OR REPLACE INTO meta (k, v) VALUES ('seq', '1000');");
  for (let id = 1; id <= profiles; id++) db.prepare("INSERT INTO senders (id, label, first_name, last_name, email, phone, daily_max, created_at) VALUES (?, ?, 'Dana', 'Lee', ?, '5551234567', ?, ?)").run(id, `P${id}`, `p${id}@example.com`, max, t);
  for (let i = 1; i <= leads; i++) db.prepare("INSERT INTO leads (id, seq, place_id, name, website, form_status, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)").run(i, i, `p${i}`, `Biz ${i}`, `https://biz${i}.example.com`, t, t);
  // Count every statement the app sends, batched ones included (Cloudflare limits queries per request).
  let queries = 0;
  const prep = env.DB.prepare, batch = env.DB.batch;
  env.DB.prepare = q => { const s = prep(q), wrap = st => ({ ...st, bind: (...a) => wrap(st.bind(...a)), first: () => (queries++, st.first()), all: () => (queries++, st.all()), run: () => (queries++, st.run()) }); return wrap(s); };
  env.DB.batch = ss => { queries += ss.length; return batch(ss); };
  return { db, env, count: () => queries, reset: () => { queries = 0; } };
}
async function bigCampaign(env, profiles) {
  const msg = 'Hi there, a quick idea for your website and the calls you get.';
  const c = (await (await saveCampaign(env, { name: 'Law firms', subject: 'Hello', message: msg, senders: Array.from({ length: profiles }, (_, i) => i + 1) })).json()).campaign;
  await saveVariants(env, c.id, { variants: ['B', 'C', 'D'].map(v => ({ subject: '', message: `${msg} Version ${v}.` })) });
  return c;
}

test('60 profiles and 4 variants: a 300-form start takes a few dozen queries, not hundreds', async () => {
  const { db, env, count, reset } = setup();
  const c = await bigCampaign(env, 60);
  await addLeads(env, c.id, { ids: Array.from({ length: 400 }, (_, i) => i + 1) });
  reset();
  await runCampaign(env, c.id, { mode: 'send', count: 300 });
  assert.ok(count() < 60, `took ${count()} queries`);
  assert.equal(rows(db, "SELECT COUNT(*) n FROM outreach WHERE status = 'sending'")[0].n, 300);
  assert.deepEqual(rows(db, "SELECT variant v, COUNT(*) n FROM outreach WHERE status = 'sending' GROUP BY 1 ORDER BY 1").map(r => r.n), [75, 75, 75, 75]);
  const per = rows(db, "SELECT sender_id, COUNT(*) n FROM outreach WHERE status = 'sending' GROUP BY 1").map(r => r.n);
  assert.equal(per.length, 60, 'every profile sends');
  assert.ok(Math.max(...per) - Math.min(...per) <= 1, 'evenly');
  assert.equal(rows(db, "SELECT COUNT(*) n FROM searches WHERE kind = 'outreach' AND to_check > 0")[0].n, 2, 'two runners share the hour it takes');
});

test('a profile out of room is skipped; its leads go out as the variant\'s other profiles', async () => {
  const { db, env } = setup({ profiles: 4, leads: 40, max: 3 });
  const c = await bigCampaign(env, 4);
  await addLeads(env, c.id, { ids: Array.from({ length: 40 }, (_, i) => i + 1) });
  await runCampaign(env, c.id, { mode: 'send' });
  assert.deepEqual(rows(db, "SELECT sender_id, COUNT(*) n FROM outreach WHERE status = 'sending' GROUP BY 1 ORDER BY 1").map(r => r.n), [3, 3, 3, 3]);
});

test('pickClaims: the profile with most room, turns on a tie, never past its room; and leads of a removed variant go out as A', () => {
  const groups = [{ variant: 'A', version: 2, sender_id: 1 }, { variant: 'A', version: 2, sender_id: 2 }, { variant: 'B', version: 1, sender_id: 3 }];
  const r = [{ id: 1, variant: 'A' }, { id: 2, variant: 'B' }, { id: 3, variant: 'A' }, { id: 4, variant: 'B' }, { id: 5, variant: 'Z' }, { id: 6, variant: 'A' }];
  const room = { 1: 2, 2: 2, 3: 1 };
  const got = pickClaims(r, groups, 10, room);
  assert.deepEqual(got.map(p => [p.id, p.variant, p.sender_id]), [[1, 'A', 1], [2, 'B', 3], [3, 'A', 2], [5, 'A', 1], [6, 'A', 2]]);
  assert.equal(got.find(p => p.id === 5).moved, true);
  assert.deepEqual(room, { 1: 0, 2: 0, 3: 0 });
});

test('a send that never got going does not block the next one or show as the current run', async () => {
  const { db, env } = setup({ profiles: 1, leads: 5 });
  const c = (await (await saveCampaign(env, { name: 'X', subject: 'Hello', message: 'Hi there, a quick idea for your website.', senders: [1] })).json()).campaign;
  await addLeads(env, c.id, { ids: [1, 2, 3, 4, 5] });
  db.prepare("INSERT INTO searches (kind, name, params, status, to_check, created_at, campaign_id) VALUES ('outreach', 'Send: X', '{}', 'queued', 0, ?, ?)").run(Date.now() - 5 * 6e4, c.id);
  const got = (await (await runCampaign(env, c.id, { mode: 'send', count: 5 })).json()).campaign;
  assert.equal(got.job.total, 5);
  assert.equal((await (await getCampaign(env, c.id)).json()).campaign.job.total, 5);
});

test('up to 26 variants, sent evenly; a removed letter is not reused for a new variant', async () => {
  const { db, env } = setup({ profiles: 3, leads: 120 });
  const msg = 'Hi there, a quick idea for your website and the calls you get.';
  const c = (await (await saveCampaign(env, { name: 'Many', subject: 'Hello', message: msg, senders: [1, 2, 3] })).json()).campaign;
  const many = n => Array.from({ length: n }, (_, i) => ({ subject: '', message: `${msg} Version ${i}.` }));
  let got = (await (await saveVariants(env, c.id, { variants: many(40) })).json()).campaign;
  assert.equal(got.variants.length, 25, 'B to Z');
  got = (await (await saveVariants(env, c.id, { variants: many(11) })).json()).campaign;
  assert.deepEqual(got.variants.map(v => v.variant).join(''), 'BCDEFGHIJKL');
  await addLeads(env, c.id, { ids: Array.from({ length: 120 }, (_, i) => i + 1) });
  await runCampaign(env, c.id, { mode: 'send', count: 120 });
  const per = rows(db, "SELECT COALESCE(variant, 'A') v, COUNT(*) n FROM outreach WHERE status = 'sending' GROUP BY 1").map(r => r.n);
  assert.equal(per.length, 12);
  assert.ok(per.every(n => n === 10), per.join(','));
  // Remove C, add one: the new variant takes M (never used here), not C, whose sends keep their own results.
  const vs = got.variants.filter(v => v.variant !== 'C').map(v => ({ variant: v.variant, subject: v.subject, message: v.message }));
  got = (await (await saveVariants(env, c.id, { variants: [...vs, { subject: '', message: `${msg} New.` }] })).json()).campaign;
  assert.deepEqual(got.variants.map(v => v.variant).join(''), 'BDEFGHIJKLM');
});
