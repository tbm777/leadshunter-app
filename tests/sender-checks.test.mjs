// Sender profile checks: phone and email are tidied or refused with a clear reason, and many people can be added at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { d1 } from './helpers/d1.mjs';
import { normPhone, normEmail, splitName, senderErrors } from '../public/shared/senders.js';
import { addSenders, saveSender } from '../src/outreach.js';

test('US phone numbers are written one way, however they were typed', () => {
  for (const x of ['5125550142', '512.555.0142', '(512) 555-0142', '+1 512 555 0142', '1-512-555-0142', ' 512 555 0142 ']) assert.equal(normPhone(x).value, '(512) 555-0142', x);
  assert.equal(normPhone('+44 20 7946 0958').value, '+442079460958');
});
test('wrong phone numbers are refused with the reason', () => {
  assert.match(normPhone('').error, /Add a phone/);
  assert.match(normPhone('512555014').error, /9 digits/);
  assert.match(normPhone('51255501420').error, /11 digits/);
  assert.match(normPhone('1125550142').error, /area codes/);
  assert.match(normPhone('5121550142').error, /4th digit/);
  assert.match(normPhone('512 555 0142 ext 4').error, /extension/);
  assert.match(normPhone('call me').error, /digits only/);
});
test('emails are lower-cased, and typos in big providers are caught', () => {
  assert.equal(normEmail(' Dana.Lee@Adaptify.com ').value, 'dana.lee@adaptify.com');
  assert.match(normEmail('dana@gmial.com').error, /dana@gmail\.com/);
  assert.match(normEmail('dana@adaptify.con').error, /dana@adaptify\.com/);
  assert.match(normEmail('dana@').error, /valid email/);
  assert.match(normEmail('dana lee@x.com').error, /no spaces/);
});
test('a full name splits into first and last', () => {
  assert.deepEqual(splitName('  Mary Ann  de la Cruz '), { first_name: 'Mary', last_name: 'Ann de la Cruz' });
  assert.deepEqual(Object.keys(senderErrors({ first_name: 'Dana', last_name: '', email: 'x', phone: '1' })), ['last_name', 'email', 'phone']);
});

function setup() {
  const { db, env } = d1();
  db.exec("DELETE FROM senders; DELETE FROM businesses; INSERT INTO businesses (id, name, created_at) VALUES (5, 'Adaptify', 0);");
  return { db, env };
}
const body = async r => (await r).json();

test('several people are added at once, with the business details shared', async () => {
  const { db, env } = setup();
  const r = await body(addSenders(env, { business_id: 5, base: { company: 'Adaptify', website: 'adaptify.com', daily_max: 25 },
    people: [{ first_name: 'Dana', last_name: 'Lee', email: 'Dana@Adaptify.com', phone: '512.555.0142' }, { first_name: 'Sam', last_name: 'Ortiz', email: 'sam@adaptify.com', phone: '15125550143' }] }));
  assert.equal(r.senders.length, 2);
  const got = db.prepare('SELECT label, email, phone, company, website, daily_max, business_id FROM senders ORDER BY id').all().map(x => ({ ...x }));
  assert.deepEqual(got, [
    { label: 'Dana Lee', email: 'dana@adaptify.com', phone: '(512) 555-0142', company: 'Adaptify', website: 'adaptify.com', daily_max: 25, business_id: 5 },
    { label: 'Sam Ortiz', email: 'sam@adaptify.com', phone: '(512) 555-0143', company: 'Adaptify', website: 'adaptify.com', daily_max: 25, business_id: 5 }]);
});
test('one bad row stops the whole list and names the row', async () => {
  const { db, env } = setup();
  await assert.rejects(addSenders(env, { business_id: 5, people: [{ first_name: 'Dana', last_name: 'Lee', email: 'dana@adaptify.com', phone: '5125550142' }, { first_name: 'Sam', last_name: 'Ortiz', email: 'sam@adaptify.com', phone: '512555' }] }), /Row 2 \(Sam\).*6 digits/);
  await assert.rejects(addSenders(env, { business_id: 5, people: [{ first_name: 'Dana', last_name: 'Lee', email: 'dana@adaptify.com', phone: '5125550142' }, { first_name: 'Dana', last_name: 'Lee', email: 'DANA@adaptify.com', phone: '5125550142' }] }), /twice/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM senders').get().n, 0);
});
test('one profile is checked and tidied the same way', async () => {
  const { env } = setup();
  await assert.rejects(saveSender(env, { first_name: 'Dana', last_name: 'Lee', email: 'dana@adaptify.com', phone: '555-0142' }), /7 digits/);
  const s = (await body(saveSender(env, { first_name: 'Dana', last_name: 'Lee', email: 'DANA@adaptify.com', phone: '512 555 0142' }))).sender;
  assert.deepEqual([s.email, s.phone, s.label], ['dana@adaptify.com', '(512) 555-0142', 'Dana Lee']);
});
