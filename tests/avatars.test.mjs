// Avatars: a person a business sends as, with several emails. Each email stays its own sender profile, and takes the
// avatar's name, so sending and [Sender First Name] work as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { d1 } from './helpers/d1.mjs';
import { saveAvatar, deleteAvatar, saveSender, avatarEmails, outreachOverview, deleteBusiness, saveCampaign, bulkSenders } from '../src/outreach.js';
import { personalize } from '../public/shared/personalize.js';
import { parseEmailList, normPhone } from '../public/shared/senders.js';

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
  await assert.rejects(saveAvatar(env, { business_id: 5, first_name: 'Jessica', last_name: 'Hayes', emails: ['jess@adaptify.tech', 'jess.k@adaptify.con'] }), /Line 2 .*did you mean/);
  await assert.rejects(saveAvatar(env, { business_id: 5, first_name: 'Jessica', last_name: '', emails: ['jess@adaptify.tech'] }), /jess@adaptify\.tech has no name/);
  await assert.rejects(saveAvatar(env, { business_id: 5, first_name: 'Jessica', emails: 'jess@adaptify.tech, Jess' }), /full name/);
  await assert.rejects(saveAvatar(env, { business_id: 5, first_name: '', emails: ['jess@adaptify.tech'] }), /first name/);
  await assert.rejects(saveAvatar(env, { business_id: 5, first_name: 'Jessica', last_name: 'Hayes', emails: [] }), /at least one email/);
  await assert.rejects(saveAvatar(env, { first_name: 'Jessica', last_name: 'Hayes', emails: ['jess@adaptify.tech'] }), /Pick the business/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM avatars').get().n, 0);
  assert.equal(rows(db).length, 2);
  const a = (await body(saveAvatar(env, { business_id: 5, first_name: 'James', last_name: 'Carter', emails: ['james@adaptify.tech'] }))).avatar;
  await assert.rejects(saveAvatar(env, { business_id: 5, first_name: 'james', last_name: 'carter', emails: ['x@adaptify.tech'] }), /already has a person/);
  await assert.rejects(saveAvatar(env, { business_id: 5, first_name: 'Jessica', last_name: 'Hayes', emails: ['james@adaptify.tech'] }), /already belongs to James Carter/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM avatars').get().n, 1);
  assert.equal(rows(db).filter(s => s.avatar_id === a.id).length, 1);
});

