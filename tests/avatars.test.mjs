// Avatars: a person a business sends as, with several emails. Each email stays its own sender profile, and takes the
// avatar's name, so sending and [Sender First Name] work as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { d1 } from './helpers/d1.mjs';
import { saveAvatar, deleteAvatar, saveSender, avatarEmails, outreachOverview, deleteBusiness, saveCampaign } from '../src/outreach.js';
import { personalize } from '../public/shared/personalize.js';

const body = async r => (await r).json();
function setup() {
  const { db, env } = d1();
  db.exec(`DELETE FROM senders; DELETE FROM businesses; DELETE FROM avatars;
    INSERT INTO businesses (id, name, position, created_at) VALUES (5, 'Adaptify', 1, 0), (6, 'Other Co', 2, 0);
    INSERT INTO senders (id, label, first_name, last_name, email, phone, company, website, city, business_id, daily_max, created_at)
      VALUES (10, 'James Carter', 'James', 'Carter', 'james@adaptify.tech', '(512) 555-0199', 'Adaptify', 'adaptify.tech', 'Austin', 5, 30, 0),
             (11, 'Pat Lee', 'Pat', 'Lee', 'pat@other.co', '(512) 555-0100', 'Other Co', 'other.co', '', 6, 40, 0);`);
  return { db, env };
}
const rows = (db, q = 'SELECT * FROM senders WHERE archived = 0 ORDER BY id') => db.prepare(q).all().map(x => ({ ...x }));

test('an existing profile becomes an avatar, keeping its name, email and details', async () => {
  const { db, env } = setup();
  const r = await body(saveAvatar(env, { business_id: 5, first_name: 'James', last_name: 'Carter', emails: ['James@Adaptify.tech'] }));
  assert.deepEqual([r.added, r.joined], [0, 1]);
  const j = rows(db).find(s => s.id === 10);
  assert.equal(j.avatar_id, r.avatar.id);
  assert.deepEqual([j.label, j.first_name, j.last_name, j.email, j.phone, j.daily_max], ['James Carter', 'James', 'Carter', 'james@adaptify.tech', '(512) 555-0199', 30]);
});

test('new emails become profiles with the business details and the avatar name, in one go', async () => {
  const { db, env } = setup();
  const emails = 'jess@adaptify.tech\nJessica.M@adaptify.tech, jess.m@adaptify.tech; jess@adaptify.tech';
  const r = await body(saveAvatar(env, { business_id: 5, first_name: 'Jessica', last_name: 'Hayes', emails }));
  assert.deepEqual([r.added, r.joined], [3, 0]);   // the repeated one is added once
  const js = rows(db).filter(s => s.avatar_id === r.avatar.id);
  assert.deepEqual(js.map(s => s.email), ['jess@adaptify.tech', 'jessica.m@adaptify.tech', 'jess.m@adaptify.tech']);
  for (const s of js) assert.deepEqual([s.label, s.first_name, s.last_name, s.phone, s.company, s.website, s.city, s.business_id, s.daily_max], ['Jessica Hayes', 'Jessica', 'Hayes', '(512) 555-0199', 'Adaptify', 'adaptify.tech', 'Austin', 5, 30]);
  // Sender First Name in a message is the avatar's name, whichever email sends it.
  assert.equal(personalize('Hi, [Sender First Name] here', {}, js[2]), 'Hi, Jessica here');
});

