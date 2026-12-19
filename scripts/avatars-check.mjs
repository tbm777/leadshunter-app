// After the avatars migration: prints how many emails each avatar has, per business, and whether the businesses and the
// James profile the setup looks for were found. Counts, business names and avatar first names only: GitHub logs can
// be public. With DOMAIN set, also how many profiles of each business use that email domain.
const TOKEN = process.env.CLOUDFLARE_API_TOKEN, ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID;
const cf = async (method, path, body) => { const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const j = await r.json(); if (!j.success) throw new Error(JSON.stringify(j.errors)); return j.result; };
const db = (await cf('GET', '/d1/database?name=leadshunter')).find(d => d.name === 'leadshunter');
const q = async (sql) => (await cf('POST', `/d1/database/${db.uuid}/query`, { sql }))[0].results;
const [found] = await q(`SELECT
  (SELECT COUNT(*) FROM businesses WHERE lower(trim(name)) LIKE 'adaptify%') AS adaptify_businesses,
  (SELECT COUNT(*) FROM senders s JOIN businesses b ON b.id = s.business_id WHERE s.archived = 0 AND lower(trim(b.name)) LIKE 'adaptify%' AND lower(trim(s.first_name)) = 'james') AS james_profiles,
  (SELECT COUNT(DISTINCT business_id) FROM senders WHERE archived = 0 AND lower(email) LIKE '%@thebatmarketing.com') AS tbm_businesses,
  (SELECT COUNT(*) FROM senders WHERE archived = 0) AS active_profiles,
  (SELECT COUNT(*) FROM senders WHERE archived = 0 AND avatar_id IS NULL) AS profiles_in_no_avatar`);
console.log('Found:', JSON.stringify(found));
console.log('\nAvatar | business id | emails | 555-01xx phones');
for (const r of await q(`SELECT a.first_name, a.business_id, COUNT(s.id) AS emails, SUM(s.phone LIKE '%555-01__') AS placeholder
  FROM avatars a LEFT JOIN senders s ON s.avatar_id = a.id AND s.archived = 0 GROUP BY a.id ORDER BY a.business_id, a.position`)) console.log(`${r.first_name} | ${r.business_id} | ${r.emails} | ${r.placeholder ?? 0}`);
console.log('\nBusiness id | name | active profiles' + (process.env.DOMAIN ? ` | @${process.env.DOMAIN}` : ''));
const dom = String(process.env.DOMAIN || '').toLowerCase().replace(/[^a-z0-9.-]/g, '');
for (const r of await q(`SELECT b.id, b.name, (SELECT COUNT(*) FROM senders s WHERE s.business_id = b.id AND s.archived = 0) AS n${dom ? `, (SELECT COUNT(*) FROM senders s WHERE s.business_id = b.id AND s.archived = 0 AND lower(s.email) LIKE '%@${dom}') AS d` : ''} FROM businesses b ORDER BY b.position, b.id`)) console.log(`${r.id} | ${r.name} | ${r.n}${dom ? ` | ${r.d}` : ''}`);
if (dom) console.log(`Profiles with no business @${dom}: ${(await q(`SELECT COUNT(*) AS n FROM senders WHERE archived = 0 AND business_id IS NULL AND lower(email) LIKE '%@${dom}'`))[0].n}`);
