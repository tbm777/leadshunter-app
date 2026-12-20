// Writes the migration that sets up the first avatars:
//  - Adaptify: the existing James profile becomes the avatar James; Jessica and Lisa get 60 emails each.
//  - The Bat Marketing (the business whose profiles use @thebatmarketing.com): David gets 60 emails. The 24 David
//    profiles already there (david.anderson@ and so on) join him.
// scripts/data/<name>-emails.txt has one "email, Full Name" a line, so each email keeps its own name (Jess Morgan,
// Dave Miller), and <name>-phones.txt the phone for the email on the same line (all in the 555-0100 to 555-0199 range,
// which is reserved for fiction; the app lists them under "Placeholder phone" to replace). A new email becomes its own
// profile with the company, website, address and daily limit of a profile already in that business (James at Adaptify,
// David Anderson at The Bat Marketing). A profile already there joins and takes its name and phone from the lists.
//   node scripts/seed-avatars.mjs
// It only writes migrations/0059_seed_avatars.sql; the Deploy workflow applies it like any other migration.
// The SQL is safe to run more than once, and adds nothing for a business it can't find.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { normPhone, parseEmailList } from '../public/shared/senders.js';

const list = name => {
  const r = parseEmailList(readFileSync(new URL(`./data/${name}-emails.txt`, import.meta.url), 'utf8'));
  if (r.errors.length || r.repeats) throw new Error(`${name}-emails.txt: ${r.errors[0] ? `line ${r.errors[0].at}: ${r.errors[0].error}` : 'an email is listed twice'}`);
  if (r.entries.some(e => !e.first_name || !e.last_name)) throw new Error(`${name}-emails.txt: every email needs a full name.`);
  const phones = readFileSync(new URL(`./data/${name}-phones.txt`, import.meta.url), 'utf8').split('\n').map(x => x.trim()).filter(Boolean).map((x, i) => {
    const p = normPhone(x); if (p.error) throw new Error(`${name}-phones.txt line ${i + 1}: ${p.error}`); return p.value;
  });
  if (phones.length !== r.entries.length) throw new Error(`${name}: ${r.entries.length} emails but ${phones.length} phones.`);
  return r.entries.map((e, i) => ({ ...e, phone: phones[i] }));
};
const q = s => `'${String(s).replace(/'/g, "''")}'`;

// Each business is found by what's in it, not only its name, since names can be edited in the app.
const ADAPTIFY = "(SELECT id FROM businesses WHERE lower(trim(name)) LIKE 'adaptify%' ORDER BY lower(trim(name)) = 'adaptify' DESC, id LIMIT 1)";
const JAMES = `(SELECT id FROM senders WHERE archived = 0 AND business_id = ${ADAPTIFY} AND lower(trim(first_name)) = 'james' ORDER BY id LIMIT 1)`;
const TBM = "(SELECT business_id FROM senders WHERE archived = 0 AND business_id IS NOT NULL AND lower(email) LIKE '%@thebatmarketing.com' ORDER BY lower(email) = 'david.anderson@thebatmarketing.com' DESC, id LIMIT 1)";
const TBM_TPL = `(SELECT id FROM senders WHERE archived = 0 AND business_id = ${TBM} AND lower(email) LIKE '%@thebatmarketing.com' ORDER BY lower(email) = 'david.anderson@thebatmarketing.com' DESC, lower(trim(first_name)) = 'david' DESC, id LIMIT 1)`;
export const AVATARS = [
  { first: 'Jessica', emails: list('jessica'), biz: ADAPTIFY, tpl: JAMES, position: 2 },
  { first: 'Lisa', emails: list('lisa'), biz: ADAPTIFY, tpl: JAMES, position: 3 },
  { first: 'David', emails: list('david'), biz: TBM, tpl: TBM_TPL, position: 1 },
];

