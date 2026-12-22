// Overview numbers: computed from the same data the Leads, Campaigns and Manual pages show.
import test from 'node:test';
import assert from 'node:assert/strict';
import { overviewStats, ptDayStarts, hasForm } from '../public/shared/overview.js';
import { ptClock } from '../public/shared/deck.js';

const NOW = Date.parse('2026-12-19T20:00:00Z');   // 12:00 PM Pacific
const H = 3600e3;

test('lead counts: total, with a form, ready to contact, reached, replied', () => {
  const leads = [
    { status: 0, form_status: 0 }, { status: 0, form_status: 1 }, { status: 0, form_status: 2 }, { status: 0, form_status: 3 },
    { status: 1, form_status: 0 }, { status: 2, form_status: 0 }, { status: 2, form_status: 2 }, { status: 3, form_status: 0 },
    { status: 4, form_status: 0 }, { status: 4, form_status: 4 },
  ];
  const s = overviewStats({ leads, now: NOW });
  assert.equal(s.total, 10);
  assert.equal(s.withForm, 6, 'open (0) and CAPTCHA (1) forms count, not none/unchecked/needs-browser');
  assert.equal(s.ready, 2, 'New and has a form');
  assert.equal(s.reached, 4, 'Contacted or Replied');
  assert.equal(s.replied, 2);
  assert.equal(s.replyRate, 0.5);
  assert.deepEqual(s.status, [4, 1, 2, 1, 2]);
  assert.equal(hasForm({ form_status: 4 }), false);
});

test('leads added per Pacific day: today and the 13 days before, oldest first', () => {
  const starts = ptDayStarts(NOW, 14);
  assert.equal(starts.length, 14);
  for (const b of starts) assert.equal(ptClock(b).hour, 0, 'each starts at Pacific midnight');
  assert.equal(ptClock(starts[13]).day, '2026-12-19');
  const leads = [
    { status: 0, created_at: NOW - 1 * H },            // today
    { status: 0, created_at: starts[13] },            // today, exactly midnight
    { status: 0, created_at: starts[13] - 1 },        // yesterday, last millisecond
    { status: 0, created_at: starts[0] + 5 * H },     // 13 days ago
    { status: 0, created_at: starts[0] - 1 },         // before the window: not counted
  ];
  const s = overviewStats({ leads, now: NOW });
  assert.equal(s.addedToday, 2);
  assert.equal(s.added[12], 1);
  assert.equal(s.added[0], 1);
  assert.equal(s.added.reduce((a, b) => a + b, 0), 4);
  assert.equal(s.addedWeek, 3);
});

test('day starts stay on midnight across a daylight-saving change', () => {
  const after = Date.parse('2026-03-10T19:00:00Z');   // two days after US clocks moved forward (Mar 8)
  for (const b of ptDayStarts(after, 5)) assert.equal(ptClock(b).hour, 0);
  const fall = Date.parse('2026-11-03T20:00:00Z');    // two days after they moved back (Nov 1)
  for (const b of ptDayStarts(fall, 5)) assert.equal(ptClock(b).hour, 0);
});

test('campaigns: sent forms, today, active first; archived left out of the list but kept in all-time sent; loading shows nothing yet', () => {
  const campaigns = [
    { id: 1, name: 'Paused one', status: 'paused', today: 0, daily_limit: 40, counts: { sent: 10, submitted: 5, sent_manual: 2, replied: 1, queued: 3 } },
    { id: 2, name: 'Live', status: 'active', today: 12, daily_limit: 0, counts: { sent: 100, submitted: 0, sent_manual: 4, replied: 3 }, job: { status: 'running' } },
    { id: 3, name: 'Old', status: 'archived', today: 0, counts: { sent: 999 } },
  ];
  const s = overviewStats({ campaigns, limits: { tool: { today: 12, cap: 2000 } }, manual: 7, now: NOW });
  assert.deepEqual(s.campaigns.map(c => c.id), [2, 1]);
  assert.deepEqual(s.campaigns.map(c => c.sent), [104, 17]);
  assert.equal(s.campaigns[0].sending, true);
  assert.equal(s.sentAll, 121 + 999, 'all time counts archived campaigns too, like the Campaigns page');
  assert.equal(s.activeCampaigns, 1);
  assert.equal(s.waiting, 0, 'only active campaigns have leads about to go out');
  assert.deepEqual([s.sentToday, s.cap, s.manual], [12, 2000, 7]);
  const loading = overviewStats({ now: NOW });
  assert.deepEqual([loading.campaigns, loading.sentToday, loading.activeCampaigns, loading.sentAll], [null, null, null, null]);
});

test('searches: only lead searches still running or starting, with progress by map areas', () => {
  const searches = [
    { id: 1, kind: 'search', name: 'A', status: 'running', n_areas: 200, areas_done: 50, done: 400, total: 900, form: 'form', qualified: 30, new: 80 },
    { id: 2, kind: 'search', name: 'B', status: 'queued', total: 10, done: 0, form: 'any', new: 0 },
    { id: 3, kind: 'search', name: 'C', status: 'done' },
    { id: 4, kind: 'outreach', name: 'Send', status: 'running' },
  ];
  const s = overviewStats({ searches, now: NOW });
  assert.deepEqual(s.searches.map(x => [x.id, x.pct, x.found]), [[1, 0.25, 30], [2, 0, 0]]);
});

test('ring number: short form, rounded down so it never shows more than was sent', async () => {
  const { compact } = await import('../public/shared/overview.js');
  assert.deepEqual([0, 999, 1000, 1234, 1999, 2000, 9999, 10000, 12500, 999999, 1200000].map(compact),
    ['0', '999', '1k', '1.2k', '1.9k', '2k', '9.9k', '10k', '12k', '999k', '1.2M']);
});
