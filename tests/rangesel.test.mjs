import test from 'node:test';
import assert from 'node:assert/strict';
import { clickSelect } from '../public/shared/rangesel.js';

const ids = [10, 11, 12, 13, 14, 15];
const has = (s) => [...s].sort((x, y) => x - y);

test('plain clicks toggle one row and move the anchor', () => {
  const sel = new Set();
  let a = clickSelect(ids, sel, null, 12, false);
  assert.deepEqual(has(sel), [12]); assert.equal(a, 12);
  a = clickSelect(ids, sel, a, 12, false);
  assert.deepEqual(has(sel), []); assert.equal(a, 12);
});

test('shift-click selects every row between the anchor and the click, either direction', () => {
  const sel = new Set();
  let a = clickSelect(ids, sel, null, 11, false);
  a = clickSelect(ids, sel, a, 14, true);
  assert.deepEqual(has(sel), [11, 12, 13, 14]); assert.equal(a, 14);
  const up = new Set();
  let b = clickSelect(ids, up, null, 14, false);
  clickSelect(ids, up, b, 11, true);
  assert.deepEqual(has(up), [11, 12, 13, 14]);
});

test('shift-click on a selected row clears the range', () => {
  const sel = new Set(ids);
  let a = clickSelect(ids, sel, null, 11, false);   // clears 11, anchor 11
  clickSelect(ids, sel, a, 14, true);               // 14 is on, so the range goes off
  assert.deepEqual(has(sel), [10, 15]);
});

test('rows outside the range keep their state', () => {
  const sel = new Set([15]);
  let a = clickSelect(ids, sel, null, 10, false);
  clickSelect(ids, sel, a, 12, true);
  assert.deepEqual(has(sel), [10, 11, 12, 15]);
});

test('ranges follow the order shown, not the id order', () => {
  const shown = [14, 10, 12, 11, 15];
  const sel = new Set();
  let a = clickSelect(shown, sel, null, 10, false);
  clickSelect(shown, sel, a, 11, true);
  assert.deepEqual(has(sel), [10, 11, 12]);
});

test('an anchor hidden by a filter, or no anchor, makes shift-click a plain click', () => {
  const sel = new Set();
  clickSelect(ids, sel, null, 13, true);
  assert.deepEqual(has(sel), [13]);
  const s2 = new Set();
  clickSelect(ids, s2, 99, 13, true);
  assert.deepEqual(has(s2), [13]);
});
