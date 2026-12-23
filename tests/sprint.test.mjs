// The sprint on the Overview: changes made while LeadsHunter can't save are sent later, and are never lost or counted twice.
import test from 'node:test';
import assert from 'node:assert/strict';
import { d1 } from './helpers/d1.mjs';
import { clean, merge, same, saveSprint, saveWeek, addEntry, removeEntry, sprintView, countDays, formula, mondayOf, addDays } from '../public/shared/sprint.js';
import { syncSprint } from '../src/sprint.js';
import { outreachOverview } from '../src/outreach.js';

const START = '2030-03-04', T = Date.parse('2030-03-05T18:00:00Z');   // a Monday
const base = () => saveSprint({ sprints: [] }, { id: 'sprint1', start: START, weeks: 3, first: 7, target: 900, details: '', goals: [{ goal: 'First goal', hands: 10 }, { goal: '', hands: 10 }, { goal: '', hands: 10 }] }, T);
const view = (d, day = '2030-03-05') => sprintView(d.sprints.at(-1), day);

test('two browsers that both changed things while apart end up with everything', () => {
  const b = base();
  const one = addEntry(addEntry(b, 'sprint1', 0, 'hand', 0, T + 1), 'sprint1', 0, 'customer', 300, T + 2);
  const two = saveWeek(addEntry(b, 'sprint1', 0, 'hand', 0, T + 3), 'sprint1', 1, { goal: 'Second goal' }, T + 4);
  const m = merge(one, two);
  assert.ok(same(m, merge(two, one)));
  assert.ok(same(m, merge(m, one)));   // sent twice: nothing counted twice
  const v = view(m);
  assert.deepEqual([v.week.got, v.week.customers, v.money, v.weeks[1].goal, v.toGo], [2, 1, 300, 'Second goal', 8]);
});

test('a removed entry stays removed, and a later change wins even against a clock that runs ahead', () => {
  const b = addEntry(base(), 'sprint1', 0, 'hand', 0, T), id = b.sprints[0].log[0].id;
  assert.equal(view(merge(removeEntry(b, 'sprint1', id, T + 5), b)).week.got, 0);
  const ahead = saveWeek(b, 'sprint1', 0, { goal: 'From a fast clock' }, T + 9e8);
  assert.equal(view(merge(saveWeek(ahead, 'sprint1', 0, { goal: 'Now' }, T + 10), ahead)).week.goal, 'Now');
});

test('the week moves on by the calendar, or when it is closed early', () => {
  let d = base();
  assert.deepEqual([view(d).week.n, view(d).days.length, view(d).due], [7, 4, null]);
  assert.equal(view(d, '2030-03-08').due.n, 7);                       // from its fifth day: ready to close
  assert.deepEqual([view(d, '2030-03-11').week.n, view(d, '2030-03-11').due.n, view(d, '2030-03-11').late], [8, 7, true]);
  d = saveWeek(d, 'sprint1', 0, { closed: 1 }, T + 1);
  assert.deepEqual([view(d, '2030-03-08').week.n, view(d, '2030-03-08').due], [8, null]);
  d = saveWeek(saveWeek(d, 'sprint1', 1, { closed: 1 }, T), 'sprint1', 2, { closed: 1 }, T);
  assert.equal(view(d).done, true);
  assert.equal(view(base(), '2030-02-27').soon, true);
  assert.equal(view(base()).end, '2030-03-24');
});

test('changing the number of weeks keeps what came in', () => {
  const d = addEntry(base(), 'sprint1', 2, 'customer', 500, T);
  const short = saveSprint(d, { ...d.sprints[0], weeks: 2 }, T + 1);
  assert.equal(view(short).money, 500);
  assert.equal(view(saveSprint(short, { ...short.sprints[0], weeks: 5 }, T + 2)).weeks[2].money, 500);
});

test('dates across a year and daylight saving', () => {
  assert.equal(mondayOf('2030-03-10'), START); assert.equal(mondayOf(START), START);
  assert.equal(addDays('2029-12-31', 1), '2030-01-01');
  assert.equal(view(base(), '2030-03-11').days.length, 5);   // the Monday after clocks change
});

