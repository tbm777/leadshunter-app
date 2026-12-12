// Simulated days: the scheduler ticks every 10 minutes and each batch is sent at once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { paceAllowance, allowedNow, runnerSplit, PER_RUNNER, MAX_RUNNERS, profileCap, campaignCap, PROFILE_LIMIT } from '../src/pacing.js';

function simulateDay({ limit, startH, endH, pauseFrom = null, pauseTo = null }) {
  let sent = 0;
  const byHour = {};
  for (let m = 0; m < 24 * 60; m += 10) {
    const nowH = m / 60;
    if (pauseFrom != null && nowH >= pauseFrom && nowH < pauseTo) continue;
    const n = paceAllowance({ limit, sent, startH, endH, nowH });
    if (n) { sent += n; byHour[Math.floor(nowH)] = (byHour[Math.floor(nowH)] || 0) + n; }
  }
  return { sent, byHour };
}

test('1,000 a day over 9am-5pm: all sent, spread evenly, never a burst', () => {
  const { sent, byHour } = simulateDay({ limit: 1000, startH: 9, endH: 17 });
  assert.equal(sent, 1000);
  const hours = Object.keys(byHour).map(Number);
  assert.deepEqual(hours, [9, 10, 11, 12, 13, 14, 15, 16]);
  for (const h of hours) assert.ok(byHour[h] >= 115 && byHour[h] <= 135, `hour ${h}: ${byHour[h]}`);
});

test('100 a day: batches of at least 5, all sent by the end of the window', () => {
  let sent = 0, batches = [];
  for (let m = 0; m < 24 * 60; m += 10) {
    const n = paceAllowance({ limit: 100, sent, startH: 9, endH: 17, nowH: m / 60 });
    if (n) { batches.push(n); sent += n; }
  }
  assert.equal(sent, 100);
  assert.ok(batches.every(b => b >= 5), batches.join(','));
  assert.ok(batches.length >= 15 && batches.length <= 20, `${batches.length} batches`);
});

test('nothing outside the window', () => {
  for (const nowH of [0, 8.9, 17, 23.5]) assert.equal(paceAllowance({ limit: 1000, sent: 0, startH: 9, endH: 17, nowH }), 0);
});

test('spread pace: after a 2-hour pause it catches up and still finishes', () => {
  const { sent } = simulateDay({ limit: 1000, startH: 9, endH: 17, pauseFrom: 11, pauseTo: 13 });
  assert.equal(sent, 1000);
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
  const { sent } = simulateDay({ limit: 300, startH: 10, endH: 12 });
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

