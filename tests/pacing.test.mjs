// Spread pace: whole days simulated with the pure planner (pacing.js), and with the real scheduler on the app's SQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { planRun, hourWeight, leadOffset, commonOffset, interleave, allowedNow, runnerSplit, planFast, speedOf, realSpeed, PER_RUNNER, MAX_RUNNERS, profileCap, campaignCap, PROFILE_LIMIT, GAP_MIN, BATCH_MAX } from '../src/pacing.js';

// A seeded random source, so a failing day can be replayed.
const rng = seed => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

/** A day of 10-minute checks: a run starts when its time has come, as the scheduler does. limitAt(h) and readyAt(h) can
 *  change through the day (leads added, a new limit); pause is [from, to). */
function simulateDay({ limit, ready, startH, endH, off = 0, seed = 1, pause = null, readyAt = null, fromH = 0 }) {
  const rand = rng(seed), runs = [];
  let sent = 0, nextAt = -1;
  for (let m = fromH * 60; m < 24 * 60; m += 10) {
    const h = m / 60;
    if (h < startH || h >= endH) continue;
    if (pause && h >= pause[0] && h < pause[1]) continue;
    if (h < nextAt) continue;
    const r = readyAt ? readyAt(h) : ready;
    const left = Math.max(0, Math.min(limit - sent, r - sent));
    const p = planRun({ left, nowH: h, endH, off, rand });
    if (p.n > 0) { runs.push({ h, n: p.n, gap: p.gapMin, spread: p.spreadMin }); sent += p.n; nextAt = h + (p.gapMin - 1) / 60; }
  }
  return { sent, runs };
}

test('a normal day: 300 ready, 7 AM to 10 PM, all sent in small irregular runs', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const { sent, runs } = simulateDay({ limit: 2400, ready: 300, startH: 7, endH: 22, seed });
    assert.equal(sent, 300, `seed ${seed}`);
    assert.ok(runs.length >= 15 && runs.length <= 45, `seed ${seed}: ${runs.length} runs`);
    assert.ok(runs.slice(0, -1).every(r => r.n >= 3 && r.n <= 22), `seed ${seed}: ${runs.map(r => r.n)}`);
    const gaps = runs.slice(1).map((r, i) => Math.round((r.h - runs[i].h) * 60));
    assert.ok(gaps.every(g => g >= 20), `seed ${seed}: gaps ${gaps}`);
    assert.ok(new Set(gaps).size >= 3, `seed ${seed}: gaps vary (${gaps})`);
    assert.ok(runs.at(-1).h < 22 && runs.every(r => r.h + r.spread / 60 <= 22 - 1 / 60), 'everything ends before the window closes');
  }
});

test('busier in business hours (in the leads\' time zone)', () => {
  let am = 0, lunch = 0, eve = 0;
  for (let seed = 1; seed <= 40; seed++) for (const r of simulateDay({ limit: 2400, ready: 400, startH: 7, endH: 22, seed }).runs) {
    if (r.h >= 9 && r.h < 11) am += r.n; else if (r.h >= 12 && r.h < 13) lunch += r.n; else if (r.h >= 19) eve += r.n;
  }
  assert.ok(am / 2 > lunch * 1.6, `per hour: 9-11 AM ${am / 2}, lunch ${lunch}`);
  assert.ok(am / 2 > eve / 3 * 2, `per hour: 9-11 AM ${am / 2}, evening ${eve / 3}`);
  // Leads on Eastern time: their 9 AM is 6 AM Pacific, so the Pacific morning is already their busy late morning.
  assert.ok(hourWeight(7 + 3) > hourWeight(7));
});

