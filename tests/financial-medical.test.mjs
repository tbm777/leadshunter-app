// Financial Advisors and Medical Practices industries: the migration adds each once, the right businesses are kept by
// category or name, and big operators (hospitals, urgent care, chains, banks) are left out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { d1 } from './helpers/d1.mjs';
import { categoryAccepted, bigOperator } from '../public/shared/normalize.js';
import { acceptName } from '../src/names.js';

const row = name => d1().db.prepare('SELECT * FROM industries WHERE name = ?').get(name);
const checker = name => { const r = row(name); const cats = JSON.parse(r.categories), terms = JSON.parse(r.terms); return (cat, n, more = []) => categoryAccepted(cats, cat, more, n, terms, name); };

test('both industries exist once, at the end of the order', () => {
  const { db } = d1();
  for (const n of ['Financial Advisors', 'Medical Practices']) assert.equal(db.prepare('SELECT COUNT(*) AS c FROM industries WHERE name = ?').get(n).c, 1, n);
  const max = db.prepare('SELECT MAX(position) AS m FROM industries').get().m;
  assert.equal(row('Medical Practices').position, max);
  assert.equal(row('Financial Advisors').position, max - 1);
  assert.deepEqual(JSON.parse(row('Financial Advisors').terms).slice(0, 2), ['financial advisor', 'financial planner']);
  assert.deepEqual(JSON.parse(row('Medical Practices').terms).slice(0, 2), ['family doctor', 'internal medicine doctor']);
  assert.ok(JSON.parse(row('Medical Practices').categories).includes('Dermatologist'));
});

test('financial advisors are kept by category or name; banks and tax shops are not', () => {
  const ok = checker('Financial Advisors');
  assert.ok(ok('Financial planner', 'Smith & Co'));
  assert.ok(ok('Consultant', 'Oak Ridge Wealth Partners'));
  assert.ok(ok('Insurance agency', 'Jane Doe, CFP'));
  assert.ok(!ok('Bank', 'Bank of America Financial Center'));
  assert.ok(!ok('Financial consultant', 'First National Bank Wealth Management'));
  assert.ok(!ok('Credit union', 'Members Financial'));
  assert.ok(!ok('Accountant', 'Smith CPA'));
});

test('small doctor-run practices are kept by specialty category or name', () => {
  const ok = checker('Medical Practices');
  assert.ok(ok('Dermatologist', 'Austin Skin'));
  assert.ok(ok('Family practice physician', 'Hill Country Primary'));
  assert.ok(ok('Medical clinic', 'Smith Family Medicine'));
  assert.ok(ok('Women’s health clinic', 'Bloom'));   // curly apostrophe as Google writes it
  assert.ok(ok('Health consultant', 'Jane Smith, MD'));
  assert.ok(ok('Wellness center', 'Dr. Patel Concierge Medicine'));
  assert.ok(ok('Consultant', 'Lakeside Pediatrics'));
});

test('hospitals, health systems, urgent care, labs, chains, vets and dentists are left out', () => {
  const ok = checker('Medical Practices');
  assert.ok(!ok('Hospital', 'St. Mary Hospital'));
  assert.ok(!ok('Doctor', 'Riverside Medical Center'));
  assert.ok(!ok('Medical clinic', 'CareNow Urgent Care'));
  assert.ok(!ok('Medical clinic', 'Neighborhood Clinic', ['Urgent care center']));
  assert.ok(!ok('Family practice physician', 'Baylor Scott & White Clinic - Round Rock'));
  assert.ok(!ok('Medical clinic', 'MinuteClinic'));
  assert.ok(!ok('Medical laboratory', 'Quest Diagnostics'));
  assert.ok(!ok('Doctor', 'Atrium Health Family Medicine'));
  assert.ok(!ok('Veterinarian', 'Dr. Smith Animal Clinic'));
  assert.ok(!ok('Dentist', 'Dr. Lee DDS'));
  assert.ok(!ok('Chiropractor', 'Dr. Ray Chiropractic'));
  assert.ok(!ok('Medical supply store', 'Doctors Supply'));
  assert.ok(!ok('Restaurant', 'Doc’s Diner'));
  assert.ok(!ok('Spa', 'Serenity Spa'));
});

test('big-operator rules only apply to their own industry', () => {
  assert.equal(bigOperator('Roofers', 'Hospital', [], 'General Hospital'), false);
  assert.ok(categoryAccepted([], 'Hospital', [], 'Anything'));
  assert.ok(!categoryAccepted([], 'Hospital', [], 'Anything', [], 'Medical Practices'));
});

test('cleaned names keep their brand words', () => {
  assert.equal(acceptName('Family Medicine', 'Smith Family Medicine, PLLC'), null);
  assert.equal(acceptName('Smith Family Medicine', 'Smith Family Medicine, PLLC'), 'Smith Family Medicine');
  assert.equal(acceptName('Wealth Management', 'Oak Ridge Wealth Management LLC'), null);
  assert.equal(acceptName('Oak Ridge Wealth Management', 'Oak Ridge Wealth Management LLC'), 'Oak Ridge Wealth Management');
});
