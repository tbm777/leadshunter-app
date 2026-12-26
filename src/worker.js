// LeadsHunter API Worker. Serves the app (static assets), the JSON API and the runner endpoints.
import { syncSprint } from './sprint.js';
import { buildCells } from '../public/shared/grid.js';
import * as O from './outreach.js';
import { pickName, aiNames, NAME_MODEL } from './names.js';
import { scorecard } from './scorecard.js';
import { usageHold, D1_LIMITS } from './usage-guard.js';
import { cleanWebsite, domainOf, isSharedDomain, isSocialHost, phoneE164, countryCode, categoryAccepted, parseAddress, prettyPhone } from '../public/shared/normalize.js';

const MAX_TASKS = 6000;              // map searches per search job
const STALE_MS = 15 * 60 * 1000;     // a running job with no heartbeat for this long is marked failed
const SESSION_DAYS = 30;
export const LEAD_COLS = ['id', 'seq', 'name', 'industry_id', 'city', 'region', 'country', 'rating', 'reviews', 'phone', 'website',
  'site_status', 'form_status', 'captcha', 'platform', 'email', 'status', 'closed', 'created_at', 'search_id', 'category', 'address',
  'postal', 'maps_url', 'notes', 'deleted', 'checked_at', 'form_url', 'site_ms', 'lat', 'lon', 'hours', 'founded', 'chat', 'ads', 'tagmgr', 'short_name'];
const COLS_SQL = LEAD_COLS.join(', ');
const PURGE_COLS = LEAD_COLS.map(c => (c === 'id' || c === 'seq' ? c : c === 'deleted' ? '1' : 'NULL')).join(', ');

export const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
});
const fail = (status, error) => json({ error }, status);
export class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const now = () => Date.now();

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    try {
      return await route(req, { ...env, ORIGIN: url.origin, CTX: ctx }, url, ctx);
    } catch (e) {
      if (e instanceof HttpError) return fail(e.status, e.message);
      console.error('API error', url.pathname, e && e.stack || e);
      // Cloudflare's free daily database allowance is used up: say so (the Manual queue and the extension keep marks in the browser).
      if (/D1/i.test(String(e && e.message)) && /limit|exceed|quota/i.test(String(e && e.message))) return fail(503, 'LeadsHunter has used up today’s Cloudflare database allowance. It resets at midnight UTC.');
      return fail(500, 'Something went wrong on the server. Try again in a moment.');
    }
  },
  async scheduled(_evt, env, ctx) {
    // Business names for messages, on their own so a problem elsewhere never holds them up.
    ctx.waitUntil(O.cleanPendingNames(env).catch(e => console.error('Name cleaning', e && e.message)));
    ctx.waitUntil((async () => {
      await reclaimStale(env);
      await O.settleJobs(env);
      ctx.waitUntil(resumeStopped(env).catch(e => console.error('Resume', e && e.message)));
      await O.recountDaily(env);
      // Scheduled runs have no request, so use the address saved when someone last used the app.
      const origin = (await env.DB.prepare("SELECT v FROM meta WHERE k = 'origin'").first())?.v || '';
      await O.runSchedules({ ...env, ORIGIN: origin });
    })());
  },
};

/* ------------------------------------------------------------------ routing */
async function route(req, env, url, ctx) {
  const p = url.pathname, m = req.method;
  if (p.startsWith('/api/runner/')) {
    await requireRunner(req, env);
    return runnerRoute(req, env, url);
  }
  if (p === '/api/login' && m === 'POST') return login(req, env);
  if (p === '/api/ext/sent' && m === 'POST') return O.extSent(env, await body(req));
  if (p === '/api/logout' && m === 'POST') return json({ ok: true }, 200, { 'set-cookie': cookie('', 0) });
  const session = await readSession(req, env);
  if (!session) return fail(401, 'Please sign in.');
  if (p === '/api/me') return json({ ok: true, configured: configCheck(env) });
  let mm;

  if (p === '/api/bootstrap' && m === 'GET') {
    ctx.waitUntil(env.DB.prepare("INSERT INTO meta (k, v) VALUES ('origin', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE meta.v IS NOT excluded.v").bind(url.origin).run().catch(() => {}));
    return bootstrap(env);
  }
  if (p === '/api/outreach' && m === 'GET') return O.outreachOverview(env);
  if (p === '/api/sprint' && m === 'POST') return syncSprint(env, await body(req));
  if (p === '/api/outreach/items' && m === 'GET') return O.listItems(env, url);
  if (p === '/api/outreach/bulk' && m === 'POST') return O.bulkItems(env, await body(req));
  if (p === '/api/lists' && m === 'GET') return O.getLists(env);
  if (p === '/api/lists' && m === 'POST') return O.saveList(env, await body(req));
  if ((mm = p.match(/^\/api\/lists\/(\d+)$/))) { if (m === 'PUT') return O.saveList(env, await body(req), +mm[1]); if (m === 'DELETE') return O.deleteList(env, +mm[1]); }
  if ((mm = p.match(/^\/api\/lists\/(\d+)\/leads$/)) && m === 'POST') return O.listLeads(env, +mm[1], await body(req));
  if (p === '/api/notes' && m === 'GET') return O.listNotes(env);
  if (p === '/api/notes' && m === 'POST') return O.saveNote(env, await body(req));
  if (p === '/api/notes/order' && m === 'PUT') return O.orderNotes(env, await body(req));
  if ((mm = p.match(/^\/api\/notes\/(\d+)\/copy$/)) && m === 'POST') return O.duplicateNote(env, +mm[1]);
  if ((mm = p.match(/^\/api\/notes\/(\d+)$/))) { if (m === 'PUT') return O.saveNote(env, await body(req), +mm[1]); if (m === 'DELETE') return O.deleteNote(env, +mm[1], { notes: url.searchParams.get('notes') }); }
  if ((mm = p.match(/^\/api\/outreach\/(\d+)$/)) && m === 'POST') return O.itemAction(env, +mm[1], await body(req));
  if (p === '/api/senders' && m === 'POST') return O.saveSender(env, await body(req));
  if (p === '/api/senders/bulk' && m === 'POST') return O.bulkSenders(env, await body(req));
  if (p === '/api/senders/many' && m === 'POST') return O.addSenders(env, await body(req));
  if (p === '/api/avatars' && m === 'POST') return O.saveAvatar(env, await body(req));
  if ((mm = p.match(/^\/api\/avatars\/(\d+)$/))) { if (m === 'PUT') return O.saveAvatar(env, await body(req), +mm[1]); if (m === 'DELETE') return O.deleteAvatar(env, +mm[1], { profiles: url.searchParams.get('profiles') }); }
  if (p === '/api/businesses' && m === 'POST') return O.saveBusiness(env, await body(req));
  if ((mm = p.match(/^\/api\/businesses\/(\d+)\/profiles$/)) && m === 'POST') return O.editBusinessProfiles(env, +mm[1], await body(req));
  if ((mm = p.match(/^\/api\/businesses\/(\d+)$/))) { if (m === 'PUT') return O.saveBusiness(env, await body(req), +mm[1]); if (m === 'DELETE') return O.deleteBusiness(env, +mm[1], { notes: url.searchParams.get('notes'), profiles: url.searchParams.get('profiles') }); }
  if ((mm = p.match(/^\/api\/senders\/(\d+)$/))) { if (m === 'PUT') return O.saveSender(env, await body(req), +mm[1]); if (m === 'DELETE') return O.archiveSender(env, +mm[1]); }
  if (p === '/api/campaigns' && m === 'POST') return O.saveCampaign(env, await body(req));
  if ((mm = p.match(/^\/api\/campaigns\/(\d+)$/))) { if (m === 'GET') return O.getCampaign(env, +mm[1], !url.searchParams.has('lite')); if (m === 'PUT') return O.saveCampaign(env, await body(req), +mm[1]); if (m === 'DELETE') return O.deleteCampaign(env, +mm[1], await body(req)); }
  if ((mm = p.match(/^\/api\/campaigns\/(\d+)\/steps$/)) && m === 'PUT') return O.saveSteps(env, +mm[1], await body(req));
  if ((mm = p.match(/^\/api\/campaigns\/(\d+)\/today$/)) && m === 'GET') return O.campaignToday(env, +mm[1]);
  if ((mm = p.match(/^\/api\/campaigns\/(\d+)\/variants$/)) && m === 'PUT') return O.saveVariants(env, +mm[1], await body(req));
  if ((mm = p.match(/^\/api\/campaigns\/(\d+)\/status$/)) && m === 'POST') return O.setCampaignStatus(env, +mm[1], await body(req));
  if ((mm = p.match(/^\/api\/campaigns\/(\d+)\/leads$/)) && m === 'POST') return O.addLeads(env, +mm[1], await body(req));
  if ((mm = p.match(/^\/api\/campaigns\/(\d+)\/remove$/)) && m === 'POST') return O.removeItems(env, +mm[1], await body(req));
  if ((mm = p.match(/^\/api\/campaigns\/(\d+)\/unsend$/)) && m === 'POST') return O.unsendItems(env, +mm[1], await body(req));
  if ((mm = p.match(/^\/api\/campaigns\/(\d+)\/run$/)) && m === 'POST') return O.runCampaign(env, +mm[1], await body(req));
  if ((mm = p.match(/^\/api\/campaigns\/(\d+)\/duplicate$/)) && m === 'POST') return O.duplicateCampaign(env, +mm[1], await body(req));
  if ((mm = p.match(/^\/api\/campaigns\/(\d+)\/batches$/)) && m === 'GET') return O.listBatches(env, +mm[1]);
  if ((mm = p.match(/^\/api\/campaigns\/(\d+)\/batches\/(\d+)$/)) && m === 'PUT') return O.saveBatch(env, +mm[1], +mm[2], await body(req));
  if ((mm = p.match(/^\/api\/campaigns\/(\d+)\/batches\/(\d+)\/remove$/)) && m === 'POST') return O.removeBatch(env, +mm[1], +mm[2]);
  if (p === '/api/industries' && m === 'POST') return saveIndustry(env, await body(req));
  if (p === '/api/industries/order' && m === 'PUT') return orderIndustries(env, await body(req));
  if ((mm = p.match(/^\/api\/industries\/(\d+)$/))) {
    if (m === 'PUT') return saveIndustry(env, await body(req), +mm[1]);
    if (m === 'DELETE') return archiveIndustry(env, +mm[1], 1);
  }
  if ((mm = p.match(/^\/api\/industries\/(\d+)\/restore$/)) && m === 'POST') return archiveIndustry(env, +mm[1], 0);
  if ((mm = p.match(/^\/api\/industries\/(\d+)\/categories$/)) && m === 'POST') return addCategory(env, +mm[1], await body(req));

  if (p === '/api/searches' && m === 'GET') return listSearches(env, url);
  if (p === '/api/searches' && m === 'POST') return createSearch(env, await body(req));
  if ((mm = p.match(/^\/api\/searches\/(\d+)$/)) && m === 'GET') return getSearch(env, +mm[1]);
  if (p === '/api/searches/clear' && m === 'POST') return clearSearches(env, await body(req));
  if ((mm = p.match(/^\/api\/searches\/(\d+)$/)) && m === 'DELETE') return deleteSearch(env, +mm[1]);
  if ((mm = p.match(/^\/api\/searches\/(\d+)\/cancel$/)) && m === 'POST') return cancelSearch(env, +mm[1]);
  if ((mm = p.match(/^\/api\/searches\/(\d+)\/retry$/)) && m === 'POST') return retrySearch(env, +mm[1]);
  if ((mm = p.match(/^\/api\/searches\/(\d+)\/continue$/)) && m === 'POST') return continueSearch(env, +mm[1], await body(req));
  if ((mm = p.match(/^\/api\/searches\/(\d+)\/excluded$/)) && m === 'GET') return listExcluded(env, +mm[1]);
  if (p === '/api/checks' && m === 'POST') return createCheck(env, await body(req));

  if (p === '/api/usage' && m === 'GET') return usage(env);
  if (p === '/api/scorecard' && m === 'GET') return json(await scorecard(env, Math.min(90, Math.max(1, +url.searchParams.get('days') || 7))));
  if (p === '/api/snapshot' && m === 'GET') return getSnapshot(env);
  // Backups made before a clean-up (stored apart from the database; the app never reads them back into Leads).
  if ((mm = p.match(/^\/api\/backups\/([\w.-]+\.csv)$/)) && m === 'GET') {
    const v = await env.KV.get('backup:' + mm[1], { type: 'stream' });
    if (!v) throw new HttpError(404, 'Backup not found.');
    return new Response(v, { encodeBody: 'manual', headers: { 'content-type': 'text/csv; charset=utf-8', 'content-encoding': 'gzip', 'content-disposition': `attachment; filename="${mm[1]}"`, 'cache-control': 'no-store' } });
  }
  if (p === '/api/changes' && m === 'GET') return getChanges(env, url);
  if ((mm = p.match(/^\/api\/leads\/(\d+)$/)) && m === 'PATCH') return patchLead(env, +mm[1], await body(req));
  if (p === '/api/leads/bulk' && m === 'POST') return bulkLeads(env, await body(req));
  if (p === '/api/leads/delete' && m === 'POST') return deleteLeads(env, await body(req));
  if ((mm = p.match(/^\/api\/leads\/(\d+)\/outreach$/)) && m === 'GET') return O.leadOutreach(env, +mm[1]);
  if (p === '/api/outreach/settings' && m === 'PUT') return O.saveOutreachSettings(env, await body(req));
  if ((mm = p.match(/^\/api\/outreach\/(\d+)\/shot$/)) && m === 'GET') return O.getShot(env, +mm[1]);
  if ((mm = p.match(/^\/api\/outreach\/(\d+)\/review$/)) && m === 'POST') return O.reviewItem(env, +mm[1], await body(req));

  if (p === '/api/views' && m === 'GET') return json({ views: (await env.DB.prepare('SELECT id, name, filters FROM views ORDER BY id').all()).results });
  if (p === '/api/views' && m === 'POST') return saveView(env, await body(req));
  if ((mm = p.match(/^\/api\/views\/(\d+)$/)) && m === 'DELETE') {
    await env.DB.prepare('DELETE FROM views WHERE id = ?').bind(+mm[1]).run();
    return json({ ok: true });
  }
  return fail(404, 'Not found.');
}