test('a late start (7:13 PM, 550 ready) is spread over the hours left, never one burst', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const { sent, runs } = simulateDay({ limit: 2400, ready: 550, startH: 7, endH: 22, fromH: 19 + 13 / 60, seed });
    assert.equal(sent, 550, `seed ${seed}`);
    assert.ok(runs.length >= 6, `seed ${seed}: ${runs.length} runs`);
    assert.ok(Math.max(...runs.map(r => r.n)) <= 160, `seed ${seed}: ${runs.map(r => r.n)}`);
    assert.ok(runs.every(r => r.spread >= 10 || r.h > 21.5), 'each run is spread over its gap');
  }
});

test('more ready than the daily limit: the limit is spread; fewer: the leads are', () => {
  const a = simulateDay({ limit: 120, ready: 2000, startH: 9, endH: 17, seed: 3 });
  assert.equal(a.sent, 120);
  assert.ok(a.runs.at(-1).h > 15, 'still sending late in the day');
  const b = simulateDay({ limit: 2000, ready: 120, startH: 9, endH: 17, seed: 3 });
  assert.equal(b.sent, 120);
  assert.ok(b.runs.at(-1).h > 15, 'the leads last the whole day, not just the morning');
});

test('a big day keeps runs as small as the window allows', () => {
  const { sent, runs } = simulateDay({ limit: 2400, ready: 2400, startH: 7, endH: 22, seed: 5 });
  assert.equal(sent, 2400);
  assert.ok(runs.slice(1).every((r, i) => Math.round((r.h - runs[i].h) * 60) <= 30), 'shortest gaps when there is a lot to send');
});

test('a small day: a few runs of at least 3, not many runs of 1', () => {
  const { sent, runs } = simulateDay({ limit: 40, ready: 10, startH: 9, endH: 17, seed: 2 });
  assert.equal(sent, 10);
  assert.ok(runs.length <= 4 && runs.slice(0, -1).every(r => r.n >= 3), runs.map(r => r.n).join(','));
});

test('leads added at noon raise the next runs a little, no burst', () => {
  const { sent, runs } = simulateDay({ limit: 2400, ready: 0, startH: 7, endH: 22, seed: 4, readyAt: h => (h < 12 ? 100 : 400) });
  assert.equal(sent, 400);
  const after = runs.filter(r => r.h >= 12);
  assert.ok(Math.max(...after.map(r => r.n)) <= 40, after.map(r => r.n).join(','));
});

test('a two-hour pause: no catch-up burst afterwards, and the day still finishes', () => {
  const { sent, runs } = simulateDay({ limit: 2400, ready: 300, startH: 7, endH: 22, seed: 6, pause: [11, 13] });
  assert.equal(sent, 300);
  const first = runs.find(r => r.h >= 13);
  assert.ok(first.n <= 30, `first run after the pause: ${first.n}`);
});

test('nothing outside the window, nothing in its last minutes', () => {
  assert.equal(planRun({ left: 100, nowH: 22, endH: 22 }).n, 0);
  assert.equal(planRun({ left: 100, nowH: 21.97, endH: 22 }).n, 0);
  assert.equal(planRun({ left: 0, nowH: 12, endH: 22 }).n, 0);
  const last = planRun({ left: 7, nowH: 21.75, endH: 22, rand: () => 0.5 });
  assert.equal(last.n, 7, 'the last run takes what is left today');
  assert.ok(last.spreadMin <= 13, 'and finishes 2 minutes before the window closes');
});

test('lead time zones: state, longitude, most common', () => {
  assert.equal(leadOffset('CA'), 0); assert.equal(leadOffset('New York'), 3); assert.equal(leadOffset('tx'), 2);
  assert.equal(leadOffset(null, -122.4), 0); assert.equal(leadOffset('', -74), 3); assert.equal(leadOffset('Bavaria', 11.5), null);
  assert.equal(commonOffset([{ region: 'CA' }, { region: 'NY' }, { region: 'NY' }]), 3);
  assert.equal(commonOffset([]), 0);
});

test('sender profiles take turns within a run', () => {
  const items = [1, 1, 1, 1, 2, 2, 2, 3, 3, 4].map((s, i) => ({ s, i }));
  const order = interleave(items, x => x.s).map(x => x.s);
  assert.equal(order.length, 10);
  assert.ok(order.every((s, i) => i === 0 || s !== order[i - 1]), order.join(''));
  assert.equal(GAP_MIN, 20); assert.equal(BATCH_MAX, 15);
});

