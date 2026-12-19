// Writes the migration that sets up Adaptify's avatars: the existing James profile becomes the avatar James, and the
// avatar Jessica gets the emails in scripts/data/adaptify-jessica-emails.txt (one profile each, with James's company,
// website, address, phone and daily limit). Run once with Jessica's last name (forms ask for one):
//   node scripts/adaptify-avatars.mjs "Last name"
// It only writes migrations/0059_adaptify_avatars.sql; the Deploy workflow applies it like any other migration.
// The SQL is safe to run more than once, and does nothing if Adaptify or its James profile can't be found.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { normEmail, senderErrors } from '../public/shared/senders.js';

export const JESSICA_EMAILS = readFileSync(new URL('./data/adaptify-jessica-emails.txt', import.meta.url), 'utf8').split('\n').map(x => x.trim()).filter(Boolean);
const q = s => `'${String(s).replace(/'/g, "''")}'`;

export function adaptifySql(jessicaLast) {
  const last = String(jessicaLast ?? '').trim().replace(/\s+/g, ' ');
  const e = senderErrors({ first_name: 'Jessica', last_name: last, email: 'x@example.com', phone: '(512) 555-0142' });
  if (e.last_name || last.length > 60) throw new Error('Give Jessica a last name (up to 60 characters): forms ask for one.');
  const emails = JESSICA_EMAILS.map(x => { const r = normEmail(x); if (r.error) throw new Error(`${x}: ${r.error}`); return r.value; });
  if (new Set(emails).size !== emails.length) throw new Error('An email is in the list twice.');
  const NOW = "CAST(strftime('%s','now') AS INTEGER) * 1000";
  // Adaptify, and the James profile there (the oldest one, if there are several).
  const BIZ = "(SELECT id FROM businesses WHERE lower(trim(name)) LIKE 'adaptify%' ORDER BY lower(trim(name)) = 'adaptify' DESC, id LIMIT 1)";
  const JAMES = `(SELECT id FROM senders WHERE archived = 0 AND business_id = ${BIZ} AND lower(trim(first_name)) = 'james' ORDER BY id LIMIT 1)`;
  const AV = n => `(SELECT id FROM avatars WHERE business_id = ${BIZ} AND lower(first_name) = '${n}' ORDER BY id LIMIT 1)`;
  const list = q(JSON.stringify(emails)), full = q(`Jessica ${last}`), L = q(last);
  return `-- Adaptify's avatars (written by scripts/adaptify-avatars.mjs): James, from his existing profile, and Jessica with
-- ${emails.length} emails, each its own profile with James's company, website, address, phone and daily limit.
-- Nothing happens if Adaptify or its James profile isn't there; running it twice adds nothing twice.

-- James: his profile becomes the avatar James, with his own name.
INSERT INTO avatars (business_id, first_name, last_name, position, created_at)
  SELECT business_id, trim(first_name), trim(last_name), 1, ${NOW} FROM senders WHERE id = ${JAMES} AND ${AV('james')} IS NULL;
UPDATE senders SET avatar_id = ${AV('james')}
  WHERE archived = 0 AND avatar_id IS NULL AND business_id = ${BIZ} AND lower(trim(first_name)) = 'james'
    AND lower(trim(last_name)) = (SELECT lower(last_name) FROM avatars WHERE id = ${AV('james')});

-- Jessica: the avatar, then her emails. One already a profile of Adaptify (and in no avatar) joins her.
INSERT INTO avatars (business_id, first_name, last_name, position, created_at)
  SELECT ${BIZ}, 'Jessica', ${L}, 2, ${NOW} WHERE ${JAMES} IS NOT NULL AND ${AV('jessica')} IS NULL;
UPDATE senders SET avatar_id = ${AV('jessica')}, first_name = 'Jessica', last_name = ${L},
    label = CASE WHEN label = '' OR label = first_name || ' ' || last_name THEN ${full} ELSE label END
  WHERE archived = 0 AND avatar_id IS NULL AND business_id = ${BIZ} AND ${AV('jessica')} IS NOT NULL
    AND lower(email) IN (SELECT value FROM json_each(${list}));
INSERT INTO senders (label, first_name, last_name, email, phone, company, website, address, city, state, zip, country, business_id, daily_max, avatar_id, created_at)
  SELECT ${full}, 'Jessica', ${L}, e.value, t.phone, t.company, t.website, t.address, t.city, t.state, t.zip, t.country, t.business_id, t.daily_max, ${AV('jessica')}, ${NOW}
  FROM json_each(${list}) e JOIN senders t ON t.id = ${JAMES}
  WHERE ${AV('jessica')} IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM senders x WHERE x.archived = 0 AND x.business_id = t.business_id AND lower(x.email) = e.value)
  ORDER BY e.key;
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = new URL('../migrations/0059_adaptify_avatars.sql', import.meta.url);
  writeFileSync(out, adaptifySql(process.argv.slice(2).join(' ')));
  console.log(`Wrote ${fileURLToPath(out)} (${JESSICA_EMAILS.length} emails for Jessica).`);
}