async function body(req) {
  try { return await req.json(); } catch { throw new HttpError(400, 'The request body was not valid JSON.'); }
}

function configCheck(env) {
  return { github: !!(env.GH_TOKEN && env.GH_REPO && !env.GH_REPO.startsWith('__')), runner: !!env.RUNNER_SECRET };
}

/* ------------------------------------------------------------------ auth */
const enc = new TextEncoder();
async function hmacKey(env) {
  const raw = await crypto.subtle.digest('SHA-256', enc.encode('lh-session:' + (env.RUNNER_SECRET || '') + ':' + (env.APP_PASSWORD || '')));
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
function cookie(value, maxAge) {
  return `lh_s=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}
async function safeEqual(a, b) {
  const [x, y] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  const u = new Uint8Array(x), v = new Uint8Array(y);
  let d = 0; for (let i = 0; i < u.length; i++) d |= u[i] ^ v[i];
  return d === 0 && a.length === b.length;
}
async function login(req, env) {
  if (!env.APP_PASSWORD) return fail(503, 'The app password is not set yet. Add the APP_PASSWORD secret and deploy again.');
  const ip = req.headers.get('cf-connecting-ip') || 'local';
  const key = 'login-fail:' + ip;
  const fails = +(await env.KV.get(key) || 0);
  if (fails >= 10) return fail(429, 'Too many wrong passwords. Wait 15 minutes and try again.');
  const { password } = await body(req);
  if (typeof password !== 'string' || !(await safeEqual(password, env.APP_PASSWORD))) {
    await env.KV.put(key, String(fails + 1), { expirationTtl: 900 });
    return fail(401, 'That password is not correct.');
  }
  const exp = now() + SESSION_DAYS * 864e5;
  const payload = b64u(enc.encode(JSON.stringify({ exp })));
  const sig = b64u(await crypto.subtle.sign('HMAC', await hmacKey(env), enc.encode(payload)));
  return json({ ok: true }, 200, { 'set-cookie': cookie(payload + '.' + sig, SESSION_DAYS * 86400) });
}
async function readSession(req, env) {
  const m = (req.headers.get('cookie') || '').match(/(?:^|;\s*)lh_s=([^;]+)/);
  if (!m) return null;
  const [payload, sig] = m[1].split('.');
  if (!payload || !sig) return null;
  try {
    const ok = await crypto.subtle.verify('HMAC', await hmacKey(env), unb64u(sig), enc.encode(payload));
    if (!ok) return null;
    const data = JSON.parse(new TextDecoder().decode(unb64u(payload)));
    return data.exp > now() ? data : null;
  } catch { return null; }
}
async function requireRunner(req, env) {
  const h = req.headers.get('authorization') || '';
  if (!env.RUNNER_SECRET || !h.startsWith('Bearer ') || !(await safeEqual(h.slice(7), env.RUNNER_SECRET))) throw new HttpError(401, 'Runner not authorised.');
}

/* ------------------------------------------------------------------ helpers */
/** Reserve n consecutive sequence numbers. D1 runs writes one at a time, so ranges never overlap. */
export async function reserveSeq(env, n) {
  const r = await env.DB.prepare("UPDATE meta SET v = CAST(v AS INTEGER) + ? WHERE k = 'seq' RETURNING CAST(v AS INTEGER) AS v").bind(n).first();
  return r.v - n + 1;
}
const parse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
function industryOut(r) {
  return { id: r.id, name: r.name, terms: parse(r.terms, []), categories: parse(r.categories, []), archived: !!r.archived, position: r.position || 0 };
}
/** Map areas finished: every split search adds to both done and total, and only areas already done get split. */
const areasDone = (r, params) => (params.nCells ? Math.max(0, Math.min(params.nCells, (r.done_tasks || 0) - ((r.total_tasks || 0) - params.nCells))) : 0);
/** Progress toward the lead limit: leads with a matching form when filtering by form, otherwise new leads. */
const limitGot = (r, params) => (params.form && params.form !== 'any' ? r.qualified || 0 : r.new_count || 0);
export function searchOut(r) {
  const params = parse(r.params, {});
  return {
    id: r.id, kind: r.kind, name: r.name, industry_id: r.industry_id, status: r.status, limit: r.limit_n,
    total: r.total_tasks, done: r.done_tasks, found: r.found, new: r.new_count, dup: r.dup, excluded: r.excluded, filtered: r.filtered || 0, qualified: r.qualified || 0,
    to_check: r.to_check, checked: r.checked, limit_reached: !!r.limit_reached, error: r.error, run_url: r.run_url,
    created_at: r.created_at, started_at: r.started_at, finished_at: r.finished_at, heartbeat_at: r.heartbeat_at,
    n_areas: params.nCells || 0, areas_done: areasDone(r, params), run_at: r.run_at || null, run_areas: r.run_areas || 0, run_got: r.run_got || 0,
    depth: params.depth ?? 0, emails: !!params.emails, signals: params.signals || ['years', 'chat', 'ads'], minReviews: params.minReviews || 0, maxReviews: params.maxReviews ?? null, website: params.website || 'any', form: params.form || 'any', locations: params.locationLabels || [], terms: params.terms || [], mapless: !!params.mapless, areas: Array.isArray(params.circles) && params.circles.length > 0,
  };
}
const SEARCH_COLS = 'id, kind, name, industry_id, params, status, limit_n, total_tasks, done_tasks, found, new_count, dup, excluded, filtered, qualified, to_check, checked, limit_reached, error, run_url, created_at, started_at, finished_at, heartbeat_at, run_at, run_areas, run_got';
export const inList = (n) => Array(n).fill('?').join(',');
export function chunk(arr, n) { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; }

/* ------------------------------------------------------------------ bootstrap, industries, views */
async function orderIndustries(env, b) {
  const ids = (Array.isArray(b.ids) ? b.ids : []).map(Number).filter(Number.isInteger).slice(0, 1000);
  for (let i = 0; i < ids.length; i += 100) await env.DB.batch(ids.slice(i, i + 100).map((id, j) => env.DB.prepare('UPDATE industries SET position = ? WHERE id = ?').bind(i + j + 1, id)));
  return json({ ok: true });
}
async function bootstrap(env) {
  const [ind, srch, hid, seq] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM industries ORDER BY position, name COLLATE NOCASE'),
    env.DB.prepare(`SELECT ${SEARCH_COLS} FROM searches WHERE hidden = 0 AND kind != 'outreach' ORDER BY id DESC LIMIT 60`),
    // Names of lead searches the list above leaves out. kind != 'outreach' uses a small index of lead searches, so the
    // sending runs (one row each) are never read here.
    env.DB.prepare('SELECT id, name FROM searches WHERE kind != \'outreach\' AND (hidden = 1 OR id <= (SELECT COALESCE(MIN(id), 0) FROM (SELECT id FROM searches WHERE hidden = 0 AND kind != \'outreach\' ORDER BY id DESC LIMIT 60)))'),
    env.DB.prepare("SELECT CAST(v AS INTEGER) AS v FROM meta WHERE k = 'seq'"),
  ]);
  return json({ industries: ind.results.map(industryOut), searches: srch.results.map(searchOut), hiddenNames: Object.fromEntries(hid.results.map(r => [r.id, r.name])), seq: seq.results[0]?.v || 0, config: configCheck(env), cols: LEAD_COLS });
}
function cleanList(v, max = 30) {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.map(x => String(x).trim()).filter(Boolean).map(x => x.slice(0, 80)))].slice(0, max);
}
async function saveIndustry(env, b, id) {
  const name = String(b.name || '').trim().slice(0, 60);
  const terms = cleanList(b.terms, 12), categories = cleanList(b.categories, 30);
  if (!name) throw new HttpError(400, 'Give the industry a name.');
  if (!terms.length) throw new HttpError(400, 'Add at least one search term.');
  try {
    if (id) await env.DB.prepare('UPDATE industries SET name = ?, terms = ?, categories = ? WHERE id = ?').bind(name, JSON.stringify(terms), JSON.stringify(categories), id).run();
    else id = (await env.DB.prepare('INSERT INTO industries (name, terms, categories, position, created_at) VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM industries), ?) RETURNING id').bind(name, JSON.stringify(terms), JSON.stringify(categories), now()).first()).id;
  } catch (e) {
    if (String(e).includes('UNIQUE')) throw new HttpError(409, `An industry called “${name}” already exists.`);
    throw e;
  }
  return json({ industry: industryOut(await env.DB.prepare('SELECT * FROM industries WHERE id = ?').bind(id).first()) });
}
async function archiveIndustry(env, id, archived) {
  await env.DB.prepare('UPDATE industries SET archived = ? WHERE id = ?').bind(archived, id).run();
  return json({ ok: true });
}
async function addCategory(env, id, b) {
  const row = await env.DB.prepare('SELECT * FROM industries WHERE id = ?').bind(id).first();
  if (!row) throw new HttpError(404, 'Industry not found.');
  const cats = cleanList([...parse(row.categories, []), String(b.category || '')], 40);
  await env.DB.prepare('UPDATE industries SET categories = ? WHERE id = ?').bind(JSON.stringify(cats), id).run();
  return json({ industry: industryOut({ ...row, categories: JSON.stringify(cats) }) });
}
async function saveView(env, b) {
  const name = String(b.name || '').trim().slice(0, 60);
  if (!name) throw new HttpError(400, 'Give the view a name.');
  const r = await env.DB.prepare('INSERT INTO views (name, filters, created_at) VALUES (?, ?, ?) RETURNING id').bind(name, JSON.stringify(b.filters || {}), now()).first();
  return json({ view: { id: r.id, name, filters: JSON.stringify(b.filters || {}) } });
}

/* ------------------------------------------------------------------ searches */
async function listSearches(env, url) {
  const limit = Math.min(200, +url.searchParams.get('limit') || 60);
  const r = await env.DB.prepare(`SELECT ${SEARCH_COLS} FROM searches WHERE hidden = 0 AND kind != 'outreach' ORDER BY id DESC LIMIT ?`).bind(limit).all();
  return json({ searches: r.results.map(searchOut) });
}
async function getSearch(env, id) {
  const r = await env.DB.prepare(`SELECT ${SEARCH_COLS} FROM searches WHERE id = ?`).bind(id).first();
  if (!r) throw new HttpError(404, 'Search not found.');
  return json({ search: searchOut(r) });
}
async function createSearch(env, b) {
  const ind = await env.DB.prepare('SELECT * FROM industries WHERE id = ?').bind(+b.industry_id).first();
  if (!ind) throw new HttpError(400, 'Pick an industry.');
  const terms = cleanList(b.terms, 12);
  if (!terms.length) throw new HttpError(400, 'Choose at least one search term.');
  const circles = (Array.isArray(b.circles) ? b.circles : [])
    .map(c => ({ lat: +c.lat, lon: +c.lon, r: Math.min(130, Math.max(1, +c.r)), country: countryCode(c.country, 'US') }))
    .filter(c => Number.isFinite(c.lat) && Number.isFinite(c.lon) && Math.abs(c.lat) <= 90 && Math.abs(c.lon) <= 180);
  if (!circles.length) throw new HttpError(400, 'Add at least one location.');
  let cells = buildCells(circles, terms.length);
  // With a lead limit the search stops early anyway: keep the first map searches (the largest cities) instead of refusing.
  if (cells.length > MAX_TASKS && +b.limit > 0) cells = cells.slice(0, MAX_TASKS);
  if (cells.length > MAX_TASKS) throw new HttpError(400, `This search needs ${cells.length.toLocaleString('en-US')} map searches, more than the ${MAX_TASKS.toLocaleString('en-US')} allowed in one go. Set a lead limit, or use fewer locations, a smaller area or fewer search terms.`);
  // Keeping only businesses with a (certain kind of) contact form needs a website and the form check.
  const form = ['form', 'open', 'captcha'].includes(b.form) ? b.form : 'any';
  if (form !== 'any') { b.website = 'yes'; b.depth = 2; }
  const depth = [0, 1, 2].includes(+b.depth) ? +b.depth : 2;
  const minReviews = Math.max(0, Math.floor(+b.minReviews || 0));
  const maxReviews = b.maxReviews === null || b.maxReviews === undefined || b.maxReviews === '' ? null : Math.max(0, Math.floor(+b.maxReviews));
  if (maxReviews !== null && maxReviews < minReviews) throw new HttpError(400, 'Max reviews is lower than min reviews.');
  const params = {
    terms, depth: b.website === 'no' ? 0 : depth, emails: b.website === 'no' ? false : !!b.emails, signals: Array.isArray(b.signals) ? ['years', 'chat', 'ads'].filter(k => b.signals.includes(k)) : ['years', 'chat', 'ads'], minReviews, maxReviews, website: ['yes', 'no'].includes(b.website) ? b.website : 'any', form, countries: [...new Set(circles.map(c => c.country))],
    locationLabels: cleanList(b.locationLabels, 50), nCells: 0,
    // The areas themselves, so Scrape more can search the map again after the search finished.
    circles: circles.map(c => ({ lat: +c.lat.toFixed(5), lon: +c.lon.toFixed(5), r: c.r, country: c.country })),
  };
  params.nCells = cells.length;
  const name = String(b.name || '').trim().slice(0, 80) || `${ind.name} search`;
  const limit = Math.max(0, Math.min(100000, Math.floor(+b.limit || 0)));
  const row = await env.DB.prepare(`INSERT INTO searches (kind, name, industry_id, params, cells, status, limit_n, total_tasks, created_at)
    VALUES ('search', ?, ?, ?, ?, 'queued', ?, ?, ?) RETURNING ${SEARCH_COLS}`)
    .bind(name, ind.id, JSON.stringify(params), JSON.stringify(cells), limit, cells.length, now()).first();
  return dispatchAndReturn(env, row);
}
async function createCheck(env, b) {
  const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(Number).filter(Number.isInteger))].slice(0, 20000);
  if (!ids.length) throw new HttpError(400, 'Select at least one lead.');
  const depth = b.form ? 2 : 1;
  const params = { ids, depth, emails: !!b.email, locationLabels: [] };
  const name = `Check ${ids.length.toLocaleString('en-US')} website${ids.length === 1 ? '' : 's'}`;
  const row = await env.DB.prepare(`INSERT INTO searches (kind, name, params, status, to_check, created_at) VALUES ('check', ?, ?, 'queued', ?, ?) RETURNING ${SEARCH_COLS}`)
    .bind(name, JSON.stringify(params), ids.length, now()).first();
  return dispatchAndReturn(env, row);
}
async function dispatchAndReturn(env, row, extra = {}) {
  const err = await dispatch(env, row.id);
  if (err) {
    await env.DB.prepare("UPDATE searches SET status = 'failed', error = ? WHERE id = ?").bind(err, row.id).run();
    row.status = 'failed'; row.error = err;
  }
  return json({ search: searchOut(row), ...extra }, err ? 502 : 201);
}
export async function dispatch(env, id) {
  if (env.DEV_NO_DISPATCH === '1') return null; // local testing only: the runner is started by hand
  if (!configCheck(env).github) return 'GitHub is not connected yet. Add the GH_TOKEN secret, deploy again, then press Retry.';
  const res = await fetch(`https://api.github.com/repos/${env.GH_REPO}/actions/workflows/runner.yml/dispatches`, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.GH_TOKEN}`, accept: 'application/vnd.github+json', 'user-agent': 'leadshunter-worker', 'x-github-api-version': '2022-11-28', 'content-type': 'application/json' },
    body: JSON.stringify({ ref: env.GH_REF || 'main', inputs: { job_id: String(id), api: env.ORIGIN || '' } }),
  });
  if (res.status === 204) return null;
  const text = (await res.text()).slice(0, 300);
  console.error('dispatch failed', res.status, text);
  let reason = '';
  try { reason = (JSON.parse(text).message || '').slice(0, 160); } catch { /* not JSON */ }
  if (res.status === 401) return `GitHub rejected GH_TOKEN as invalid or expired (${reason || 'Bad credentials'}). Create a new token, update the GH_TOKEN secret, run Deploy again, then press Retry.`;
  if (res.status === 403) return `GitHub refused to start the job (${reason || 'forbidden'}). Make sure GH_TOKEN has “Actions: Read and write” on ${env.GH_REPO}, then press Retry.`;
  if (res.status === 404) return `GitHub could not find the runner workflow or the repository ${env.GH_REPO} (${reason || 'not found'}). Make sure GH_TOKEN can access this repository, then press Retry.`;
  return `GitHub could not start the job (error ${res.status}). Press Retry in a minute.`;
}
export async function cancelSearch(env, id) {
  await env.DB.prepare("UPDATE searches SET status = 'cancelled', finished_at = ? WHERE id = ? AND status IN ('queued','running')").bind(now(), id).run();
  return getSearch(env, id);
}
/** When a job last showed signs of life: a queued job since it was queued (a resumed job keeps its first start time, which
 *  says nothing about the new run), a running one since its runner last checked in. */