test('fast pace: the work is split across runners that send at the same time', () => {
  assert.deepEqual(runnerSplit(0), []);
  assert.deepEqual(runnerSplit(40), [40]);
  assert.deepEqual(runnerSplit(250), [100, 100, 50]);
  assert.equal(runnerSplit(400).length, 4);                       // 400 forms: 4 runners, about 7 minutes
  assert.equal(runnerSplit(5000).length, MAX_RUNNERS);            // never more runners than allowed at once
  assert.equal(runnerSplit(5000, 3).length, 3);                   // only the runners still free
  assert.ok(runnerSplit(2000).every(n => n <= PER_RUNNER));
});

test('a short window still finishes', () => {
  const { sent } = simulateDay({ limit: 300, ready: 300, startH: 10, endH: 12 });
  assert.equal(sent, 300);
});

test('profile and campaign daily limits', () => {
  assert.equal(PROFILE_LIMIT, 40);
  assert.equal(profileCap(null), 40);                 // a profile without its own number gets the default
  assert.equal(profileCap(25), 25);
  assert.equal(campaignCap(0, [40, 40]), 80);         // automatic: the total of its profiles
  assert.equal(campaignCap(0, [null, 60, 25]), 125);
  assert.equal(campaignCap(50, [40, 40]), 50);        // a number you type replaces the automatic one
  assert.equal(campaignCap(0, []), 40);               // no profile yet
});

test('the tightest limit wins', () => {
  assert.equal(allowedNow({ pace: 21, campaignLeft: 500, senderLeft: 8, toolLeft: 900 }), 8);
  assert.equal(allowedNow({ pace: 21, campaignLeft: 500, senderLeft: 100, toolLeft: 0 }), 0);
});


test('fast pace: a steady speed, one runner up to 10 a minute, and 5 minutes between two forms of a profile', () => {
  assert.deepEqual([undefined, null, 0, '', 'x', 3, 7.6, 999].map(speedOf), [5, 5, 5, 5, 5, 3, 8, 20]);
  assert.deepEqual(planFast({ left: 1000, perMinute: 5, profiles: 132 }), { n: 100, parts: [100], gapMs: 12000, perProfile: 4 });
  assert.deepEqual(planFast({ left: 1000, perMinute: 20, profiles: 132 }), { n: 200, parts: [100, 100], gapMs: 6000, perProfile: 2 });
  assert.equal(realSpeed(5, 3), 0.6); assert.equal(planFast({ left: 1000, perMinute: 5, profiles: 3 }).n, 36, 'an hour of work at most');
  assert.deepEqual(planFast({ left: 0, perMinute: 5, profiles: 3 }).parts, []);
  const once = planFast({ left: 5000, perMinute: 5, profiles: 132, once: true });
  assert.deepEqual([once.n, once.parts.length, once.gapMs], [1200, 5, 60000], 'Send now: up to 4 hours');
  // Whatever is asked, the forms never start faster than the speed, and nothing planned is lost between the parts.
  for (let i = 0; i < 4000; i++) {
    const r = m => Math.floor(Math.random() * m), a = { left: r(3000), perMinute: 1 + r(20), profiles: 1 + r(200), once: r(2) === 1, free: 1 + r(12) }, p = planFast(a);
    assert.equal(p.parts.reduce((x, y) => x + y, 0), p.n); assert.ok(p.n <= a.left && p.parts.length <= a.free && p.parts.every(x => x > 0 && x <= 250), JSON.stringify([a, p]));
    if (p.n) { assert.ok(p.parts.length / (p.gapMs / 6e4) <= Math.min(a.perMinute, a.profiles / 5) * 1.001); assert.ok(p.perProfile * a.profiles >= p.n); }
  }
});