export function seedSql() {
  const NOW = "CAST(strftime('%s','now') AS INTEGER) * 1000";
  const AV = (biz, n) => `(SELECT id FROM avatars WHERE business_id = ${biz} AND lower(first_name) = ${q(n.toLowerCase())} ORDER BY id LIMIT 1)`;
  const seen = new Set();
  const parts = AVATARS.map((a, i) => {
    for (const e of a.emails) { if (seen.has(e.email)) throw new Error(`${e.email} is in two lists.`); seen.add(e.email); }
    const rows = q(JSON.stringify(a.emails.map(e => [e.email, e.phone, e.first_name, e.last_name])));
    const F = q(a.first), A = AV(a.biz, a.first), col = (k, v = 'value') => `json_extract(${v}, '$[${k}]')`;
    const mine = k => `(SELECT ${col(k)} FROM json_each(${rows}) WHERE ${col(0)} = lower(senders.email))`;
    return `-- ${a.first}: the avatar, then ${a.emails.length} emails, each with its own name. One already a profile of this business (and in
-- no avatar) joins, taking its name and phone from the list.
INSERT INTO avatars (business_id, first_name, last_name, position, created_at)
  SELECT ${a.biz}, ${F}, '', ${a.position}, ${NOW} WHERE ${a.tpl} IS NOT NULL AND ${A} IS NULL;
UPDATE senders SET avatar_id = ${A}, first_name = ${mine(2)}, last_name = ${mine(3)}, phone = ${mine(1)},
    label = CASE WHEN label = '' OR label = first_name || ' ' || last_name THEN ${mine(2)} || ' ' || ${mine(3)} ELSE label END
  WHERE archived = 0 AND avatar_id IS NULL AND business_id = ${a.biz} AND ${A} IS NOT NULL
    AND lower(email) IN (SELECT ${col(0)} FROM json_each(${rows}));
INSERT INTO senders (label, first_name, last_name, email, phone, company, website, address, city, state, zip, country, business_id, daily_max, avatar_id, created_at)
  SELECT ${col(2, 'e.value')} || ' ' || ${col(3, 'e.value')}, ${col(2, 'e.value')}, ${col(3, 'e.value')}, ${col(0, 'e.value')}, ${col(1, 'e.value')}, t.company, t.website, t.address, t.city, t.state, t.zip, t.country, t.business_id, t.daily_max, ${A}, ${NOW}
  FROM json_each(${rows}) e JOIN senders t ON t.id = ${a.tpl}
  WHERE ${A} IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM senders x WHERE x.archived = 0 AND x.business_id = t.business_id AND lower(x.email) = ${col(0, 'e.value')})
  ORDER BY e.key;`;
  });
  return `-- The first avatars (written by scripts/seed-avatars.mjs). Adaptify: James from his existing profile, then Jessica
-- and Lisa. The Bat Marketing: David, whose existing David profiles join him. Each email has its own name and
-- phone (555-01xx, reserved for fiction, to replace later); new emails copy the rest from a profile of the same business.
-- Nothing is added for a business that isn't there; running it twice adds nothing twice.

-- A copy of every sender profile as it was before this, in case anything needs putting back.
CREATE TABLE IF NOT EXISTS senders_before_avatars AS SELECT * FROM senders;

-- James: his profile becomes the avatar James, keeping its name and phone.
INSERT INTO avatars (business_id, first_name, last_name, position, created_at)
  SELECT business_id, 'James', '', 1, ${NOW} FROM senders WHERE id = ${JAMES} AND ${AV(ADAPTIFY, 'james')} IS NULL;
UPDATE senders SET avatar_id = ${AV(ADAPTIFY, 'james')}
  WHERE archived = 0 AND avatar_id IS NULL AND business_id = ${ADAPTIFY} AND lower(trim(first_name)) = 'james';

${parts.join('\n\n')}
`;
}

// The Webflow business (Dec 19): a new business named Webflow with the avatars Hello, Growth and Contact, 17 emails
// each, all named Dustin Webflow, with placeholder 555-01xx phones paired line by line. Written to
// migrations/0061_webflow_avatars.sql. The business is made if there is none of that name; running it twice adds nothing twice.
export const WEBFLOW = [{ first: 'Hello', emails: list('hello'), position: 1 }, { first: 'Growth', emails: list('growth'), position: 2 }, { first: 'Contact', emails: list('contact'), position: 3 }];
export const webflowSql = () => businessSql({ name: 'Webflow', website: 'webflowmigrationexpert.com', avatars: WEBFLOW, copy: 'senders_before_webflow',
  about: `-- The Webflow business (written by scripts/seed-avatars.mjs): avatars Hello, Growth and Contact, each email its own
-- profile named Dustin Webflow, with a placeholder phone (555-01xx, reserved for fiction) to replace later.` });

