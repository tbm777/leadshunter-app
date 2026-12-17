// Law Firms industry: the migration adds it once, and law offices filed under other categories are kept by name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { d1 } from './helpers/d1.mjs';
import { categoryAccepted } from '../public/shared/normalize.js';
import { acceptName } from '../src/names.js';

test('the Law Firms industry exists with its terms and categories', () => {
  const { db } = d1();
  const rows = db.prepare("SELECT * FROM industries WHERE name = 'Law Firms'").all();
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.deepEqual(JSON.parse(r.terms).slice(0, 2), ['law firm', 'attorney']);
  const cats = JSON.parse(r.categories);
  for (const c of ['Law firm', 'Lawyer', 'Attorney', 'Personal injury attorney']) assert.ok(cats.includes(c), c);
  assert.equal(r.archived, 0);
  // Added at the end of the order at the time (industries added later come after it).
  assert.equal(r.position, db.prepare("SELECT MAX(position) AS m FROM industries WHERE id < ?").get(r.id).m + 1);
});

test('law offices are kept by category or by a name that says law', () => {
  const r = d1().db.prepare("SELECT categories, terms FROM industries WHERE name = 'Law Firms'").get();
  const cats = JSON.parse(r.categories), terms = JSON.parse(r.terms);
  const ok = (cat, name) => categoryAccepted(cats, cat, [], name, terms, 'Law Firms');
  assert.ok(ok('Personal injury attorney', 'Smith & Jones'));
  assert.ok(ok('Notary public', 'Smith Law Group'));
  assert.ok(ok('Consultant', 'Jane Doe, Attorney at Law'));
  assert.ok(ok('Business center', 'Austin Legal Partners'));
  assert.ok(!ok('Accountant', 'Smith & Jones CPA'));
  assert.ok(!ok('Restaurant', 'Lawson Grill'));
});

test('a cleaned law firm name keeps its brand words', () => {
  assert.equal(acceptName('Law Firm', 'The Law Firm of John Smith, PLLC'), null);
  assert.equal(acceptName('John Smith', 'The Law Firm of John Smith, PLLC'), 'John Smith');
  assert.equal(acceptName('Smith & Jones', 'Smith & Jones Personal Injury Attorneys Austin TX'), 'Smith & Jones');
});
