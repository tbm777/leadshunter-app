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

// The Adaptify data: the migration that sets up James, Jessica and Lisa runs on a copy of the database.
const list = n => readFileSync(new URL(`../scripts/data/adaptify-${n}-emails.txt`, import.meta.url), 'utf8').split('\n').filter(Boolean);
const JESSICA = list('jessica'), LISA = list('lisa');
test('the Adaptify lists have 60 different, valid emails each, none in both', () => {
  for (const L of [JESSICA, LISA]) { assert.equal(L.length, 60); assert.deepEqual(avatarEmails(L), L); }
  assert.equal(new Set([...JESSICA, ...LISA]).size, 120);
});

test('the Adaptify migration makes James from his profile and gives Jessica and Lisa their emails, once', async () => {
  const { adaptifySql } = await import('../scripts/adaptify-avatars.mjs');
  const { db, env } = setup();
  db.exec("INSERT INTO senders (label, first_name, last_name, email, phone, business_id, created_at) VALUES ('Old', 'Jessica', 'X', 'jess.k@adaptify.tech', '(512) 555-0111', 5, 0)");
  const sql = adaptifySql("O'Neil", 'Grant');
  db.exec(sql); db.exec(sql);   // twice: nothing is added twice
  const avs = db.prepare('SELECT * FROM avatars ORDER BY position').all().map(a => [a.business_id, a.first_name, a.last_name, a.position]);
  assert.deepEqual(avs, [[5, 'James', 'Carter', 1], [5, 'Jessica', "O'Neil", 2], [5, 'Lisa', 'Grant', 3]]);
  const [jamesId, jessId, lisaId] = db.prepare('SELECT id FROM avatars ORDER BY position').all().map(a => a.id);
  const all = rows(db);
  const james = all.filter(s => s.avatar_id === jamesId);
  assert.deepEqual(james.map(s => [s.id, s.phone]), [[10, '(512) 555-0199']]);   // James keeps his own phone
  for (const [aid, L, first, last] of [[jessId, JESSICA, 'Jessica', "O'Neil"], [lisaId, LISA, 'Lisa', 'Grant']]) {
    const ps = all.filter(s => s.avatar_id === aid);
    assert.equal(ps.length, 60);
    assert.deepEqual(ps.map(s => s.email).sort(), [...L].sort());
    for (const s of ps.filter(s => s.email !== 'jess.k@adaptify.tech')) {
      assert.deepEqual([s.label, s.first_name, s.last_name, s.company, s.website, s.city, s.business_id, s.daily_max], [`${first} ${last}`, first, last, 'Adaptify', 'adaptify.tech', 'Austin', 5, 30]);
      assert.match(s.phone, /^\([2-9]\d\d\) 555-01\d\d$/);   // a placeholder in the range reserved for fiction
    }
  }
  const joined = all.find(s => s.email === 'jess.k@adaptify.tech');
  assert.deepEqual([joined.avatar_id, joined.first_name, joined.last_name, joined.label, joined.phone], [jessId, 'Jessica', "O'Neil", 'Old', '(512) 555-0111']);   // kept its phone and own label
  assert.equal(all.find(s => s.id === 11).avatar_id, null);   // other businesses untouched
  const newPhones = all.filter(s => s.avatar_id && s.avatar_id !== jamesId && s.id !== joined.id).map(s => s.phone);
  assert.ok(new Set(newPhones).size > 60, 'phones vary');
  // The app shows them, and renaming one later works like any avatar.
  const o = await body(outreachOverview(env));
  assert.equal(o.senders.filter(s => s.avatar_id === lisaId).length, 60);
  await saveAvatar(env, { first_name: 'Jessica', last_name: 'Reed', emails: [] }, jessId);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM senders WHERE avatar_id = ? AND last_name = 'Reed'").get(jessId).n, 60);
});

test('the Adaptify migration does nothing without Adaptify or its James profile', async () => {
  const { adaptifySql } = await import('../scripts/adaptify-avatars.mjs');
  assert.throws(() => adaptifySql('Hayes'), /Lisa a last name/);
  assert.throws(() => adaptifySql('', 'Grant'), /Jessica a last name/);
  let { db } = setup();
  db.exec('UPDATE senders SET archived = 1 WHERE id = 10');
  db.exec(adaptifySql('Hayes', 'Grant'));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM avatars').get().n, 0);
  assert.equal(rows(db).length, 1);
  ({ db } = setup());
  db.exec("UPDATE businesses SET name = 'Something else' WHERE id = 5");
  db.exec(adaptifySql('Hayes', 'Grant'));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM avatars').get().n, 0);
  assert.equal(rows(db).length, 2);
});

test('a profile put in an avatar takes its label too, unless it has a label of its own', async () => {
  const { db, env } = setup();
  const a = (await body(saveAvatar(env, { business_id: 5, first_name: 'Jessica', last_name: 'Hayes', emails: ['jess@adaptify.tech'] }))).avatar;
  db.exec("INSERT INTO senders (id, label, first_name, last_name, email, phone, business_id, created_at) VALUES (20, 'Dana Lee', 'Dana', 'Lee', 'dana@adaptify.tech', '(512) 555-0142', 5, 0), (21, 'Front desk', 'Sam', 'Ortiz', 'sam@adaptify.tech', '(512) 555-0142', 5, 0)");
  // The drawer sends the avatar's name in the name boxes and the old label.
  let s = (await body(saveSender(env, { label: 'Dana Lee', first_name: 'Jessica', last_name: 'Hayes', email: 'dana@adaptify.tech', phone: '(512) 555-0142', business_id: 5, avatar_id: a.id }, 20))).sender;
  assert.equal(s.label, 'Jessica Hayes');
  s = (await body(saveSender(env, { label: 'Front desk', first_name: 'Jessica', last_name: 'Hayes', email: 'sam@adaptify.tech', phone: '(512) 555-0142', business_id: 5, avatar_id: a.id }, 21))).sender;
  assert.equal(s.label, 'Front desk');
});

test('two avatars of the same name can never exist in one business', async () => {
  const { db, env } = setup();
  await saveAvatar(env, { business_id: 5, first_name: 'Jessica', last_name: 'Hayes', emails: ['jess@adaptify.tech'] });
  assert.throws(() => db.exec("INSERT INTO avatars (business_id, first_name, last_name, created_at) VALUES (5, 'JESSICA', 'hayes', 0)"), /UNIQUE/);
  const b = (await body(saveAvatar(env, { business_id: 5, first_name: 'Lisa', last_name: 'Grant', emails: ['lis@adaptify.tech'] }))).avatar;
  await assert.rejects(saveAvatar(env, { first_name: 'Jessica', last_name: 'Hayes', emails: [] }, b.id), /already has an avatar/);
  // Another business can use the name.
  await saveAvatar(env, { business_id: 6, first_name: 'Jessica', last_name: 'Hayes', emails: ['jess@other.co'] });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM avatars').get().n, 3);
});

test('deleting an avatar or its business leaves no profile pointing at it', async () => {
  const { db, env } = setup();
  const a = (await body(saveAvatar(env, { business_id: 5, first_name: 'Jessica', last_name: 'Hayes', emails: ['jess@adaptify.tech'] }))).avatar;
  await deleteAvatar(env, a.id, { profiles: 'remove' });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM senders WHERE avatar_id IS NOT NULL').get().n, 0);
  await saveAvatar(env, { business_id: 5, first_name: 'Lisa', last_name: 'Grant', emails: ['lis@adaptify.tech'] });
  await deleteBusiness(env, 5, { profiles: 'remove' });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM senders WHERE avatar_id IS NOT NULL').get().n, 0);
});