// The Homepros10 business (Dec 20): avatars Ben, Jake and Julia, 17 emails each, each email with its own name
// (Benjamin Carter, Jacob Mitchell, Julia Adams...) and its own placeholder 555-01xx phone, paired line by line.
// Written to migrations/0064_homepros10_avatars.sql.
export const HOMEPROS = [{ first: 'Ben', emails: list('hp-ben'), position: 1 }, { first: 'Jake', emails: list('hp-jake'), position: 2 }, { first: 'Julia', emails: list('hp-julia'), position: 3 }];
export const homeprosSql = () => businessSql({ name: 'Homepros10', website: 'homepros10.com', avatars: HOMEPROS, copy: 'senders_before_homepros10',
  about: `-- The Homepros10 business (written by scripts/seed-avatars.mjs): avatars Ben, Jake and Julia, each email its own
-- profile with its own name, and a placeholder phone (555-01xx, reserved for fiction) to replace later.` });

/** A new business with its avatars, each email its own profile. The business is made if there is none of that name. */
function businessSql({ name, website, avatars, copy, about }) {
  const NOW = "CAST(strftime('%s','now') AS INTEGER) * 1000";
  const BIZ = `(SELECT id FROM businesses WHERE lower(trim(name)) = ${q(name.toLowerCase())} ORDER BY id LIMIT 1)`;
  const seen = new Set();
  const parts = avatars.map(a => {
    for (const e of a.emails) { if (seen.has(e.email)) throw new Error(`${e.email} is in two lists.`); seen.add(e.email); }
    const rows = q(JSON.stringify(a.emails.map(e => [e.email, e.phone, e.first_name, e.last_name])));
    const A = `(SELECT id FROM avatars WHERE business_id = ${BIZ} AND lower(first_name) = ${q(a.first.toLowerCase())} ORDER BY id LIMIT 1)`, col = k => `json_extract(e.value, '$[${k}]')`;
    return `-- ${a.first}: ${a.emails.length} emails.
INSERT INTO avatars (business_id, first_name, last_name, position, created_at)
  SELECT ${BIZ}, ${q(a.first)}, '', ${a.position}, ${NOW} WHERE ${A} IS NULL;
INSERT INTO senders (label, first_name, last_name, email, phone, company, website, country, business_id, daily_max, avatar_id, created_at)
  SELECT ${col(2)} || ' ' || ${col(3)}, ${col(2)}, ${col(3)}, ${col(0)}, ${col(1)}, ${q(name)}, ${q(website)}, 'United States', ${BIZ}, 40, ${A}, ${NOW}
  FROM json_each(${rows}) e
  WHERE NOT EXISTS (SELECT 1 FROM senders x WHERE x.archived = 0 AND x.business_id = ${BIZ} AND lower(x.email) = ${col(0)})
  ORDER BY e.key;`;
  });
  return `${about}
-- Running it twice adds nothing twice.

-- A copy of every sender profile as it was before this, in case anything needs putting back.
CREATE TABLE IF NOT EXISTS ${copy} AS SELECT * FROM senders;

INSERT INTO businesses (name, position, created_at)
  SELECT ${q(name)}, (SELECT COALESCE(MAX(position), 0) + 1 FROM businesses), ${NOW} WHERE ${BIZ} IS NULL;

${parts.join('\n\n')}
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = new URL('../migrations/0059_seed_avatars.sql', import.meta.url);
  writeFileSync(out, seedSql());
  console.log(`Wrote ${fileURLToPath(out)} (${AVATARS.map(x => `${x.first}: ${x.emails.length} emails`).join(', ')}).`);
  const out2 = new URL('../migrations/0061_webflow_avatars.sql', import.meta.url);
  writeFileSync(out2, webflowSql());
  console.log(`Wrote ${fileURLToPath(out2)} (${WEBFLOW.map(x => `${x.first}: ${x.emails.length} emails`).join(', ')}).`);
  const out3 = new URL('../migrations/0064_homepros10_avatars.sql', import.meta.url);
  writeFileSync(out3, homeprosSql());
  console.log(`Wrote ${fileURLToPath(out3)} (${HOMEPROS.map(x => `${x.first}: ${x.emails.length} emails`).join(', ')}).`);
}