export const lastSign = (r) => r.status === 'queued' ? r.created_at : (r.heartbeat_at || r.started_at || r.created_at);
/** Resume or retry a stopped search where it left off. The run before it is stopped first: GitHub runs one job's runs one
 *  after another, so a run that is still winding down would otherwise hold the new one at "Starting", and leads it was still
 *  saving would show up under a search that says it hasn't started. */
/**
 * A search whose machine stopped part way carries on by itself, so nobody has to notice and press Retry: at most twice,
 * within 3 hours. When Google limits requests it waits the hour first. Searches you cancelled are left alone.
 */
export async function resumeStopped(env, t = now()) {
  const rows = (await env.DB.prepare("SELECT id, status, error, params, finished_at FROM searches WHERE kind != 'outreach' ORDER BY id DESC LIMIT 5").all()).results;
  for (const r of rows) {
    if (r.status !== 'failed' || !r.finished_at || r.finished_at < t - 3 * 36e5) continue;
    const p = parse(r.params, {}), tries = +p.auto_resumed || 0, limited = /limiting requests/.test(r.error || '');
    if (tries >= 2 || (limited && r.finished_at > t - 36e5)) continue;
    if (!limited && !/stopped responding|did not start|runner crashed|Could not save/.test(r.error || '')) continue;   // a setting to fix: yours
    // The count is written first, so two checks at once can't both start it.
    const won = await env.DB.prepare("UPDATE searches SET params = json_set(params, '$.auto_resumed', ?) WHERE id = ? AND status = 'failed' AND COALESCE(json_extract(params, '$.auto_resumed'), 0) = ? RETURNING id").bind(tries + 1, r.id, tries).first();
    if (!won) continue;
    const origin = env.ORIGIN || (await env.DB.prepare("SELECT v FROM meta WHERE k = 'origin'").first())?.v || '';
    await retrySearch({ ...env, ORIGIN: origin }, r.id);
  }
}
export async function retrySearch(env, id) {
  const row = await env.DB.prepare(`SELECT ${SEARCH_COLS} FROM searches WHERE id = ?`).bind(id).first();
  if (!row) throw new HttpError(404, 'Search not found.');
  const stuck = ['running', 'queued'].includes(row.status) && now() - lastSign(row) > 5 * 60 * 1000;
  if (!['failed', 'cancelled'].includes(row.status) && !stuck) throw new HttpError(409, 'This search is still running. If it looks stuck, wait 5 minutes and press Retry again.');
  const t = now();
  // Queued first: from here on the old run's results are refused and it stops at its next check-in.
  await env.DB.prepare("UPDATE searches SET status = 'queued', error = NULL, finished_at = NULL, heartbeat_at = NULL, created_at = ? WHERE id = ?").bind(t, id).run();
  await cancelRun(env, row.run_url);
  // A search that keeps only leads with a form hid the candidates it hadn't checked yet when it stopped. Bring them back so
  // this run checks them (the same ones Scrape more brings back); without this a resumed search would skip them for good.
  const params = parse(row.params, {});
  if (row.kind === 'search' && params.form && params.form !== 'any' && row.finished_at) {
    const ids = (await env.DB.prepare('SELECT id FROM leads WHERE search_id = ? AND deleted = 1 AND checked_at IS NULL AND website IS NOT NULL AND updated_at <= ? LIMIT 20000').bind(id, row.finished_at).all()).results.map(r => r.id);
    if (ids.length) {
      let sq = await reserveSeq(env, ids.length);
      for (const part of chunk(ids.map(x => env.DB.prepare('UPDATE leads SET deleted = 0, seq = ?, updated_at = ? WHERE id = ? AND deleted = 1 AND checked_at IS NULL').bind(sq++, t, x)), 400)) await env.DB.batch(part);
    }
  }
  row.status = 'queued'; row.error = null; row.created_at = t; row.heartbeat_at = null; row.finished_at = null;
  return dispatchAndReturn(env, row);
}
/** Stop a job's earlier GitHub run if it is still going (best effort: a finished run answers 409, which is fine). */
export async function cancelRun(env, runUrl) {
  if (!configCheck(env).github || !runUrl) return false;
  const m = String(runUrl).match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/(\d+)/);
  if (!m || m[1].toLowerCase() !== String(env.GH_REPO).toLowerCase()) return false;
  try {
    const res = await fetch(`https://api.github.com/repos/${env.GH_REPO}/actions/runs/${m[2]}/cancel`, {
      method: 'POST', headers: { authorization: `Bearer ${env.GH_TOKEN}`, accept: 'application/vnd.github+json', 'user-agent': 'leadshunter-worker', 'x-github-api-version': '2022-11-28' },
    });
    return res.status === 202;
  } catch (e) { console.error('cancel run', e && e.message); return false; }
}
/** Raise a finished search's limit and let it continue: matches hidden because the limit was full come back first,
 *  candidates that were never checked get checked, and the map searches it hadn't done yet run (searches that stopped
 *  at their limit keep that list). Leads you deleted yourself stay deleted. */