test('each email can have its own name, and an avatar can go by its first name only', async () => {
  const { db, env } = setup();
  const r = await body(saveAvatar(env, { business_id: 5, first_name: 'Lisa', emails: 'lis@adaptify.tech, Lisa Miller\nLis Morgan <lis.m@adaptify.tech>\nlisa.marie@adaptify.tech\tLisa Marie' }));
  assert.deepEqual([r.avatar.first_name, r.avatar.last_name, r.added], ['Lisa', '', 3]);
  const mine = () => rows(db).filter(s => s.avatar_id === r.avatar.id);
  assert.deepEqual(mine().map(s => [s.email, s.label, s.first_name, s.last_name]),
    [['lis@adaptify.tech', 'Lisa Miller', 'Lisa', 'Miller'], ['lis.m@adaptify.tech', 'Lis Morgan', 'Lis', 'Morgan'], ['lisa.marie@adaptify.tech', 'Lisa Marie', 'Lisa', 'Marie']]);
  // Sender First Name is each email's own first name.
  assert.equal(personalize('[Sender First Name] here', {}, mine()[1]), 'Lis here');
  // Renaming Lisa to Liza renames the emails that used "Lisa", not Lis; last names stay theirs.
  await saveAvatar(env, { first_name: 'Liza', emails: '' }, r.avatar.id);
  assert.deepEqual(mine().map(s => [s.label, s.first_name, s.last_name]), [['Liza Miller', 'Liza', 'Miller'], ['Lis Morgan', 'Lis', 'Morgan'], ['Liza Marie', 'Liza', 'Marie']]);
  // An existing profile joining with a name takes that name; one joining without takes the first name, keeps its last.
  await saveAvatar(env, { first_name: 'Liza', emails: 'james@adaptify.tech, Jim Beam' }, r.avatar.id);
  const j = rows(db).find(s => s.id === 10);
  assert.deepEqual([j.avatar_id, j.label, j.first_name, j.last_name], [r.avatar.id, 'Jim Beam', 'Jim', 'Beam']);
  db.exec("INSERT INTO senders (id, label, first_name, last_name, email, phone, business_id, created_at) VALUES (20, 'Ann Lee', 'Ann', 'Lee', 'ann@adaptify.tech', '(512) 555-0142', 5, 0)");
  await saveAvatar(env, { first_name: 'Liza', emails: 'ann@adaptify.tech' }, r.avatar.id);
  assert.deepEqual((({ label, first_name, last_name }) => [label, first_name, last_name])(rows(db).find(s => s.id === 20)), ['Liza Lee', 'Liza', 'Lee']);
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

test('a profile can join or leave an avatar in the drawer, keeping its own name, and leaves it when it moves business', async () => {
  const { db, env } = setup();
  const a = (await body(saveAvatar(env, { business_id: 5, first_name: 'James', last_name: 'Carter', emails: ['james@adaptify.tech'] }))).avatar;
  const base = { first_name: 'Jim', last_name: 'C', email: 'james@adaptify.tech', phone: '(512) 555-0199', business_id: 5 };
  let s = (await body(saveSender(env, base, 10))).sender;
  assert.deepEqual([s.avatar_id, s.first_name, s.last_name], [a.id, 'Jim', 'C']);   // kept in the avatar: the request named none
  s = (await body(saveSender(env, { ...base, avatar_id: null }, 10))).sender;
  assert.equal(s.avatar_id, null);
  s = (await body(saveSender(env, { ...base, avatar_id: a.id }, 10))).sender;
  assert.equal(s.avatar_id, a.id);
  await assert.rejects(saveSender(env, { ...base, business_id: 6, avatar_id: a.id }, 10), /another business/);
  await assert.rejects(saveSender(env, { ...base, avatar_id: 999 }, 10), /no longer exists/);
  s = (await body(saveSender(env, { ...base, business_id: 6 }, 10))).sender;
  assert.deepEqual([s.avatar_id, s.business_id], [null, 6]);
  s = (await body(saveSender(env, { ...base, email: 'james.b@adaptify.tech', avatar_id: a.id }))).sender;   // like Duplicate
  assert.deepEqual([s.avatar_id, s.label], [a.id, 'Jim C']);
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

test('pasted email lists are split, checked and de-duplicated, with optional names', () => {
  assert.deepEqual(avatarEmails(' A@x.co\n\nb@x.co c@x.co\na@x.co ').map(e => e.email), ['a@x.co', 'b@x.co', 'c@x.co']);
  assert.deepEqual(avatarEmails('d@x.co, Dana  Lee\nSam Ortiz\t<s@x.co>'), [{ email: 'd@x.co', first_name: 'Dana', last_name: 'Lee' }, { email: 's@x.co', first_name: 'Sam', last_name: 'Ortiz' }]);
  assert.deepEqual(avatarEmails([]), []);
  assert.throws(() => avatarEmails('a@x.co\nnot-an-email'), /Line 2 \(not-an-email\): There’s no email/);
  assert.throws(() => avatarEmails('a@x.co b@x.co Dana Lee'), /one person per line/);
});


// The first avatars' data: "email, Full Name" lines, and the migration that sets them up, on a copy of the database.
const list = n => parseEmailList(readFileSync(new URL(`../scripts/data/${n}-emails.txt`, import.meta.url), 'utf8'));
const [JESSICA, LISA, DAVID] = ['jessica', 'lisa', 'david'].map(list);
const phones = n => readFileSync(new URL(`../scripts/data/${n}-phones.txt`, import.meta.url), 'utf8').split('\n').filter(Boolean).map(x => normPhone(x).value);
const PHONES = { Jessica: phones('jessica'), Lisa: phones('lisa'), David: phones('david') };
test('each list has 60 different, valid emails with full names, none in two lists', () => {
  for (const L of [JESSICA, LISA, DAVID]) { assert.equal(L.entries.length, 60); assert.equal(L.errors.length + L.repeats, 0); assert.ok(L.entries.every(e => e.first_name && e.last_name)); }
  assert.equal(new Set([JESSICA, LISA, DAVID].flatMap(L => L.entries.map(e => e.email))).size, 180);
  assert.ok([...JESSICA.entries, ...LISA.entries].every(e => e.email.endsWith('@adaptify.tech')) && DAVID.entries.every(e => e.email.endsWith('@thebatmarketing.com')));
  // Spot checks against the lists as given, paired line by line.
  const nm = (L, em) => { const e = L.entries.find(x => x.email === em); return `${e.first_name} ${e.last_name}`; };
  assert.deepEqual([nm(JESSICA, 'jess@adaptify.tech'), nm(JESSICA, 'jess.m@adaptify.tech'), nm(JESSICA, 'jessica.ellis@adaptify.tech')], ['Jessica Miller', 'Jess Morgan', 'Jessica Ellis']);
  assert.deepEqual([nm(LISA, 'lisanne@adaptify.tech'), nm(LISA, 'lil@adaptify.tech'), nm(LISA, 'lisa.foster@adaptify.tech')], ['Lisanne Mitchell', 'Lil Murphy', 'Lisa Foster']);
  assert.deepEqual([nm(DAVID, 'dave@thebatmarketing.com'), nm(DAVID, 'dav@thebatmarketing.com'), nm(DAVID, 'david.rivera@thebatmarketing.com')], ['Dave Miller', 'Dav Johnson', 'David Rivera']);
  // Phones: 60 each, one per email in the same order, all different and all 555-01xx (reserved for fiction).
  const all = Object.values(PHONES).flat();
  assert.deepEqual(Object.values(PHONES).map(p => p.length), [60, 60, 60]);
  assert.equal(new Set(all).size, 180);
  assert.ok(all.every(p => /^\([2-9]\d\d\) 555-01\d\d$/.test(p)));
  assert.deepEqual([PHONES.Jessica[0], PHONES.Lisa[59], PHONES.David[24]], ['(213) 555-0100', '(303) 555-0159', '(305) 555-0124']);
});
// The Bat Marketing as migration 0039 left it: 24 David profiles, each with its own last name.
const TBM_DAVIDS = DAVID.entries.slice(0, 24);
function setupTbm(db, name = 'The Bat Marketing') {
  db.exec(`INSERT INTO businesses (id, name, position, created_at) VALUES (8, '${name}', 3, 0)`);
  const ins = db.prepare("INSERT INTO senders (label, first_name, last_name, email, phone, company, website, business_id, daily_max, created_at) VALUES (?, ?, ?, ?, '(512) 555-0120', 'The Bat Marketing', 'thebatmarketing.com', 8, 40, 0)");
  for (const e of TBM_DAVIDS) ins.run(`${e.first_name} ${e.last_name}`, e.first_name, e.last_name, e.email);
  db.exec("INSERT INTO senders (label, first_name, last_name, email, phone, business_id, created_at) VALUES ('Sam Anderson', 'Sam', 'Anderson', 'sam.anderson@thebatmarketing.com', '(512) 555-0120', 8, 0)");
}

test('the migration makes James, gives Jessica, Lisa and David their named emails, and runs only once', async () => {
  const { seedSql } = await import('../scripts/seed-avatars.mjs');
  assert.equal(seedSql(), readFileSync(new URL('../migrations/0059_seed_avatars.sql', import.meta.url), 'utf8'), 'the migration is the script’s output');
  const { db, env } = setup();
  setupTbm(db);
  db.exec("INSERT INTO senders (label, first_name, last_name, email, phone, business_id, created_at) VALUES ('Old', 'Jessica', 'X', 'jess.k@adaptify.tech', '(512) 555-0111', 5, 0)");
  const sql = seedSql();
  db.exec('DROP TABLE senders_before_avatars');   // made when the test database was built; the live one is made by this run
  db.exec(sql); db.exec(sql);   // twice: nothing is added twice
  const avs = db.prepare('SELECT * FROM avatars ORDER BY business_id, position').all().map(a => [a.business_id, a.first_name, a.last_name, a.position]);
  assert.deepEqual(avs, [[5, 'James', '', 1], [5, 'Jessica', '', 2], [5, 'Lisa', '', 3], [8, 'David', '', 1]]);
  const id = n => db.prepare('SELECT id FROM avatars WHERE first_name = ?').get(n).id;
  const all = rows(db);
  assert.deepEqual(all.filter(s => s.avatar_id === id('James')).map(s => [s.id, s.label, s.phone]), [[10, 'James Carter', '(512) 555-0199']]);   // James keeps his name and phone
  for (const [n, L, biz, company, website, city, max] of [['Jessica', JESSICA, 5, 'Adaptify', 'adaptify.tech', 'Austin', 30], ['Lisa', LISA, 5, 'Adaptify', 'adaptify.tech', 'Austin', 30], ['David', DAVID, 8, 'The Bat Marketing', 'thebatmarketing.com', '', 40]]) {
    const ps = all.filter(s => s.avatar_id === id(n));
    assert.equal(ps.length, 60, n);
    L.entries.forEach((e, i) => {
      const s = ps.find(x => x.email === e.email);
      assert.deepEqual([s.first_name, s.last_name, s.phone, s.business_id], [e.first_name, e.last_name, PHONES[n][i], biz], e.email);   // name and phone from the same line
      if (s.email === 'jess.k@adaptify.tech' || TBM_DAVIDS.some(d => d.email === s.email)) return;   // joined: checked below
      assert.deepEqual([s.label, s.company, s.website, s.city, s.daily_max], [`${e.first_name} ${e.last_name}`, company, website, city, max]);
    });
  }
  const joined = all.find(s => s.email === 'jess.k@adaptify.tech');
  assert.deepEqual([joined.first_name, joined.last_name, joined.label, joined.phone], ['Jess', 'King', 'Old', '(214) 555-0114']);   // name and phone from the list, kept its own label
  const olds = all.filter(s => TBM_DAVIDS.some(d => d.email === s.email));
  assert.equal(olds.length, 24);
  assert.ok(olds.every(s => s.avatar_id === id('David') && s.label === `David ${s.last_name}` && s.company === 'The Bat Marketing'));
  assert.deepEqual(olds.map(s => s.phone), PHONES.David.slice(0, 24));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM senders_before_avatars').get().n, 28);   // the copy taken before any change
  assert.equal(all.find(s => s.email === 'sam.anderson@thebatmarketing.com').avatar_id, null);   // Sam is not David
  assert.equal(all.find(s => s.id === 11).avatar_id, null);   // other businesses untouched
  const o = await body(outreachOverview(env));
  assert.equal(o.senders.filter(s => s.avatar_id === id('David')).length, 60);
});

test('the migration finds The Bat Marketing by its emails, and adds nothing for a business it can’t find', async () => {
  const { seedSql } = await import('../scripts/seed-avatars.mjs');
  let { db } = setup();
  setupTbm(db, 'TBM agency');   // renamed in the app: still found
  db.exec('UPDATE senders SET archived = 1 WHERE id = 10');   // no James at Adaptify
  db.exec(seedSql());
  assert.deepEqual(db.prepare('SELECT business_id, first_name FROM avatars').all().map(a => [a.business_id, a.first_name]), [[8, 'David']]);
  assert.equal(rows(db).filter(s => s.business_id === 5).length, 0);
  ({ db } = setup());   // no Bat Marketing profiles at all
  db.exec("UPDATE businesses SET name = 'Something else' WHERE id = 5");
  db.exec(seedSql());
  assert.equal(db.prepare('SELECT COUNT(*) n FROM avatars').get().n, 0);
  assert.equal(rows(db).length, 2);
});

test('two avatars of the same name can never exist in one business', async () => {
  const { db, env } = setup();
  await saveAvatar(env, { business_id: 5, first_name: 'Jessica', last_name: 'Hayes', emails: ['jess@adaptify.tech'] });
  assert.throws(() => db.exec("INSERT INTO avatars (business_id, first_name, last_name, created_at) VALUES (5, 'JESSICA', 'hayes', 0)"), /UNIQUE/);
  const b = (await body(saveAvatar(env, { business_id: 5, first_name: 'Lisa', last_name: 'Grant', emails: ['lis@adaptify.tech'] }))).avatar;
  await assert.rejects(saveAvatar(env, { first_name: 'Jessica', last_name: 'Hayes', emails: [] }, b.id), /already has a person/);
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

test('the grouping migration puts every other profile in an avatar by first name, changing nothing else', async () => {
  const { db, env } = setup();
  const sql = readFileSync(new URL('../migrations/0060_group_into_avatars.sql', import.meta.url), 'utf8');
  const a = (await body(saveAvatar(env, { business_id: 5, first_name: 'James', emails: ['james@adaptify.tech'] }))).avatar;
  db.exec(`INSERT INTO senders (label, first_name, last_name, email, phone, business_id, created_at) VALUES
    ('Maria Brooks', 'Maria', 'Brooks', 'maria.b@x.co', '(512) 555-0120', 6, 0), ('Maria Collins', ' maria', 'Collins', 'maria.c@x.co', '(512) 555-0121', 6, 0),
    ('Sam Lee', 'Sam', 'Lee', 'sam@x.co', '(512) 555-0122', 6, 0), ('James B', 'James', 'B', 'james.b@adaptify.tech', '(512) 555-0123', 5, 0),
    ('Loose', 'Nobody', 'Else', 'loose@x.co', '(512) 555-0124', NULL, 0)`);
  const before = rows(db).map(({ avatar_id, ...r }) => r);
  db.exec(sql); db.exec(sql);   // twice: the same result
  const all = rows(db);
  assert.deepEqual(all.map(({ avatar_id, ...r }) => r), before);   // names, emails, phones untouched
  const av = db.prepare('SELECT id, business_id, first_name, last_name, position FROM avatars ORDER BY business_id, position').all().map(x => ({ ...x }));
  assert.deepEqual(av.map(x => [x.business_id, x.first_name, x.last_name, x.position]), [[5, 'James', '', 1], [6, 'Pat', '', 1], [6, 'Maria', '', 2], [6, 'Sam', '', 3]]);
  const by = e => all.find(s => s.email === e).avatar_id, idOf = n => av.find(x => x.first_name === n).id;
  assert.equal(by('james.b@adaptify.tech'), a.id);   // joined the James avatar already there
  assert.deepEqual([by('maria.b@x.co'), by('maria.c@x.co'), by('sam@x.co'), by('pat@other.co')], [idOf('Maria'), idOf('Maria'), idOf('Sam'), idOf('Pat')]);
  assert.equal(by('loose@x.co'), null);
  assert.equal(all.filter(s => !s.avatar_id).length, 1);
});

test('the Webflow migration adds the business and Hello, Growth and Contact with 17 named emails each, once', async () => {
  const { webflowSql, WEBFLOW } = await import('../scripts/seed-avatars.mjs');
  assert.equal(webflowSql(), readFileSync(new URL('../migrations/0061_webflow_avatars.sql', import.meta.url), 'utf8'), 'the migration is the script’s output');
  const lists = ['hello', 'growth', 'contact'].map(n => [list(n), phones(n)]);
  for (const [L, P] of lists) { assert.equal(L.entries.length, 17); assert.equal(P.length, 17); assert.equal(L.errors.length + L.repeats, 0); assert.ok(L.entries.every(e => e.first_name === 'Dustin' && e.last_name === 'Webflow' && e.email.endsWith('@webflowmigrationexpert.com'))); }
  assert.equal(new Set(lists.flatMap(([L]) => L.entries.map(e => e.email))).size, 51);
  assert.equal(new Set(lists.flatMap(([, P]) => P)).size, 51);
  const { db, env } = setup();
  db.exec('DROP TABLE IF EXISTS senders_before_webflow');
  const sql = webflowSql();
  db.exec(sql); db.exec(sql);   // twice: nothing is added twice
  const biz = db.prepare("SELECT id, position FROM businesses WHERE name = 'Webflow'").all();
  assert.equal(biz.length, 1); assert.equal(biz[0].position, 3);
  const avs = db.prepare('SELECT id, first_name, position FROM avatars WHERE business_id = ? ORDER BY position').all(biz[0].id).map(a => ({ ...a }));
  assert.deepEqual(avs.map(a => [a.first_name, a.position]), [['Hello', 1], ['Growth', 2], ['Contact', 3]]);
  WEBFLOW.forEach((w, i) => {
    const ps = rows(db).filter(s => s.avatar_id === avs[i].id);
    assert.deepEqual(ps.map(s => s.email), w.emails.map(e => e.email));
    assert.deepEqual(ps.map(s => s.phone), lists[i][1]);
    assert.ok(ps.every(s => s.label === 'Dustin Webflow' && s.company === 'Webflow' && s.website === 'webflowmigrationexpert.com' && s.business_id === biz[0].id && s.daily_max === 40));
  });
  assert.deepEqual([rows(db).find(s => s.email === 'hello.contact@webflowmigrationexpert.com').phone, rows(db).find(s => s.email === 'solutions@webflowmigrationexpert.com').phone], ['(202) 555-0148', '(305) 555-0150']);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM senders_before_webflow').get().n, 2);   // the copy taken before
  assert.equal(rows(db).filter(s => s.business_id !== biz[0].id).length, 2);   // nothing else touched
  const o = await body(outreachOverview(env));
  assert.equal(o.avatars.filter(a => a.business_id === biz[0].id).length, 3);
});

test('the Homepros10 migration adds the business and Ben, Jake and Julia with 17 named emails each, once', async () => {
  const { homeprosSql, HOMEPROS } = await import('../scripts/seed-avatars.mjs');
  assert.equal(homeprosSql(), readFileSync(new URL('../migrations/0064_homepros10_avatars.sql', import.meta.url), 'utf8'), 'the migration is the script’s output');
  const lists = ['hp-ben', 'hp-jake', 'hp-julia'].map(n => [list(n), phones(n)]);
  const first = { 'hp-ben': 'Benjamin', 'hp-jake': 'Jacob', 'hp-julia': 'Julia' };
  ['hp-ben', 'hp-jake', 'hp-julia'].forEach((n, i) => {
    const [L, P] = lists[i];
    assert.equal(L.entries.length, 17); assert.equal(P.length, 17); assert.equal(L.errors.length + L.repeats, 0);
    assert.ok(L.entries.every(e => e.first_name === first[n] && e.last_name && e.email.endsWith('@homepros10.com')));
  });
  assert.deepEqual(lists[0][0].entries.slice(0, 2).map(e => [e.email, e.first_name + ' ' + e.last_name]), [['ben@homepros10.com', 'Benjamin Carter'], ['benjamin@homepros10.com', 'Benjamin Clark']]);
  assert.deepEqual([lists[0][1][0], lists[1][1][0], lists[2][1][15]], ['(202) 555-0148', '(347) 555-0129', '(267) 555-0137']);
  assert.equal(new Set(lists.flatMap(([L]) => L.entries.map(e => e.email))).size, 51);
  const { db, env } = setup();
  db.exec("DELETE FROM senders WHERE business_id = (SELECT id FROM businesses WHERE name = 'Homepros10'); DELETE FROM avatars WHERE business_id = (SELECT id FROM businesses WHERE name = 'Homepros10'); DELETE FROM businesses WHERE name = 'Homepros10'; DROP TABLE IF EXISTS senders_before_homepros10");
  const before = rows(db).length;
  const sql = homeprosSql();
  db.exec(sql); db.exec(sql);   // twice: nothing is added twice
  const biz = db.prepare("SELECT id FROM businesses WHERE name = 'Homepros10'").all();
  assert.equal(biz.length, 1);
  const avs = db.prepare('SELECT id, first_name, position FROM avatars WHERE business_id = ? ORDER BY position').all(biz[0].id).map(a => ({ ...a }));
  assert.deepEqual(avs.map(a => [a.first_name, a.position]), [['Ben', 1], ['Jake', 2], ['Julia', 3]]);
  HOMEPROS.forEach((h, i) => {
    const ps = rows(db).filter(s => s.avatar_id === avs[i].id);
    assert.deepEqual(ps.map(s => s.email), h.emails.map(e => e.email));
    assert.deepEqual(ps.map(s => s.phone), lists[i][1]);
    assert.deepEqual(ps.map(s => s.label), h.emails.map(e => `${e.first_name} ${e.last_name}`));
    assert.ok(ps.every(s => s.company === 'Homepros10' && s.website === 'homepros10.com' && s.business_id === biz[0].id && s.daily_max === 40));
  });
  assert.equal(rows(db).length, before + 51);   // nothing else touched
  const o = await body(outreachOverview(env));
  assert.equal(o.avatars.filter(a => a.business_id === biz[0].id).length, 3);
});

test('details shared by a person’s emails change in one go: only the profiles that differ are written, bad values change nothing', async () => {
  const { db, env } = d1();
  const all = db.prepare('SELECT id FROM senders WHERE archived = 0 ORDER BY id LIMIT 4').all().map(r => r.id), ids = all.slice(0, 3);
  assert.equal(ids.length, 3);
  const edit = async (set, list = ids) => JSON.parse(await (await bulkSenders(env, { ids: list, action: 'edit', set })).text());
  const r = await edit({ phone: '512 848 2210', daily_max: 25 });
  assert.equal(r.updated, 3); assert.deepEqual(r.set, { phone: '(512) 848-2210', daily_max: 25 });
  assert.deepEqual(db.prepare('SELECT DISTINCT phone, daily_max FROM senders WHERE id IN (?, ?, ?)').all(...ids).map(x => ({ ...x })), [{ phone: '(512) 848-2210', daily_max: 25 }]);
  assert.notEqual(db.prepare('SELECT phone FROM senders WHERE id = ?').get(all[3]).phone, '(512) 848-2210');
  assert.equal((await edit({ phone: '(512) 848-2210', daily_max: 25 })).updated, 0);   // nothing differs: nothing written
  db.prepare('UPDATE senders SET daily_max = 9 WHERE id = ?').run(ids[0]);
  assert.equal((await edit({ daily_max: 25 })).updated, 1);
  await assert.rejects(edit({ phone: '12' })); await assert.rejects(edit({ email: 'x@y.co' }), /Nothing to change/);
});
