// Deletes every lead (same as selecting all and pressing Delete leads): browsers drop them on their next sync.
// Leads never contacted are erased for good; a business you reached (Contacted, Do not contact, Replied, or a message
// sent) keeps a small hidden record so it's never emailed twice. Unsent campaign items, scheduled follow-ups and list
// memberships go too; sent history stays. Prints counts only.
const TOKEN = process.env.CLOUDFLARE_API_TOKEN, ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;
if (process.env.CONFIRM !== 'DELETE ALL LEADS') { console.log('Not confirmed: type DELETE ALL LEADS to run.'); process.exit(1); }
const cf = async (path, body) => { const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const j = await r.json(); if (!j.success) throw new Error(JSON.stringify(j.errors).slice(0, 300)); return j.result; };
const db = (await cf('/d1/database?name=leadshunter')).find(d => d.name === 'leadshunter');
const q = async (sql) => (await cf(`/d1/database/${db.uuid}/query`, { sql }))[0];
const before = (await q('SELECT COUNT(*) AS n FROM leads WHERE deleted = 0')).results[0].n;
const t = Date.now();
// Kept as a small record: the same fields as SLIM_SET in src/worker.js.
const SLIM_SET = `category = NULL, industry_id = NULL, address = NULL, city = NULL, region = NULL, postal = NULL, country = NULL,
  lat = NULL, lon = NULL, phone = NULL, website = NULL, rating = NULL, reviews = 0, hours = NULL, closed = 0, site_status = 3, site_ms = NULL,
  form_status = 3, form_url = NULL, captcha = NULL, platform = NULL, email = NULL, checked_at = NULL, notes = NULL, founded = NULL,
  chat = NULL, ads = NULL, tagmgr = NULL, short_name = NULL, name_src = NULL`;
const REACHED = "(status IN (2, 3, 4) OR id IN (SELECT lead_id FROM outreach WHERE sent_at IS NOT NULL))";
// New, unique sync numbers above the current counter so every browser sees the deletion.
const BASE = "(SELECT CAST(v AS INTEGER) FROM meta WHERE k = 'seq')";
await q(`INSERT INTO lead_purges (seq, id, at) SELECT ${BASE} + id, id, ${t} FROM leads WHERE deleted = 0 AND NOT ${REACHED}`);
const purged = `SELECT id FROM lead_purges WHERE at = ${t}`;
await q(`DELETE FROM outreach WHERE lead_id IN (${purged})`);
await q(`DELETE FROM outreach_events WHERE lead_id IN (${purged})`);
const erased = await q(`DELETE FROM leads WHERE id IN (${purged})`);
await q(`UPDATE leads SET ${SLIM_SET}, deleted = 1, seq = ${BASE} + id, updated_at = ${t} WHERE deleted = 0`);
await q("UPDATE meta SET v = CAST(MAX((SELECT COALESCE(MAX(seq), 0) FROM leads), (SELECT COALESCE(MAX(seq), 0) FROM lead_purges)) AS TEXT) WHERE k = 'seq' AND MAX((SELECT COALESCE(MAX(seq), 0) FROM leads), (SELECT COALESCE(MAX(seq), 0) FROM lead_purges)) > CAST(v AS INTEGER)");
const out = await q("DELETE FROM outreach WHERE status IN ('queued','manual','failed','skipped')");
await q('UPDATE outreach SET next_at = NULL WHERE next_at IS NOT NULL');
await q('DELETE FROM list_leads');
const after = (await q('SELECT COUNT(*) AS n FROM leads WHERE deleted = 0')).results[0].n;
console.log(`Leads deleted: ${before} (erased: ${erased.meta?.changes ?? '?'}, kept as small records: the rest; left: ${after}). Unsent campaign items removed: ${out.meta?.changes ?? '?'}.`);