async function continueSearch(env, id, b) {
  const row = await env.DB.prepare(`SELECT ${SEARCH_COLS}, json_array_length(cells) AS ncells FROM searches WHERE id = ?`).bind(id).first();
  if (!row || row.kind !== 'search') throw new HttpError(404, 'Search not found.');
  if (['queued', 'running'].includes(row.status)) throw new HttpError(409, 'This search is still running.');
  const limit = Math.min(100000, Math.floor(+b.limit || 0));
  if (!(limit > (row.limit_n || 0))) throw new HttpError(400, `Pick a number higher than the current limit of ${(row.limit_n || 0).toLocaleString('en-US')}.`);
  const params = parse(row.params, {});
  const filter = params.form && params.form !== 'any' ? params.form : null;
  const formOk = filter === 'open' ? 'form_status = 0' : filter === 'captcha' ? 'form_status = 1' : 'form_status IN (0, 1)';
  const t = now();
  let revived = 0, unchecked = [];
  if (filter) {
    // Matched the form filter but hidden because the limit was full: hidden in the same write as the check (updated_at = checked_at).
    const room = Math.max(0, limit - (row.qualified || 0));
    const a = room ? (await env.DB.prepare(`SELECT id FROM leads WHERE search_id = ? AND deleted = 1 AND checked_at IS NOT NULL AND updated_at = checked_at AND ${formOk} ORDER BY id LIMIT ?`).bind(id, room).all()).results : [];
    // Never checked: hidden when the search ended (before it finished). Checked on this run.
    unchecked = row.finished_at ? (await env.DB.prepare('SELECT id FROM leads WHERE search_id = ? AND deleted = 1 AND checked_at IS NULL AND website IS NOT NULL AND updated_at <= ? LIMIT 20000').bind(id, row.finished_at).all()).results : [];
    // The hidden matches alone fill the new limit: nothing to check, so the unchecked ones stay hidden.
    if ((row.qualified || 0) + a.length >= limit) unchecked = [];
    const ids = [...a, ...unchecked].map(r => r.id);
    if (ids.length) {
      let sq = await reserveSeq(env, ids.length);
      for (const part of chunk(ids.map(x => env.DB.prepare('UPDATE leads SET deleted = 0, seq = ?, updated_at = ? WHERE id = ?').bind(sq++, t, x)), 400)) await env.DB.batch(part);
    }
    revived = a.length;
  }
  const qualified = (row.qualified || 0) + revived;
  const reached = filter ? qualified >= limit : (row.new_count || 0) >= limit;
  // Map searches to run: the ones left (kept when the search stopped at its limit), or every area again from the saved
  // locations (places already in Leads are skipped). Searches from before locations were saved can't search the map again.
  let cellsSet = '', mapless = false, nCells = row.ncells || 0;
  if (!nCells && !reached) {
    if (Array.isArray(params.circles) && params.circles.length) {
      let cells = buildCells(params.circles, (params.terms || []).length || 1);
      if (cells.length > MAX_TASKS) cells = cells.slice(0, MAX_TASKS);
      nCells = cells.length;
      cellsSet = JSON.stringify(cells);
    } else mapless = true;
  }
  if (mapless !== !!params.mapless) { params.mapless = mapless || undefined; await env.DB.prepare('UPDATE searches SET params = ? WHERE id = ?').bind(JSON.stringify(params), id).run(); row.params = JSON.stringify(params); }
  if (cellsSet) await env.DB.prepare("UPDATE searches SET cells = ?, done_bits = '', total_tasks = ?, done_tasks = 0 WHERE id = ?").bind(cellsSet, nCells, id).run();
  if (!nCells && !unchecked.length) {
    if (!revived) throw new HttpError(409, 'This search ran before Scrape more existed, so its map areas weren\'t saved and it has nothing left to check. Use ⋯ → Run again with a higher limit: leads you already have are skipped.');
    const r = await env.DB.prepare(`UPDATE searches SET limit_n = ?, qualified = ?, limit_reached = ? WHERE id = ? RETURNING ${SEARCH_COLS}`).bind(limit, qualified, reached ? 1 : 0, id).first();
    return json({ search: searchOut(r), revived, unchecked: 0 });
  }
  const r = await env.DB.prepare(`UPDATE searches SET limit_n = ?, qualified = ?, limit_reached = ?, status = 'queued', error = NULL, finished_at = NULL, heartbeat_at = NULL, created_at = ? WHERE id = ? RETURNING ${SEARCH_COLS}`)
    .bind(limit, qualified, reached ? 1 : 0, t, id).first();
  if (reached) {   // the hidden matches alone filled the new limit: nothing to run
    const d = await env.DB.prepare(`UPDATE searches SET status = 'done', finished_at = ? WHERE id = ? RETURNING ${SEARCH_COLS}`).bind(t, id).first();
    return json({ search: searchOut(d), revived, unchecked: unchecked.length });
  }
  return dispatchAndReturn(env, r, { revived, unchecked: unchecked.length });
}
async function deleteSearch(env, id) {
  const row = await env.DB.prepare('SELECT status FROM searches WHERE id = ?').bind(id).first();
  if (!row) throw new HttpError(404, 'Search not found.');
  if (['queued', 'running'].includes(row.status)) throw new HttpError(409, 'Cancel this search before deleting it.');
  await env.DB.batch([
    env.DB.prepare('UPDATE searches SET hidden = 1, cells = \'[]\', done_bits = \'\' WHERE id = ?').bind(id),
    env.DB.prepare('DELETE FROM excluded WHERE search_id = ?').bind(id),
  ]);
  return json({ ok: true });
}
/** Delete search history at once, all of it or the searches picked (typed confirmation). Running searches stay; the leads they found stay in Leads. */
async function clearSearches(env, b) {
  if (String(b.confirm || '').trim() !== 'DELETE') throw new HttpError(400, 'Type DELETE to confirm.');
  // Only the searches you picked (ids), or all of them. Lists go in as JSON: one bound value, whatever their size.
  const ids = Array.isArray(b.ids) ? JSON.stringify([...new Set(b.ids.map(Number).filter(Number.isInteger))].slice(0, 5000)) : null;
  const done = `kind != 'outreach' AND hidden = 0 AND status NOT IN ('queued','running')${ids ? ' AND id IN (SELECT value FROM json_each(?))' : ''}`, bind = ids ? [ids] : [];
  const [ex, hid, left] = await env.DB.batch([
    env.DB.prepare(`DELETE FROM excluded WHERE search_id IN (SELECT id FROM searches WHERE ${done})`).bind(...bind),
    env.DB.prepare(`UPDATE searches SET hidden = 1, cells = '[]', done_bits = '' WHERE ${done} RETURNING id`).bind(...bind),
    env.DB.prepare("SELECT COUNT(*) AS n FROM searches WHERE kind != 'outreach' AND hidden = 0"),
  ]);
  return json({ deleted: hid.results.length, ids: hid.results.map(r => r.id), running: left.results[0].n });
}
async function listExcluded(env, id) {
  const r = await env.DB.prepare('SELECT place_id, name, category, address FROM excluded WHERE search_id = ? LIMIT 500').bind(id).all();
  return json({ excluded: r.results });
}
async function reclaimStale(env) {
  const t = now();
  await env.DB.batch([
    env.DB.prepare("UPDATE searches SET status = 'failed', error = 'The runner stopped responding. Nothing was lost; press Retry to continue where it stopped.', finished_at = ? WHERE status = 'running' AND COALESCE(heartbeat_at, started_at, created_at) < ?").bind(t, t - STALE_MS),
    // A send that claimed nothing and never started its runner (the request that made it stopped part way): close it quietly;
    // settleJobs then puts any leads it had taken back in the queue.
    env.DB.prepare("UPDATE searches SET status = 'cancelled', finished_at = ? WHERE kind = 'outreach' AND status = 'queued' AND to_check = 0 AND created_at < ?").bind(t, t - 120e3),
    env.DB.prepare("UPDATE searches SET status = 'failed', error = 'GitHub did not start the job within 15 minutes. Press Retry.', finished_at = ? WHERE status = 'queued' AND created_at < ?").bind(t, t - STALE_MS),
  ]);
}