test('a bad email, a missing name or a clash saves nothing and says why', async () => {
  const { db, env } = setup();
  await assert.rejects(saveAvatar(env, { business_id: 5, first_name: 'Jessica', last_name: 'Hayes', emails: ['jess@adaptify.tech', 'jess.k@adaptify.con'] }), /Email 2 .*did you mean/);
  await assert.rejects(saveAvatar(env, { business_id: 5, first_name: 'Jessica', last_name: '', emails: ['jess@adaptify.tech'] }), /last name/);
  await assert.rejects(saveAvatar(env, { business_id: 5, first_name: 'Jessica', last_name: 'Hayes', emails: [] }), /at least one email/);
  await assert.rejects(saveAvatar(env, { first_name: 'Jessica', last_name: 'Hayes', emails: ['jess@adaptify.tech'] }), /Pick the business/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM avatars').get().n, 0);
  assert.equal(rows(db).length, 2);
  const a = (await body(saveAvatar(env, { business_id: 5, first_name: 'James', last_name: 'Carter', emails: ['james@adaptify.tech'] }))).avatar;
  await assert.rejects(saveAvatar(env, { business_id: 5, first_name: 'james', last_name: 'carter', emails: ['x@adaptify.tech'] }), /already has an avatar/);
  await assert.rejects(saveAvatar(env, { business_id: 5, first_name: 'Jessica', last_name: 'Hayes', emails: ['james@adaptify.tech'] }), /already belongs to James Carter/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM avatars').get().n, 1);
  assert.equal(rows(db).filter(s => s.avatar_id === a.id).length, 1);
});

test('a business with no phone anywhere needs one for new emails', async () => {
  const { db, env } = setup();
  db.exec("INSERT INTO businesses (id, name, created_at) VALUES (7, 'Fresh', 0)");
  await assert.rejects(saveAvatar(env, { business_id: 7, first_name: 'Ana', last_name: 'Ruiz', emails: ['ana@fresh.co'] }), /phone/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM avatars').get().n, 0);
  const r = await body(saveAvatar(env, { business_id: 7, first_name: 'Ana', last_name: 'Ruiz', emails: ['ana@fresh.co'], phone: '512.555.0142' }));
  assert.equal(r.added, 1);
  assert.equal(rows(db).find(s => s.email === 'ana@fresh.co').phone, '(512) 555-0142');
});

test('renaming an avatar renames every one of its emails, and more emails can be added later', async () => {
  const { db, env } = setup();
  const a = (await body(saveAvatar(env, { business_id: 5, first_name: 'Jessica', last_name: 'Hayes', emails: ['jess@adaptify.tech', 'jess.a@adaptify.tech'] }))).avatar;
  db.exec(`UPDATE senders SET label = 'Main inbox' WHERE email = 'jess.a@adaptify.tech'`);   // a label of its own stays
  const r = await body(saveAvatar(env, { first_name: 'Jess', last_name: 'Hayes', emails: 'jess.b@adaptify.tech jess@adaptify.tech' }, a.id));
  assert.deepEqual([r.added, r.joined], [1, 0]);
  const js = rows(db).filter(s => s.avatar_id === a.id);
  assert.deepEqual(js.map(s => [s.label, s.first_name, s.email]), [['Jess Hayes', 'Jess', 'jess@adaptify.tech'], ['Main inbox', 'Jess', 'jess.a@adaptify.tech'], ['Jess Hayes', 'Jess', 'jess.b@adaptify.tech']]);
  assert.equal(rows(db).find(s => s.id === 10).first_name, 'James');   // other profiles untouched
});

test('a profile of an avatar keeps the avatar name, and leaves the avatar when it moves business', async () => {
  const { db, env } = setup();
  const a = (await body(saveAvatar(env, { business_id: 5, first_name: 'James', last_name: 'Carter', emails: ['james@adaptify.tech'] }))).avatar;
  const base = { first_name: 'Jim', last_name: 'C', email: 'james@adaptify.tech', phone: '(512) 555-0199', business_id: 5 };
  let s = (await body(saveSender(env, base, 10))).sender;
  assert.deepEqual([s.avatar_id, s.first_name, s.last_name], [a.id, 'James', 'Carter']);   // kept: the request named no avatar
  s = (await body(saveSender(env, { ...base, avatar_id: null }, 10))).sender;
  assert.deepEqual([s.avatar_id, s.first_name], [null, 'Jim']);
  s = (await body(saveSender(env, { ...base, avatar_id: a.id }, 10))).sender;
  assert.deepEqual([s.avatar_id, s.first_name], [a.id, 'James']);
  await assert.rejects(saveSender(env, { ...base, business_id: 6, avatar_id: a.id }, 10), /another business/);
  s = (await body(saveSender(env, { ...base, business_id: 6 }, 10))).sender;
  assert.deepEqual([s.avatar_id, s.business_id, s.first_name], [null, 6, 'Jim']);
  // A new profile (like Duplicate) can join an avatar directly.
  s = (await body(saveSender(env, { ...base, email: 'james.b@adaptify.tech', avatar_id: a.id }))).sender;
  assert.deepEqual([s.avatar_id, s.first_name, s.label], [a.id, 'James', 'James Carter']);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM senders WHERE avatar_id = ?').get(a.id).n, 1);
});

test('deleting an avatar keeps its emails by default, or removes them unless a live campaign sends as one', async () => {
  const { db, env } = setup();
  const a = (await body(saveAvatar(env, { business_id: 5, first_name: 'Jessica', last_name: 'Hayes', emails: ['jess@adaptify.tech', 'jess.a@adaptify.tech'] }))).avatar;
  await deleteAvatar(env, a.id);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM avatars').get().n, 0);
  assert.deepEqual(rows(db).filter(s => s.email.startsWith('jess')).map(s => [s.avatar_id, s.first_name]), [[null, 'Jessica'], [null, 'Jessica']]);

  const b = (await body(saveAvatar(env, { business_id: 5, first_name: 'Jessica', last_name: 'Hayes', emails: ['jess@adaptify.tech', 'jess.a@adaptify.tech'] }))).avatar;
  const ids = rows(db).filter(s => s.avatar_id === b.id).map(s => s.id);
  const c = (await body(saveCampaign(env, { name: 'Test', senders: ids }))).campaign;
  db.exec(`UPDATE campaigns SET status = 'active' WHERE id = ${c.id}`);
  await assert.rejects(deleteAvatar(env, b.id, { profiles: 'remove' }), /Active campaigns send as its emails: Test/);
  assert.equal(rows(db).filter(s => s.avatar_id === b.id).length, 2);
  db.exec(`UPDATE campaigns SET status = 'paused' WHERE id = ${c.id}`);
  await deleteAvatar(env, b.id, { profiles: 'remove' });
  assert.equal(rows(db).filter(s => s.email.startsWith('jess')).length, 0);
  await assert.rejects(deleteAvatar(env, b.id), /not found/);
});

test('the app gets avatars with the profiles, and a deleted business takes its avatars with it', async () => {
  const { db, env } = setup();
  await saveAvatar(env, { business_id: 5, first_name: 'James', last_name: 'Carter', emails: ['james@adaptify.tech'] });
  const o = await body(outreachOverview(env));
  assert.deepEqual(o.avatars.map(a => [a.business_id, a.first_name, a.last_name]), [[5, 'James', 'Carter']]);
  assert.equal(o.senders.find(s => s.id === 10).avatar_id, o.avatars[0].id);
  assert.equal(o.senders.find(s => s.id === 11).avatar_id, null);
  await deleteBusiness(env, 5, { profiles: 'remove' });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM avatars').get().n, 0);
});

test('pasted email lists are split, checked and de-duplicated', () => {
  assert.deepEqual(avatarEmails(' A@x.co\n\nb@x.co, a@x.co ;c@x.co '), ['a@x.co', 'b@x.co', 'c@x.co']);
  assert.deepEqual(avatarEmails([]), []);
  assert.throws(() => avatarEmails('a@x.co\nnot-an-email'), /Email 2 \(not-an-email\)/);
});

// The Adaptify data: the migration that sets up James and Jessica runs on a copy of the database.
const JESSICA = readFileSync(new URL('../scripts/data/adaptify-jessica-emails.txt', import.meta.url), 'utf8').split('\n').filter(Boolean);
test('the Adaptify list has 60 different, valid emails', () => {
  assert.equal(JESSICA.length, 60);
  assert.equal(new Set(JESSICA).size, 60);
  assert.deepEqual(avatarEmails(JESSICA), JESSICA);
});

test('the Adaptify migration makes James from his profile and gives Jessica her 60 emails, once', async () => {
  const { adaptifySql } = await import('../scripts/adaptify-avatars.mjs');
  const { db, env } = setup();
  db.exec("INSERT INTO senders (label, first_name, last_name, email, phone, business_id, created_at) VALUES ('Old', 'Jessica', 'X', 'jess.k@adaptify.tech', '(512) 555-0111', 5, 0)");
  const sql = adaptifySql("O'Neil");
  db.exec(sql); db.exec(sql);   // twice: nothing is added twice
  const avs = db.prepare('SELECT * FROM avatars ORDER BY position').all().map(a => [a.business_id, a.first_name, a.last_name, a.position]);
  assert.deepEqual(avs, [[5, 'James', 'Carter', 1], [5, 'Jessica', "O'Neil", 2]]);
  const [jamesId, jessId] = db.prepare('SELECT id FROM avatars ORDER BY position').all().map(a => a.id);
  const all = rows(db);
  assert.deepEqual(all.filter(s => s.avatar_id === jamesId).map(s => s.id), [10]);
  const js = all.filter(s => s.avatar_id === jessId);
  assert.equal(js.length, 60);
  assert.deepEqual(js.map(s => s.email).sort(), [...JESSICA].sort());
  const joined = js.find(s => s.email === 'jess.k@adaptify.tech');
  assert.deepEqual([joined.first_name, joined.last_name, joined.label, joined.phone], ['Jessica', "O'Neil", 'Old', '(512) 555-0111']);   // kept its phone and own label
  for (const s of js.filter(s => s !== joined)) assert.deepEqual([s.label, s.first_name, s.phone, s.company, s.website, s.city, s.business_id, s.daily_max], ["Jessica O'Neil", 'Jessica', '(512) 555-0199', 'Adaptify', 'adaptify.tech', 'Austin', 5, 30]);
  assert.equal(all.find(s => s.id === 11).avatar_id, null);   // other businesses untouched
  // The app shows them, and editing Jessica later works like any avatar.
  const o = await body(outreachOverview(env));
  assert.equal(o.senders.filter(s => s.avatar_id === jessId).length, 60);
  const r = await body(saveAvatar(env, { first_name: 'Jessica', last_name: 'Reed', emails: [] }, jessId));
  assert.equal(r.added, 0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM senders WHERE avatar_id = ? AND last_name = 'Reed'").get(jessId).n, 60);
});

test('the Adaptify migration does nothing without Adaptify or its James profile', async () => {
  const { adaptifySql } = await import('../scripts/adaptify-avatars.mjs');
  assert.throws(() => adaptifySql(''), /last name/);
  let { db } = setup();
  db.exec('UPDATE senders SET archived = 1 WHERE id = 10');
  db.exec(adaptifySql('Hayes'));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM avatars').get().n, 0);
  assert.equal(rows(db).length, 1);
  ({ db } = setup());
  db.exec("UPDATE businesses SET name = 'Something else' WHERE id = 5");
  db.exec(adaptifySql('Hayes'));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM avatars').get().n, 0);
  assert.equal(rows(db).length, 2);
});
