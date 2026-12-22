// Overview page numbers. Pure: every figure comes from what the app already has in the browser (the leads list, Search
// history, and the Campaigns data), so the page costs no extra reads and matches the Leads, Campaigns and Manual pages.
import { ptClock } from './deck.js';

// Lead status codes, as on the Leads page.
export const ST_NEW = 0, ST_IN_CAMPAIGN = 1, ST_CONTACTED = 2, ST_DNC = 3, ST_REPLIED = 4;
/** A contact form was found on the website: open (0) or behind a CAPTCHA (1). */
export const hasForm = l => l.form_status === 0 || l.form_status === 1;
const SENT_KEYS = ['sent', 'submitted', 'sent_manual'];

/** Start (ms) of each of the last `days` Pacific days, oldest first; the last one is today. Exact across daylight saving. */
export function ptDayStarts(now, days) {
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    let b = now - i * 86400e3;
    const h = ptClock(b).hour;
    b -= h * 3600e3;                                   // back to that day's midnight
    const h2 = ptClock(b).hour;                        // a daylight-saving day leaves us at 23:00 or 01:00
    if (h2 > 12) b += (24 - h2) * 3600e3; else b -= h2 * 3600e3;
    out.push(Math.floor(b / 60e3) * 60e3);
  }
  return out;
}

/**
 * @param {object} d
 * @param {Array} d.leads      the leads the Leads page shows
 * @param {Array} d.searches   Search history rows
 * @param {Array} d.campaigns  campaigns as the Campaigns page has them (null while loading)
 * @param {object} d.limits    { tool: { today, cap } } (null while loading)
 * @param {number} d.manual    forms waiting in the Manual queue
 */
export function overviewStats({ leads = [], searches = [], campaigns = null, limits = null, manual = 0, now = Date.now(), days = 14 }) {
  const status = [0, 0, 0, 0, 0];
  let withForm = 0, ready = 0, reached = 0;
  const starts = ptDayStarts(now, days), added = new Array(days).fill(0), first = starts[0];
  for (const l of leads) {
    const s = l.status | 0;
    if (s >= 0 && s < 5) status[s]++;
    const f = hasForm(l);
    if (f) withForm++;
    if (f && s === ST_NEW) ready++;
    if (s === ST_CONTACTED || s === ST_REPLIED) reached++;
    const t = l.created_at;
    if (t >= first) { let i = days - 1; while (i > 0 && t < starts[i]) i--; added[i]++; }
  }
  const replied = status[ST_REPLIED];
  const camps = campaigns ? campaigns.filter(c => c.status !== 'archived') : null;
  const sentOf = c => SENT_KEYS.reduce((n, k) => n + (c.counts?.[k] || 0), 0);
  const campRows = camps ? camps
    .map(c => ({ id: c.id, name: c.name, status: c.status, today: c.today || 0, limit: +c.daily_limit > 0 ? +c.daily_limit : 0, sent: sentOf(c), replied: c.counts?.replied || 0, queued: c.counts?.queued || 0, total: c.counts?.total || 0, manual: c.counts?.manual || 0, sending: !!(c.job && ['queued', 'running'].includes(c.job.status)) }))
    .sort((a, b) => (b.status === 'active') - (a.status === 'active') || b.today - a.today || b.sent - a.sent) : null;
  const active = (searches || []).filter(s => s.kind !== 'outreach' && (s.status === 'queued' || s.status === 'running'));
  return {
    total: leads.length, withForm, ready, reached, replied, status,
    replyRate: reached ? replied / reached : 0,
    added, addedDays: starts, addedToday: added[days - 1], addedWeek: added.slice(-7).reduce((a, b) => a + b, 0),
    sentToday: limits?.tool ? limits.tool.today || 0 : null, cap: limits?.tool ? limits.tool.cap || 0 : null,
    manual: manual || 0,
    waiting: campRows ? campRows.filter(c => c.status === 'active').reduce((n, c) => n + c.queued, 0) : null,   // leads the robot will write to next
    campaigns: campRows, activeCampaigns: campRows ? campRows.filter(c => c.status === 'active').length : null,
    // every campaign, archived ones too, so it matches "Sent all time" on the Campaigns page
    sentAll: campaigns ? campaigns.reduce((n, c) => n + sentOf(c), 0) : null,
    searches: active.map(s => ({ id: s.id, name: s.name, status: s.status, pct: s.n_areas ? s.areas_done / s.n_areas : s.total ? s.done / s.total : 0, found: s.form && s.form !== 'any' ? s.qualified : s.new, form: !!(s.form && s.form !== 'any') })),
  };
}

/** Short form for the ring's centre: 950, 1.2k, 2k, 10k, 1.2M. Rounded down, so it never shows more than was sent; the
 *  exact number is in the hover text. */
export const compact = v => (v < 1000 ? String(v) : v < 1e4 ? `${Math.floor(v / 100) / 10}k` : v < 1e6 ? `${Math.floor(v / 1000)}k` : `${Math.floor(v / 1e5) / 10}M`);