/* ------------------------------------------------------------------ leads sync */
async function getSnapshot(env) {
  const r = await env.KV.getWithMetadata('snapshot', { type: 'stream' });
  if (!r || !r.value) return new Response(null, { status: 204 });
  const meta = r.metadata || {};
  // A snapshot saved before a fresh start (purge_floor) would bring back leads that are gone.
  const floor = +((await env.DB.prepare("SELECT v FROM meta WHERE k = 'purge_floor'").first())?.v || 0);
  if ((meta.seq || 0) < floor) { await r.value.cancel(); return new Response(null, { status: 204 }); }
  return new Response(r.value, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-seq': String(meta.seq || 0), 'x-count': String(meta.count || 0), 'x-full': String(meta.full || 0), 'x-cols': (meta.cols || LEAD_COLS).join(',') } });
}
export async function getChanges(env, url) {
  const since = Math.max(0, +url.searchParams.get('since') || 0);
  const limit = Math.min(5000, Math.max(1, +url.searchParams.get('limit') || 2000));
  // Erased leads come back as rows marked deleted (id and sync number only), so every browser drops them. A browser that
  // last synced before a fresh start (purge_floor) starts over: from the saved snapshot, then the changes after it.
  const floor = +((await env.DB.prepare("SELECT v FROM meta WHERE k = 'purge_floor'").first())?.v || 0);
  if (since > 0 && since < floor) return json({ cols: LEAD_COLS, rows: [], seq: 0, more: true, reset: true });
  const r = await env.DB.prepare(`SELECT ${COLS_SQL} FROM leads WHERE seq > ? UNION ALL SELECT ${PURGE_COLS} FROM lead_purges WHERE seq > ? ORDER BY seq LIMIT ?`).bind(since, since, limit).raw();
  const more = r.length === limit, last = r.length ? r[r.length - 1][1] : since;
  // Caught up: the browser now has every live lead, so it's past the floor even if no row carries that number.
  return json({ cols: LEAD_COLS, rows: r, seq: more ? last : Math.max(last, floor), more });
}
// 1 (in campaign) is set by campaigns only, never by hand.
const LEAD_STATUS = [0, 2, 3, 4];   // 4 = replied: stops follow-ups
async function patchLead(env, id, b) {
  const sets = [], vals = [];
  if (b.status !== undefined) { if (+b.status === 1) throw new HttpError(400, '“In campaign” is set automatically when you add a lead to a campaign.');
    if (!LEAD_STATUS.includes(+b.status)) throw new HttpError(400, 'Unknown status.');
    // Campaigns follow the lead's status (see coordinateLeadStatus). A form sent by mistake that goes back to the queue keeps the lead In campaign.
    b.co = await O.coordinateLeadStatus(env, [id], +b.status);
    sets.push('status = ?'); vals.push(b.co.requeued.size ? 1 : +b.status); }
  if (b.notes !== undefined) { sets.push('notes = ?'); vals.push(String(b.notes).slice(0, 5000)); }
  if (!sets.length) throw new HttpError(400, 'Nothing to change.');
  const seq = await reserveSeq(env, 1);
  const r = await env.DB.prepare(`UPDATE leads SET ${sets.join(', ')}, seq = ?, updated_at = ? WHERE id = ? RETURNING ${COLS_SQL}`).bind(...vals, seq, now(), id).raw();
  if (!r.length) throw new HttpError(404, 'Lead not found.');
  return json({ cols: LEAD_COLS, row: r[0], ...(b.co ? { requeued: b.co.requeued.size, removed: b.co.removed, marked: b.co.marked } : {}) });
}
async function bulkLeads(env, b) {
  const ids = [...new Set((b.ids || []).map(Number).filter(Number.isInteger))].slice(0, 20000);
  if (!ids.length || !LEAD_STATUS.includes(+b.status)) throw new HttpError(400, 'Select leads and a status.');
  const co = await O.coordinateLeadStatus(env, ids, +b.status), moved = co.requeued;
  let seq = await reserveSeq(env, ids.length);
  const t = now();
  const stmts = ids.map(id => env.DB.prepare('UPDATE leads SET status = ?, seq = ?, updated_at = ? WHERE id = ?').bind(moved.has(id) ? 1 : +b.status, seq++, t, id));
  for (const part of chunk(stmts, 400)) await env.DB.batch(part);
  return json({ ok: true, updated: ids.length, requeued: moved.size, removed: co.removed, marked: co.marked });
}

/** Delete leads. A lead you never contacted is erased for good, so a later search that finds the business again brings it
 *  in as a fresh scrape. A business you really reached (Contacted, Replied, Do not contact, or a message sent) keeps a
 *  small hidden record: its name, that mark, its Google Maps link and place id, and its website domain and phone as
 *  match keys, so it's never emailed twice; its reviews and other scraped details are cleared. Every browser drops the
 *  deleted leads on its next sync. Unsent campaign items and scheduled follow-ups go too; sent history stays. */
export async function deleteLeads(env, b) {
  const ids = [...new Set((b.ids || []).map(Number).filter(Number.isInteger))].slice(0, 20000);
  if (!ids.length) throw new HttpError(400, 'Select the leads to delete.');
  const found = [], sent = new Set();
  for (const part of chunk(ids, 90)) {
    found.push(...(await env.DB.prepare(`SELECT id, status FROM leads WHERE id IN (${inList(part.length)})`).bind(...part).all()).results);
    for (const r of (await env.DB.prepare(`SELECT DISTINCT lead_id FROM outreach WHERE lead_id IN (${inList(part.length)}) AND sent_at IS NOT NULL`).bind(...part).all()).results) sent.add(r.lead_id);
  }
  const keep = found.filter(l => REACHED.includes(l.status) || sent.has(l.id)).map(l => l.id), keepSet = new Set(keep);
  const erase = found.map(l => l.id).filter(id => !keepSet.has(id));
  let seq = found.length ? await reserveSeq(env, found.length) : 0;
  const t = now(), stmts = [];
  for (const id of keep) stmts.push(env.DB.prepare(`UPDATE leads SET ${SLIM_SET}, deleted = 1, seq = ?, updated_at = ? WHERE id = ?`).bind(seq++, t, id));
  for (const id of erase) stmts.push(env.DB.prepare('INSERT INTO lead_purges (seq, id, at) VALUES (?, ?, ?)').bind(seq++, id, t));
  for (const part of chunk(erase, 90)) {
    stmts.push(env.DB.prepare(`DELETE FROM outreach WHERE lead_id IN (${inList(part.length)})`).bind(...part));
    stmts.push(env.DB.prepare(`DELETE FROM outreach_events WHERE lead_id IN (${inList(part.length)})`).bind(...part));
    stmts.push(env.DB.prepare(`DELETE FROM list_leads WHERE lead_id IN (${inList(part.length)})`).bind(...part));
    stmts.push(env.DB.prepare(`DELETE FROM leads WHERE id IN (${inList(part.length)})`).bind(...part));
  }
  for (const part of chunk(keep, 90)) {
    stmts.push(O.keepSends(env, `o.lead_id IN (${inList(part.length)}) AND o.status IN ('queued','manual','failed','skipped')`, ...part));
    stmts.push(env.DB.prepare(`DELETE FROM outreach WHERE lead_id IN (${inList(part.length)}) AND status IN ('queued','manual','failed','skipped')`).bind(...part));
    stmts.push(env.DB.prepare(`UPDATE outreach SET next_at = NULL WHERE lead_id IN (${inList(part.length)}) AND next_at IS NOT NULL`).bind(...part));
    stmts.push(env.DB.prepare(`DELETE FROM list_leads WHERE lead_id IN (${inList(part.length)})`).bind(...part));
  }
  for (const part of chunk(stmts, 400)) await env.DB.batch(part);
  return json({ ok: true, deleted: found.length, erased: erase.length, kept: keep.length });
}
// Lead statuses that mean the business was really reached: 2 contacted, 3 do not contact, 4 replied.
const REACHED = [2, 3, 4];
// What a deleted lead you reached keeps: id, place_id, name, maps_url, domain, phone_e164, status, search_id, timestamps.
// Everything scraped (reviews, rating, hours, open or closed, website findings) and your notes are cleared.
export const SLIM_SET = `category = NULL, industry_id = NULL, address = NULL, city = NULL, region = NULL, postal = NULL, country = NULL,
  lat = NULL, lon = NULL, phone = NULL, website = NULL, rating = NULL, reviews = 0, hours = NULL, closed = 0, site_status = 3, site_ms = NULL,
  form_status = 3, form_url = NULL, captcha = NULL, platform = NULL, email = NULL, checked_at = NULL, notes = NULL, founded = NULL,
  chat = NULL, ads = NULL, tagmgr = NULL, short_name = NULL, name_src = NULL`;

/* ------------------------------------------------------------------ runner API */
async function runnerRoute(req, env, url) {
  const p = url.pathname, m = req.method;
  let mm;
  // Blacklist check (opt-in): the sender profiles to look up, and the result for each. A listed sender pauses its campaigns.
  if (p === '/api/runner/senders' && m === 'GET') return json({ senders: (await env.DB.prepare('SELECT id, email FROM senders WHERE archived = 0').all()).results });
  if (p === '/api/runner/blacklist' && m === 'POST') return O.blacklistResult(env, await body(req));
  // Try the name model on names the caller sends (the Names test workflow uses invented ones), plus progress counts.
  if (p === '/api/runner/names' && m === 'POST') {
    const b = await body(req), list = (b.names || []).slice(0, 80);
    let raw = null, err = null;
    if (list.length) { try { raw = env.AI ? await aiNames(env, list) : null; } catch (e) { err = String(e && e.message || e).slice(0, 200); } }
    const out = list.map((l, i) => { const f = pickName(raw ? raw[i] : undefined, l, !!raw); return { in: l.name, model: raw ? raw[i] : null, final: f.name, src: f.src }; });
    let cleaned = null; if (b.clean) { try { cleaned = await O.cleanPendingNames(env, 80); } catch (e) { cleaned = 'failed: ' + String(e && e.message).slice(0, 120); } }
    const c = await env.DB.prepare("SELECT COUNT(*) n, SUM(short_name IS NOT NULL) done, SUM(name_src = 'ai') ai, SUM(name_src = 'rules') rules, SUM(short_name IS NOT NULL AND short_name != name) changed FROM leads WHERE deleted = 0").first();
    return json({ model: NAME_MODEL, binding: !!env.AI, error: err, results: out, cleaned, leads: c });
  }
  if (p === '/api/runner/scorecard' && m === 'GET') return json(await scorecard(env, Math.min(90, Math.max(1, +url.searchParams.get('days') || 7))));
  // Results of the accuracy and delivery tests: a percentage and a sample size, nothing else.
  if (p === '/api/runner/score' && m === 'POST') {
    const b = await body(req);
    if (!['detection', 'fields', 'false_sent', 'seed'].includes(b.id)) throw new HttpError(400, 'Unknown score.');
    const v = { pct: Math.round(Math.max(0, Math.min(100, +b.pct || 0)) * 10) / 10, n: Math.max(0, Math.floor(+b.n || 0)), at: new Date().toISOString().slice(0, 10) };
    await env.DB.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').bind('score:' + b.id, JSON.stringify(v)).run();
    return json({ ok: true, ...v });
  }
  if (p === '/api/runner/export' && m === 'GET') {
    const after = Math.max(0, +url.searchParams.get('after') || 0);
    const limit = Math.min(5000, +url.searchParams.get('limit') || 3000);
    const r = await env.DB.prepare(`SELECT ${COLS_SQL} FROM leads WHERE id > ? AND deleted = 0 ORDER BY id LIMIT ?`).bind(after, limit).raw();
    return json({ cols: LEAD_COLS, rows: r });
  }
  if (p === '/api/runner/snapshot' && m === 'PUT') {
    const seq = +req.headers.get('x-seq') || 0, count = +req.headers.get('x-count') || 0;
    if (!req.body) throw new HttpError(400, 'Missing snapshot body.');
    await env.KV.put('snapshot', req.body, { metadata: { seq, count, cols: LEAD_COLS, at: now(), full: +req.headers.get('x-full') || 0 } });
    return json({ ok: true });
  }
  // The saved snapshot and the changes after it: the runner updates it from these instead of reading every lead again.
  if (p === '/api/runner/snapshot' && m === 'GET') return getSnapshot(env);
  if (p === '/api/runner/changes' && m === 'GET') return getChanges(env, url);
  if (!(mm = p.match(/^\/api\/runner\/jobs\/(\d+)(\/[a-z-]+)?$/))) throw new HttpError(404, 'Not found.');
  const id = +mm[1], action = mm[2] || '';
  const wantCells = action === '' && m === 'GET';
  const s = await env.DB.prepare(`SELECT id, kind, industry_id, params, done_bits, status, limit_n, new_count, qualified, done_tasks, total_tasks, created_at, started_at, campaign_id${wantCells ? ', cells' : ''} FROM searches WHERE id = ?`).bind(id).first();
  if (!s) throw new HttpError(404, 'Job not found.');
  const params = parse(s.params, {});

  if (action === '' && m === 'GET') {
    const ind = s.industry_id ? await env.DB.prepare('SELECT * FROM industries WHERE id = ?').bind(s.industry_id).first() : null;
    return json({ id: s.id, kind: s.kind, status: s.status, params, cells: parse(s.cells, []), done_bits: s.done_bits, limit: s.limit_n, new_count: s.new_count, categories: ind ? parse(ind.categories, []) : [] });
  }
  if (action === '/start' && m === 'POST') {
    const b = await body(req);
    if (['cancelled', 'done'].includes(s.status)) return json({ proceed: false, status: s.status });
    await env.DB.prepare("UPDATE searches SET status = 'running', started_at = COALESCE(started_at, ?), heartbeat_at = ?, run_url = ?, error = NULL, run_at = ?, run_areas = ?, run_got = ? WHERE id = ?")
      .bind(now(), now(), String(b.run_url || '').slice(0, 300), now(), areasDone(s, params), limitGot(s, params), id).run();
    return json({ proceed: true });
  }
  if (action === '/outreach' && m === 'GET') return O.runnerItems(env, s, params);
  if (action === '/outreach-start' && m === 'POST') return O.runnerStartItem(env, s, params, await body(req));
  if (action === '/outreach-result' && m === 'POST') return O.runnerResult(env, s, params, await body(req));
  if (action === '/shot' && m === 'PUT') return O.runnerShot(env, s, params, req, url);
  // A search or check that was resumed (queued again) or has ended no longer belongs to the run that is still posting:
  // its results are refused and it is told to stop, so nothing is added while the app says the search is starting.
  // The map searches and checks it couldn't save are done again by the new run.
  if ((action === '/cell' || action === '/checks') && m === 'POST' && s.kind !== 'outreach' && !OWNED.includes(s.status)) return json({ stop: true, status: s.status, refused: true });
  if (action === '/cell' && m === 'POST') return ingestCell(env, s, params, await body(req));
  // How many of these places earlier searches already put in Leads (reads only): a full map area that was covered before
  // isn't split into smaller searches again. Leads this search found itself don't count.
  if (action === '/known' && m === 'POST') {
    const b = await body(req);
    const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(x => String(x || '').trim().slice(0, 200)).filter(Boolean))].slice(0, 100);
    let known = 0;
    for (const part of chunk(ids, 90)) known += (await env.DB.prepare(`SELECT COUNT(*) AS n FROM leads WHERE place_id IN (${inList(part.length)}) AND search_id IS NOT ?`).bind(...part, s.id).first()).n;
    return json({ known });
  }
  if (action === '/checks' && m === 'POST') return ingestChecks(env, s, params, await body(req));
  if (action === '/pending-checks' && m === 'GET') {
    let rows;
    if (s.kind === 'check') {
      const ids = params.ids || [];
      rows = [];
      for (const part of chunk(ids, 90)) {
        const r = await env.DB.prepare(`SELECT id, website, site_status, form_status FROM leads WHERE id IN (${inList(part.length)}) AND website IS NOT NULL AND (checked_at IS NULL OR checked_at < ?)`).bind(...part, s.created_at).all();
        rows.push(...r.results);
      }
    } else {
      rows = (await env.DB.prepare('SELECT id, website, site_status, form_status FROM leads WHERE search_id = ? AND checked_at IS NULL AND website IS NOT NULL AND deleted = 0 LIMIT 20000').bind(id).all()).results;
    }
    return json({ leads: rows.map(r => [r.id, r.website]) });
  }
  if (action === '/heartbeat' && m === 'POST') {
    await env.DB.prepare('UPDATE searches SET heartbeat_at = ? WHERE id = ?').bind(now(), id).run();
    return json({ status: s.status });
  }
  if (action === '/finish' && m === 'POST') {
    const b = await body(req);
    // Resumed while this run was winding down: the new run owns the search now, so this one changes nothing.
    if (s.kind !== 'outreach' && s.status === 'queued') return json({ status: s.status, superseded: true });
    if (s.kind === 'search' && params.form && params.form !== 'any') {
      // Candidates that were never checked can't be shown as matching the form filter.
      const left = (await env.DB.prepare('SELECT id FROM leads WHERE search_id = ? AND checked_at IS NULL AND deleted = 0 LIMIT 5000').bind(id).all()).results;
      if (left.length) {
        let sq = await reserveSeq(env, left.length);
        const t = now();
        for (const part of chunk(left.map(r => env.DB.prepare('UPDATE leads SET deleted = 1, seq = ?, updated_at = ? WHERE id = ?').bind(sq++, t, r.id)), 400)) await env.DB.batch(part);
      }
    }
    if (s.kind === 'outreach') await O.runnerFinishOutreach(env, s, b);
    const status = s.status === 'cancelled' ? 'cancelled' : b.error ? 'failed' : 'done';
    await saveMetrics(env, s, params, b.metrics, status);
    await env.DB.prepare(`UPDATE searches SET status = ?, error = ?, finished_at = ?, heartbeat_at = ?${status === 'done' ? ", cells = CASE WHEN limit_reached THEN cells ELSE '[]' END, done_bits = CASE WHEN limit_reached THEN done_bits ELSE '' END" : ''} WHERE id = ?`).bind(status, b.error ? String(b.error).slice(0, 500) : null, now(), now(), id).run();
    if (status === 'done' && s.kind === 'outreach' && s.campaign_id && params.gap_ms) {
      const next = O.nextFastRun(env, s.campaign_id).catch(e => console.error('next run', e && e.message));
      if (env.CTX) env.CTX.waitUntil(next); else await next;
    }
    return json({ status });
  }
  throw new HttpError(404, 'Not found.');
}