test('several people counted at once are one entry, and can be taken back together', () => {
  const d = addEntry(addEntry(base(), 'sprint1', 0, 'hand', 0, T, 8), 'sprint1', 0, 'hand', 0, T + 1), eight = d.sprints[0].log.find(e => e.n === 8);
  assert.equal(view(merge(d, d)).week.got, 9);
  assert.equal(view(removeEntry(d, 'sprint1', eight.id, T + 2)).week.got, 1);
  assert.equal(clean({ sprints: [{ id: 'abcd', start: START, log: [{ id: 'eeee', k: 'hand', n: -4 }] }] }).sprints[0].log[0].n, 1);
});

test('rubbish is left out', () => {
  assert.deepEqual(clean(null), { sprints: [] });
  assert.deepEqual(clean({ sprints: [null, 5, { id: '<b>', start: START }, { id: 'abcd', start: '2030-02-31' }] }), { sprints: [] });
  const s = clean({ sprints: [{ id: 'abcd', start: START, weeks: 99, target: -5, wk: { 0: { goal: 'x'.repeat(999) } }, log: [{ id: 'e' }, { id: 'eeee', w: 50, k: 'customer', amt: 'x' }] }] }).sprints[0];
  assert.deepEqual([s.weeks, s.target, s.wk[0].goal.length, s.log.length, s.log[0].amt], [12, 0, 160, 1, 0]);
});

test('the server merges, writes one row only when something changed, and sends it with the Campaigns data', async () => {
  const { db, env } = d1(); let writes = 0;
  const real = env.DB.prepare; env.DB.prepare = q => { if (/INSERT|UPDATE/.test(q)) writes++; return real(q); };
  const b = base(), one = addEntry(b, 'sprint1', 0, 'hand', 0, T + 1), two = addEntry(b, 'sprint1', 0, 'hand', 0, T + 2);
  await syncSprint(env, one);
  const r = await (await syncSprint(env, two)).json();
  assert.equal(view(r.sprint).week.got, 2); assert.equal(writes, 2);
  await syncSprint(env, one); assert.equal(writes, 2);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM meta WHERE k = 'sprint'").get().n, 1);
  const o = await (await outreachOverview(env)).json();
  assert.ok(same(o.sprint, r.sprint));
});

test('two saves at the same moment both stay', async () => {
  const { env } = d1(), b = base();
  await syncSprint(env, b);
  await Promise.all([1, 2, 3].map(i => syncSprint(env, addEntry(b, 'sprint1', 0, 'hand', 0, T + i))));
  assert.equal(view((await (await syncSprint(env, b)).json()).sprint).week.got, 3);
});

test('the daily number counts the days that count: no Friday or Saturday, and not today once sending is over', () => {
  const at = (day, hour) => countDays('2026-12-21', '2026-12-27', day, hour).map(d => +d.slice(8));   // Monday to Sunday
  assert.deepEqual(at('2026-12-21', 9), [21, 22, 23, 24, 27]);
  assert.deepEqual(at('2026-12-22', 18), [22, 23, 24, 27]);
  assert.deepEqual(at('2026-12-22', 19), [23, 24, 27]);
  assert.deepEqual(at('2026-12-25', 9), [27], 'on Friday only Sunday is left');
  assert.deepEqual(at('2026-12-27', 20), []);
  assert.deepEqual(at('2026-12-18', 9), [21, 22, 23, 24, 27], 'before the week starts');
});
test('the formula: from customers down to forms', () => {
  assert.deepEqual(formula(), { people: 20, forms: 6667 });
  assert.deepEqual(formula({ customers: 3, yes: 10, buy: 20 }), { people: 15, forms: 1500 });
  assert.deepEqual(formula({ customers: 1, yes: 4.5, buy: 5 }), { people: 20, forms: 4445 });
  assert.deepEqual(formula({ customers: 7, yes: 1000, buy: 100 }), { people: 7, forms: 7 });
});
