// Writes the migration that sets up Adaptify's avatars: the existing James profile becomes the avatar James, and the
// avatars Jessica and Lisa get the emails in scripts/data/adaptify-*-emails.txt (one profile each, with James's company,
// website, address and daily limit). Each new email gets its own placeholder phone in the 555-0100 to 555-0199 range,
// which is reserved for fiction, so no real person is called; the app lists them under "Placeholder phone" to replace.
// Run once with their last names (forms ask for one):
//   node scripts/adaptify-avatars.mjs "Jessica's last name" "Lisa's last name"
// It only writes migrations/0059_adaptify_avatars.sql; the Deploy workflow applies it like any other migration.
// The SQL is safe to run more than once, and does nothing if Adaptify or its James profile can't be found.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { normEmail, normPhone, senderErrors } from '../public/shared/senders.js';

const list = name => readFileSync(new URL(`./data/adaptify-${name}-emails.txt`, import.meta.url), 'utf8').split('\n').map(x => x.trim()).filter(Boolean);
export const AVATARS = [{ first: 'Jessica', emails: list('jessica') }, { first: 'Lisa', emails: list('lisa') }];
const q = s => `'${String(s).replace(/'/g, "''")}'`;

// Placeholder phones: a real area code, then 555-01xx. Seeded, so the same list always gets the same numbers.
const AREAS = [212, 213, 305, 312, 404, 415, 469, 512, 602, 617, 646, 702, 713, 720, 737, 786, 805, 818, 832, 917];
export function placeholderPhones(n, seed = 20261219) {
  let x = seed >>> 0; const rnd = () => ((x = (Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0) / 2 ** 32);
  return Array.from({ length: n }, () => normPhone(`${AREAS[Math.floor(rnd() * AREAS.length)]}555${String(100 + Math.floor(rnd() * 100)).padStart(4, '0')}`).value);
}

export function adaptifySql(...lasts) {
  const NOW = "CAST(strftime('%s','now') AS INTEGER) * 1000";
  // Adaptify, and the James profile there (the oldest one, if there are several).
  const BIZ = "(SELECT id FROM businesses WHERE lower(trim(name)) LIKE 'adaptify%' ORDER BY lower(trim(name)) = 'adaptify' DESC, id LIMIT 1)";
  const JAMES = `(SELECT id FROM senders WHERE archived = 0 AND business_id = ${BIZ} AND lower(trim(first_name)) = 'james' ORDER BY id LIMIT 1)`;
  const AV = n => `(SELECT id FROM avatars WHERE business_id = ${BIZ} AND lower(first_name) = ${q(n.toLowerCase())} ORDER BY id LIMIT 1)`;
  const seen = new Set();
  const parts = AVATARS.map((a, i) => {
    const last = String(lasts[i] ?? '').trim().replace(/\s+/g, ' ');
    const e = senderErrors({ first_name: a.first, last_name: last, email: 'x@example.com', phone: '(512) 555-0142' });
    if (e.last_name || last.length > 60) throw new Error(`Give ${a.first} a last name (up to 60 characters): forms ask for one.`);
    const emails = a.emails.map(x => { const r = normEmail(x); if (r.error) throw new Error(`${x}: ${r.error}`); if (seen.has(r.value)) throw new Error(`${r.value} is listed twice.`); seen.add(r.value); return r.value; });
    const phones = placeholderPhones(emails.length, 20261219 + i);
    const rows = q(JSON.stringify(emails.map((em, j) => [em, phones[j]])));
    const full = q(`${a.first} ${last}`), L = q(last), F = q(a.first), ids = `(SELECT json_extract(value, '$[0]') FROM json_each(${rows}))`;
    return `-- ${a.first}: the avatar, then her ${emails.length} emails. One already a profile of Adaptify (and in no avatar) joins her.
INSERT INTO avatars (business_id, first_name, last_name, position, created_at)
  SELECT ${BIZ}, ${F}, ${L}, ${i + 2}, ${NOW} WHERE ${JAMES} IS NOT NULL AND ${AV(a.first)} IS NULL;
UPDATE senders SET avatar_id = ${AV(a.first)}, first_name = ${F}, last_name = ${L},
    label = CASE WHEN label = '' OR label = first_name || ' ' || last_name THEN ${full} ELSE label END
  WHERE archived = 0 AND avatar_id IS NULL AND business_id = ${BIZ} AND ${AV(a.first)} IS NOT NULL AND lower(email) IN ${ids};
INSERT INTO senders (label, first_name, last_name, email, phone, company, website, address, city, state, zip, country, business_id, daily_max, avatar_id, created_at)
  SELECT ${full}, ${F}, ${L}, json_extract(e.value, '$[0]'), json_extract(e.value, '$[1]'), t.company, t.website, t.address, t.city, t.state, t.zip, t.country, t.business_id, t.daily_max, ${AV(a.first)}, ${NOW}
  FROM json_each(${rows}) e JOIN senders t ON t.id = ${JAMES}
  WHERE ${AV(a.first)} IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM senders x WHERE x.archived = 0 AND x.business_id = t.business_id AND lower(x.email) = json_extract(e.value, '$[0]'))
  ORDER BY e.key;`;
  });
  return `-- Adaptify's avatars (written by scripts/adaptify-avatars.mjs): James, from his existing profile, then
-- ${AVATARS.map(a => `${a.first} with ${a.emails.length} emails`).join(' and ')}. Each new email is its own profile with James's
-- company, website, address and daily limit, and a placeholder phone (555-01xx, reserved for fiction) to replace later.
-- Nothing happens if Adaptify or its James profile isn't there; running it twice adds nothing twice.

-- James: his profile becomes the avatar James, with his own name and phone.
INSERT INTO avatars (business_id, first_name, last_name, position, created_at)
  SELECT business_id, trim(first_name), trim(last_name), 1, ${NOW} FROM senders WHERE id = ${JAMES} AND ${AV('james')} IS NULL;
UPDATE senders SET avatar_id = ${AV('james')}
  WHERE archived = 0 AND avatar_id IS NULL AND business_id = ${BIZ} AND lower(trim(first_name)) = 'james'
    AND lower(trim(last_name)) = (SELECT lower(last_name) FROM avatars WHERE id = ${AV('james')});

${parts.join('\n\n')}
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = new URL('../migrations/0059_adaptify_avatars.sql', import.meta.url);
  writeFileSync(out, adaptifySql(...process.argv.slice(2)));
  console.log(`Wrote ${fileURLToPath(out)} (${AVATARS.map(a => `${a.first}: ${a.emails.length} emails`).join(', ')}).`);
}
