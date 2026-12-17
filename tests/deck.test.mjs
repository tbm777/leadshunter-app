// Campaign page dashboard: the math behind the status ring, the gauge, and today's pace chart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ringSegs, arcPath, ptClock, addSample, evenPace } from '../public/shared/deck.js';

test('ring segments share the circle in order, with gaps only between shown segments', () => {
  const s = ringSegs([50, 0, 25, 25], 100, 2);
  assert.deepEqual(s.map(x => x.off), [0, 50, 50, 75]);
  assert.deepEqual(s.map(x => x.len), [48, 0, 23, 23]);
  assert.deepEqual(ringSegs([7], 100, 4), [{ len: 100, off: 0 }]);          // a lone segment closes the ring
  assert.deepEqual(ringSegs([0, 0], 100, 2).map(x => x.len), [0, 0]);       // nothing yet: an empty ring
  assert.deepEqual(ringSegs([-3, 'x', 10], 50).map(x => x.len), [0, 0, 50]);
});

test('arcs start at the top and go clockwise, with the large-arc flag past half a turn', () => {
  assert.equal(arcPath(50, 50, 10, 0, 90), 'M50 40A10 10 0 0 1 60 50');
  assert.match(arcPath(80, 80, 64, -135, 135), /^M34\.75 125\.25A64 64 0 1 1 125\.25 125\.25$/);
});

test('the Pacific clock gives a fractional hour and the Pacific date', () => {
  const t = Date.UTC(2026, 11, 17, 22, 30);                 // 2:30 PM PST
  assert.deepEqual(ptClock(t), { hour: 14.5, day: '2026-12-17' });
  assert.equal(ptClock(Date.UTC(2026, 11, 18, 3, 0)).day, '2026-12-17');   // 7 PM PT is still the 17th
  assert.equal(ptClock(Date.UTC(2026, 6, 1, 16, 15)).hour, 9.25);          // summer time
});

test('pace samples add a point when the count moves or ten minutes pass, and never run backwards', () => {
  let s = addSample(null, 9, 0);
  assert.deepEqual(s, [[9, 0]]);
  s = addSample(s, 9.05, 0);                                  // same count, 3 minutes on: replaced, not added
  assert.deepEqual(s, [[9, 0]]);
  s = addSample(s, 9.1, 4);
  assert.equal(s.length, 2);
  s = addSample(s, 9.3, 4);                                   // 12 minutes, same count: a new point
  assert.equal(s.length, 3);
  assert.deepEqual(addSample(s, 8, 9), s);                    // the clock went back: ignored
  assert.deepEqual(addSample([['bad'], [10, 2]], 10.5, 3), [[10, 2], [10.5, 3]]);
  let many = [];
  for (let i = 0; i < 250; i++) many = addSample(many, i / 10, i);
  assert.equal(many.length, 200);
  assert.equal(many[199][1], 249);
});

test('even pace spreads the target over the sending hours', () => {
  assert.equal(evenPace(480, 7, 19, 13), 240);
  assert.equal(evenPace(480, 7, 19, 5), 0);
  assert.equal(evenPace(480, 7, 19, 21), 480);
  assert.equal(evenPace(480, 9, 9, 10), 0);
  assert.equal(evenPace(0, 7, 19, 12), 0);
});