/** Job states in which a search's runner may still save results (a cancel keeps what it was already sending). */
const OWNED = ['running', 'cancelled'];

/** Store a job's timing stats. Numbers and short keys only; anything else is dropped. */
async function saveMetrics(env, s, params, m, status) {
  if (!m || typeof m !== 'object') return;
  const clean = (v, depth = 0) => {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (typeof v === 'boolean') return v;
    if (typeof v === 'string') return v.slice(0, 40);
    if (Array.isArray(v)) return depth < 4 ? v.slice(0, 400).map(x => (typeof x === 'number' ? x : null)) : null;
    if (v && typeof v === 'object' && depth < 4) return Object.fromEntries(Object.entries(v).slice(0, 60).map(([k, x]) => [String(k).slice(0, 40), clean(x, depth + 1)]));
    return null;
  };
  const data = JSON.stringify(clean(m));
  if (data.length > 60000) return;
  try {
    await env.DB.prepare('INSERT OR REPLACE INTO job_metrics (job_id, kind, mode, campaign_id, started_at, finished_at, status, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(s.id, s.kind, params.mode || null, params.campaign_id || null, s.started_at || null, now(), status, data).run();
  } catch (e) { console.error('metrics', e); }
}

/* bitset helpers for finished cells */
function bitsFrom(b64, n) {
  const out = new Uint8Array(Math.ceil(n / 8));
  if (b64) { const raw = unb64u(b64); out.set(raw.subarray(0, out.length)); }
  return out;
}

/** US/Canada toll-free numbers are often shared by every location of a franchise, so they don't identify one business. */
const isTollFree = e164 => !!e164 && /^\+1(800|833|844|855|866|877|888)\d{7}$/.test(e164);

/** A business website, not just a Facebook, Instagram or Yelp page. */
function realSite(url) { if (!url) return false; try { return !isSocialHost(new URL(url).hostname); } catch { return false; } }

/** Is a business found again different enough to rewrite? Each rewrite costs several rows written, and one more review
 *  changes nothing you'd filter or sort by: a new phone, hours or closing always counts, ratings and reviews when they moved. */
export function worthUpdating(old, l) {
  if ((old.closed ? 1 : 0) !== l.closed || (!old.phone && l.phone) || (!old.phone_e164 && l.phone_e164) || (!old.hours && l.hours)) return true;
  const more = l.reviews - (old.reviews || 0);
  return more >= Math.max(5, (old.reviews || 0) * 0.1) || (l.rating != null && Math.abs(l.rating - (old.rating || 0)) >= 0.15);
}
/** Save the places found in one map search. Called once per cell by the runner, in order. */
export async function ingestCell(env, s, params, b) {
  const cellIdx = Math.floor(+b.cell);
  let nCells = params.nCells;
  if (!nCells) nCells = parse((await env.DB.prepare('SELECT cells FROM searches WHERE id = ?').bind(s.id).first()).cells, []).length;
  if (!(cellIdx >= 0 && cellIdx < nCells)) throw new HttpError(400, 'Unknown cell.');
  const bits = bitsFrom(s.done_bits, nCells);
  const already = bits[cellIdx >> 3] & (1 << (cellIdx & 7));
  const t = now();
  const ind = s.industry_id ? await env.DB.prepare('SELECT categories FROM industries WHERE id = ?').bind(s.industry_id).first() : null;
  const accepted = ind ? parse(ind.categories, []) : [];
  const fallbackCountry = countryCode(b.country, null) || (params.countries || ['US'])[0] || 'US';

  // Normalise and split accepted / excluded, dedupe inside the batch.
  const seenPid = new Set();
  const keep = [], excluded = [];
  let filtered = 0;
  for (const p of Array.isArray(b.places) ? b.places : []) {
    const pid = String(p.place_id || '').trim();
    const name = String(p.name || '').trim();
    if (!pid || !name || seenPid.has(pid)) continue;
    seenPid.add(pid);
    const website = cleanWebsite(p.website);
    const domain = domainOf(website);
    const country = countryCode(p.country, fallbackCountry);
    const parsed = p.city ? { city: p.city, region: p.region, postal: p.postal } : parseAddress(p.address, country);
    const category = p.category || (Array.isArray(p.categories) && p.categories[0]) || null;
    const lead = {
      place_id: pid.slice(0, 200), name: name.slice(0, 200), category: category ? String(category).slice(0, 100) : null,
      address: p.address ? String(p.address).slice(0, 300) : null, city: parsed.city || null, region: parsed.region || null, postal: parsed.postal || null, country,
      lat: Number.isFinite(+p.lat) ? +p.lat : null, lon: Number.isFinite(+p.lon) ? +p.lon : null,
      phone: p.phone ? prettyPhone(String(p.phone)).slice(0, 40) : null, phone_e164: phoneE164(p.phone, country),
      sharedPhone: isTollFree(phoneE164(p.phone, country)),
      website, domain: domain && !isSharedDomain(domain) ? domain : null,
      rating: Number.isFinite(+p.rating) && +p.rating > 0 ? Math.round(+p.rating * 10) / 10 : null,
      reviews: Math.max(0, Math.floor(+p.reviews || 0)), hours: p.hours ? String(p.hours).slice(0, 160) : null, maps_url: p.maps_url && /^https:\/\//i.test(String(p.maps_url)) ? String(p.maps_url).slice(0, 500) : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(name + (p.address ? ', ' + p.address : ''))}`, closed: p.closed ? 1 : 0,
    };
    if (!categoryAccepted(accepted, p.category, p.categories, name, params.terms, ind && ind.name)) excluded.push(lead);
    else if (lead.reviews < (params.minReviews || 0) || (params.maxReviews != null && lead.reviews > params.maxReviews)) filtered++;
    else if (params.website === 'yes' && !realSite(website)) filtered++;
    else if (params.website === 'no' && realSite(website)) filtered++;
    else keep.push(lead);
  }

  // Find existing leads by place id, domain or phone.
  const byPid = new Map(), domains = new Set(), phones = new Set();
  const pids = keep.map(l => l.place_id), doms = [...new Set(keep.map(l => l.domain).filter(Boolean))], phs = [...new Set(keep.filter(l => !l.sharedPhone).map(l => l.phone_e164).filter(Boolean))];
  for (const part of chunk(pids, 90)) {
    const r = await env.DB.prepare(`SELECT id, place_id, deleted, search_id, checked_at, rating, reviews, hours, closed, phone, phone_e164 FROM leads WHERE place_id IN (${inList(part.length)})`).bind(...part).all();
    for (const x of r.results) byPid.set(x.place_id, x);
  }
  for (const part of chunk(doms, 90)) {
    const r = await env.DB.prepare(`SELECT domain FROM leads WHERE domain IN (${inList(part.length)})`).bind(...part).all();
    for (const x of r.results) domains.add(x.domain);
  }
  for (const part of chunk(phs, 90)) {
    const r = await env.DB.prepare(`SELECT phone_e164 FROM leads WHERE phone_e164 IN (${inList(part.length)})`).bind(...part).all();
    for (const x of r.results) phones.add(x.phone_e164);
  }

  const formFilter = params.form && params.form !== 'any';
  // With a form filter the limit counts leads that pass the form check, so candidates aren't capped here.
  const remaining = !s.limit_n || formFilter ? Infinity : Math.max(0, s.limit_n - s.new_count);
  const inserts = [], updates = [], revives = [];
  let dup = 0;
  for (const l of keep) {
    const ex = byPid.get(l.place_id);
    // Found again by the same search after its website check hid it (no matching form, or past the limit): it's the same
    // lead, already counted and checked, so it isn't counted as new or checked again.
    if (ex && ex.deleted && ex.search_id === s.id && ex.checked_at != null) { dup++; continue; }
    if (ex && ex.deleted && inserts.length + revives.length < remaining) { revives.push(l); continue; }
    if (ex) { if (worthUpdating(ex, l)) updates.push(l); dup++; continue; }
    if ((l.domain && domains.has(l.domain)) || (l.phone_e164 && !l.sharedPhone && phones.has(l.phone_e164))) { dup++; continue; }
    if (inserts.length + revives.length >= remaining) continue;
    if (l.domain) domains.add(l.domain);
    if (l.phone_e164 && !l.sharedPhone) phones.add(l.phone_e164);
    inserts.push(l);
  }

  const stmts = [];
  const nSeq = inserts.length + updates.length + revives.length;
  let seq = nSeq ? await reserveSeq(env, nSeq) : 0;
  const depth = params.depth || 0;
  for (const l of inserts) {
    const site = l.website ? 3 : 4;
    stmts.push(env.DB.prepare(`INSERT INTO leads (seq, place_id, name, category, industry_id, address, city, region, postal, country, lat, lon, phone, phone_e164, website, domain, rating, reviews, hours, maps_url, closed, site_status, form_status, search_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(place_id) DO NOTHING RETURNING id, website`)
      .bind(seq++, l.place_id, l.name, l.category, s.industry_id, l.address, l.city, l.region, l.postal, l.country, l.lat, l.lon, l.phone, l.phone_e164, l.website, l.domain, l.rating, l.reviews, l.hours, l.maps_url, l.closed, site, l.website ? 3 : 2, s.id, t, t));
  }
  // Leads hidden by an earlier search's form filter come back as new for this search and get checked again.
  for (const l of revives) {
    // Found again after being hidden or deleted: everything comes from this fresh scrape (name, address, phone, website,
    // reviews, rating, hours, open or closed) and website findings start over (this search's options decide what's
    // collected, emails included). Only your own status and notes carry over, so a business you reached stays marked.
    stmts.push(env.DB.prepare(`UPDATE leads SET deleted = 0, search_id = ?, industry_id = ?, name = ?, category = ?, address = ?, city = ?, region = ?, postal = ?, country = ?,
        lat = ?, lon = ?, phone = ?, phone_e164 = ?, website = ?, domain = ?, rating = ?, reviews = ?, hours = ?, maps_url = ?, closed = ?, checked_at = NULL,
        site_status = ?, form_status = ?, site_ms = NULL, email = NULL, platform = NULL, form_url = NULL, captcha = NULL, founded = NULL, chat = NULL, ads = NULL, tagmgr = NULL,
        short_name = NULL, name_src = NULL, seq = ?, updated_at = ? WHERE place_id = ? RETURNING id, website`)
      .bind(s.id, s.industry_id, l.name, l.category, l.address, l.city, l.region, l.postal, l.country, l.lat, l.lon, l.phone, l.phone_e164, l.website, l.domain,
        l.rating, l.reviews, l.hours, l.maps_url, l.closed, l.website ? 3 : 4, l.website ? 3 : 2, seq++, t, l.place_id));
  }
  for (const l of updates) {
    // Only when something changed: rewriting an unchanged lead still costs a row written for it and each of its indexes.
    stmts.push(env.DB.prepare(`UPDATE leads SET rating = COALESCE(?1, rating), reviews = MAX(reviews, ?2), hours = COALESCE(?3, hours), closed = ?4, phone = COALESCE(phone, ?5), phone_e164 = COALESCE(phone_e164, ?6), seq = ?7, updated_at = ?8
        WHERE place_id = ?9 AND (rating IS NOT COALESCE(?1, rating) OR reviews < ?2 OR hours IS NOT COALESCE(?3, hours) OR closed IS NOT ?4 OR (phone IS NULL AND ?5 IS NOT NULL) OR (phone_e164 IS NULL AND ?6 IS NOT NULL))`)
      .bind(l.rating, l.reviews, l.hours, l.closed, l.phone, l.phone_e164, seq++, t, l.place_id));
  }
  for (const l of excluded.slice(0, 200)) {
    stmts.push(env.DB.prepare('INSERT OR IGNORE INTO excluded (search_id, place_id, name, category, address) VALUES (?, ?, ?, ?, ?)').bind(s.id, l.place_id, l.name, l.category, l.address));
  }
  const results = stmts.length ? await env.DB.batch(stmts) : [];
  const newLeads = [];
  for (let i = 0; i < inserts.length + revives.length; i++) {
    const r = results[i] && results[i].results && results[i].results[0];
    if (r) newLeads.push([r.id, r.website]);
  }

  const extra = Math.max(0, Math.floor(+b.extra || 0));
  bits[cellIdx >> 3] |= (1 << (cellIdx & 7));
  const newTotal = s.new_count + newLeads.length;
  const limitReached = !s.limit_n ? 0 : formFilter ? (s.qualified >= s.limit_n ? 1 : 0) : (newTotal >= s.limit_n ? 1 : 0);
  const toCheck = depth > 0 || params.emails ? newLeads.filter(x => x[1]).length : 0;
  await env.DB.prepare(`UPDATE searches SET found = found + ?, new_count = new_count + ?, dup = dup + ?, excluded = excluded + ?, filtered = filtered + ?,
      done_tasks = done_tasks + ?, total_tasks = total_tasks + ?, to_check = to_check + ?, done_bits = ?, limit_reached = MAX(limit_reached, ?), heartbeat_at = ? WHERE id = ?`)
    .bind(keep.length + excluded.length + filtered, newLeads.length, dup, excluded.length, filtered, already ? 0 : 1 + extra, extra, toCheck, b64u(bits), limitReached, t, s.id).run();
  const status = (await env.DB.prepare('SELECT status FROM searches WHERE id = ?').bind(s.id).first()).status;
  return json({ new_leads: depth > 0 || params.emails ? newLeads.filter(x => x[1]) : [], new: newLeads.length, dup, excluded: excluded.length, stop: !!limitReached || status === 'cancelled' });
}

const SITE = [0, 1, 2, 3, 4, 5, 6, 7], FORM = [0, 1, 2, 3, 4];
/** Website signals from a check: written only when the pages were read (a down site keeps what an earlier check found). */
function sigBind(g) {
  // Each signal is written only when the search asked for it (a skipped one is left out, or sent as null).
  const on = g && typeof g === 'object', yrOn = on && 'founded' in g ? 1 : 0, chatOn = on && g.chat != null ? 1 : 0, adsOn = on && g.ads != null ? 1 : 0;
  const yr = yrOn && Number.isInteger(+g.founded) && +g.founded >= 1850 && +g.founded <= new Date().getFullYear() ? +g.founded : null;
  return [yrOn, yr, chatOn, chatOn ? String(g.chat).slice(0, 40) : null, adsOn, adsOn ? String(g.ads).slice(0, 120) : null, adsOn, adsOn && g.tagmgr ? 1 : 0];
}
async function ingestChecks(env, s, params, b) {
  const items = (Array.isArray(b.results) ? b.results : []).filter(r => Number.isInteger(+r.id)).slice(0, 200);
  if (!items.length) return json({ ok: true });
  let seq = await reserveSeq(env, items.length);
  const t = now();
  const filter = s.kind === 'search' && params.form && params.form !== 'any' ? params.form : null;
  let qualified = 0;
  // Keep the count exact: matches past the limit stay hidden (a later search can bring them back).
  let room = filter && s.limit_n ? Math.max(0, s.limit_n - ((await env.DB.prepare('SELECT qualified FROM searches WHERE id = ?').bind(s.id).first()).qualified || 0)) : Infinity;
  const stmts = items.map(r => {
    const site = SITE.includes(+r.site) ? +r.site : 3;
    const form = r.form === null || r.form === undefined ? null : (FORM.includes(+r.form) ? +r.form : 3);
    let ok = !filter || (filter === 'form' && (form === 0 || form === 1)) || (filter === 'open' && form === 0) || (filter === 'captcha' && form === 1);
    if (filter && ok) { if (room > 0) { room--; qualified++; } else ok = false; }
    return env.DB.prepare(`UPDATE leads SET site_status = ?, site_ms = ?, form_status = COALESCE(?, form_status), form_url = COALESCE(?, form_url), captcha = ?,
        platform = COALESCE(?, platform), email = COALESCE(?, email), checked_at = ?, deleted = ?, seq = ?, updated_at = ?,
        founded = CASE WHEN ? THEN ? ELSE founded END, chat = CASE WHEN ? THEN ? ELSE chat END, ads = CASE WHEN ? THEN ? ELSE ads END, tagmgr = CASE WHEN ? THEN ? ELSE tagmgr END WHERE id = ?`)
      .bind(site, Number.isFinite(+r.ms) ? Math.round(+r.ms) : null, form, r.form_url ? String(r.form_url).slice(0, 500) : null,
        r.captcha ? String(r.captcha).slice(0, 40) : null, r.platform ? String(r.platform).slice(0, 40) : null,
        r.email ? String(r.email).slice(0, 200) : null, t, ok ? 0 : 1, seq++, t, ...sigBind(r.signals), +r.id);
  });
  stmts.push(env.DB.prepare('UPDATE searches SET checked = checked + ?, qualified = qualified + ?, heartbeat_at = ? WHERE id = ?').bind(items.length, qualified, t, s.id));
  await env.DB.batch(stmts);
  const cur = await env.DB.prepare('SELECT status, qualified, limit_n FROM searches WHERE id = ?').bind(s.id).first();
  const reached = !!(filter && cur.limit_n && cur.qualified >= cur.limit_n);
  if (reached) await env.DB.prepare('UPDATE searches SET limit_reached = 1 WHERE id = ?').bind(s.id).run();
  return json({ ok: true, stop: cur.status === 'cancelled' || reached });
}

/* ------------------------------------------------------------------ usage */
/** Midnight in Los Angeles, as a timestamp, for "today" in the app's time zone. */
export function ptMidnight(at = new Date()) {
  // The instant Pacific time reads 00:00 on today's Pacific date. Pacific is UTC-8 or UTC-7, so midnight is 07:00 or 08:00 UTC;
  // checking both is exact on daylight-saving days too (subtracting the clock time is an hour off on those days).
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  const [y, m, d] = day.split('-').map(Number);
  const hm = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  for (const off of [8, 7]) { const t = Date.UTC(y, m - 1, d, off); if (hm.format(new Date(t)) === '00:00') return t; }
  return Date.UTC(y, m - 1, d, 8);
}
async function cfGraphQL(env, query, variables, signal) {
  const res = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    signal, method: 'POST', headers: { authorization: `Bearer ${env.CF_ANALYTICS_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ query, variables }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || (data.errors && data.errors.length)) throw new Error((data.errors && data.errors[0] && data.errors[0].message) || `HTTP ${res.status}`);
  return data.data?.viewer?.accounts?.[0] || {};
}
const analyticsOn = env => !!env.CF_ANALYTICS_TOKEN && !!env.CF_ACCOUNT_ID && !env.CF_ACCOUNT_ID.startsWith('__');
const D1_QUERY = 'query($a:String!,$d:Date!){viewer{accounts(filter:{accountTag:$a}){rows:d1AnalyticsAdaptiveGroups(limit:1000,filter:{date_geq:$d,date_leq:$d}){sum{rowsRead rowsWritten readQueries writeQueries}}}}}';
const sumOf = (rows, f) => (rows || []).reduce((a, r) => a + (+r.sum?.[f] || 0), 0);
/** Database rows read and written on one UTC day, from Cloudflare (null when it isn't connected). Uses no database rows. */
export async function d1Today(env, day) {
  if (!analyticsOn(env)) return null;
  const r = await cfGraphQL(env, D1_QUERY, { a: env.CF_ACCOUNT_ID, d: day }, AbortSignal.timeout(6000));
  return { read: sumOf(r.rows, 'rowsRead'), written: sumOf(r.rows, 'rowsWritten') };
}
async function cloudflareUsage(env) {
  if (!analyticsOn(env)) return { connected: false };
  const day = new Date().toISOString().slice(0, 10); // Cloudflare's free limits reset at midnight UTC
  const vars = { a: env.CF_ACCOUNT_ID, d: day };
  const out = { connected: true, day, errors: [] };
  const run = async (key, q) => { try { out[key] = await cfGraphQL(env, q, vars); } catch (e) { out.errors.push(`${key}: ${e.message}`); } };
  await Promise.all([
    run('workers', 'query($a:String!,$d:Date!){viewer{accounts(filter:{accountTag:$a}){rows:workersInvocationsAdaptive(limit:1000,filter:{date_geq:$d,date_leq:$d}){sum{requests errors}}}}}'),
    run('d1', D1_QUERY),
    run('kv', 'query($a:String!,$d:Date!){viewer{accounts(filter:{accountTag:$a}){rows:kvOperationsAdaptiveGroups(limit:1000,filter:{date_geq:$d,date_leq:$d}){sum{requests} dimensions{actionType}}}}}'),
    // Workers AI (business-name cleaning): Neurons are what the free plan's daily allowance counts.
    run('ai', 'query($a:String!,$d:Date!){viewer{accounts(filter:{accountTag:$a}){rows:aiInferenceAdaptiveGroups(limit:1000,filter:{date_geq:$d,date_leq:$d}){count sum{totalNeurons totalInputTokens totalOutputTokens} dimensions{modelId errorCode}}}}}'),
  ]);
  const sum = sumOf;
  const res = { connected: true, day, errors: out.errors };
  if (out.workers) res.workerRequests = sum(out.workers.rows, 'requests'), res.workerErrors = sum(out.workers.rows, 'errors');
  if (out.d1) res.d1RowsRead = sum(out.d1.rows, 'rowsRead'), res.d1RowsWritten = sum(out.d1.rows, 'rowsWritten');
  if (out.kv) {
    const by = {}; for (const r of out.kv.rows || []) { const k = String(r.dimensions?.actionType || 'other').toLowerCase(); by[k] = (by[k] || 0) + (+r.sum?.requests || 0); }
    res.kvReads = by.read || 0; res.kvWrites = by.write || 0; res.kvOther = Object.entries(by).filter(([k]) => k !== 'read' && k !== 'write').reduce((a, [, v]) => a + v, 0);
  }
  if (out.ai) {
    const rows = out.ai.rows || [], failed = r => r.dimensions?.errorCode && String(r.dimensions.errorCode) !== '0';
    res.aiNeurons = sum(rows, 'totalNeurons');
    res.aiCalls = rows.reduce((a, r) => a + (+r.count || 0), 0);
    res.aiFailed = rows.filter(failed).reduce((a, r) => a + (+r.count || 0), 0);
    res.aiTokensIn = sum(rows, 'totalInputTokens'); res.aiTokensOut = sum(rows, 'totalOutputTokens');
  }
  return res;
}
async function githubUsage(env) {
  if (!configCheck(env).github) return { connected: false };
  const monthStart = new Date().toISOString().slice(0, 8) + '01';
  try {
    const res = await fetch(`https://api.github.com/repos/${env.GH_REPO}/actions/runs?per_page=100&created=%3E%3D${monthStart}`, { headers: { authorization: `Bearer ${env.GH_TOKEN}`, accept: 'application/vnd.github+json', 'user-agent': 'leadshunter-worker', 'x-github-api-version': '2022-11-28' } });
    if (!res.ok) return { connected: true, error: `GitHub said ${res.status}` };
    const data = await res.json();
    const today = ptMidnight();
    const out = { connected: true, runner: { runs: 0, minutes: 0, today: 0 }, deploy: { runs: 0, minutes: 0 }, total: data.total_count || 0 };
    for (const r of data.workflow_runs || []) {
      const mins = r.run_started_at && r.updated_at && r.status === 'completed' ? Math.max(0, (Date.parse(r.updated_at) - Date.parse(r.run_started_at)) / 60000) : 0;
      const bucket = r.name === 'Runner' ? out.runner : r.name === 'Deploy' ? out.deploy : null;
      if (!bucket) continue;
      bucket.runs++; bucket.minutes += mins;
      if (r.name === 'Runner' && Date.parse(r.created_at) >= today) out.runner.today++;
    }
    out.runner.minutes = Math.round(out.runner.minutes); out.deploy.minutes = Math.round(out.deploy.minutes);
    return out;
  } catch (e) { return { connected: true, error: e.message }; }
}
export async function usage(env) {
  // Lead totals are counted in the browser, which already holds every lead: counting them here read the whole table.
  const today = ptMidnight(), t = now();
  const searchQ = await env.DB.prepare("SELECT SUM(kind = 'search') AS searches, SUM(kind = 'check') AS checkJobs, COALESCE(SUM(CASE WHEN kind != 'outreach' THEN checked END), 0) AS checked, COALESCE(SUM(new_count), 0) AS added, SUM(kind = 'outreach') AS outreachJobs FROM searches WHERE created_at >= ? AND id > COALESCE((SELECT id FROM searches WHERE created_at < ? ORDER BY id DESC LIMIT 1), 0)").bind(today, today).all();   // walks back from the newest run and stops at yesterday's
  const [cloudflare, github, guard, names] = await Promise.all([cloudflareUsage(env), githubUsage(env), usageHold(env),
    env.DB.prepare("SELECT v FROM meta WHERE k = 'names:today'").first().then(r => { try { return JSON.parse(r.v); } catch { return null; } })]);
  return json({
    at: t, today: searchQ.results[0], names: names && names.day === new Date().toISOString().slice(0, 10) ? names : null,
    storage: { bytes: searchQ.meta?.size_after || null, limit: 500 * 1024 * 1024 },
    cloudflare, github, stop: guard.stop,
    limits: { workerRequests: 100000, d1RowsRead: D1_LIMITS.read, d1RowsWritten: D1_LIMITS.written, kvReads: 100000, kvWrites: 1000, aiNeurons: 10000 },
  });
}
