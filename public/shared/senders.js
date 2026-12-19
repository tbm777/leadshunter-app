// Checks for a sender profile's name, email and phone, shared by the app (shown as you type) and the server (the final
// word), so a profile that saves is one every form can use.

/** A US phone number as (512) 555-0142. Takes any common way of typing it: 5125550142, 512.555.0142, +1 512 555 0142.
 *  A number starting with + and another country code is kept, digits only. Returns { value } or { error }. */
export function normPhone(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return { error: 'Add a phone number. Many forms require one.' };
  if (/\d\s*(ext\.?|x)\s*\d+$/i.test(s)) return { error: 'Leave out the extension: forms take the main number only.' };
  if (/[a-z]/i.test(s)) return { error: 'A phone number has digits only.' };
  let d = s.replace(/\D/g, '');
  if (/^\+/.test(s) && !/^\+\s*1\b|^\+1/.test(s)) {
    if (d.length < 8 || d.length > 15) return { error: 'This international number looks too short or too long.' };
    return { value: `+${d}` };
  }
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  if (d.length < 10) return { error: `That's ${d.length} digit${d.length === 1 ? '' : 's'}. A US phone number has 10, area code included.` };
  if (d.length > 10) return { error: `That's ${d.length} digits. A US phone number has 10, area code included.` };
  if (!/^[2-9]/.test(d)) return { error: 'US area codes don’t start with 0 or 1. Check the first digit.' };
  if (!/^\d{3}[2-9]/.test(d)) return { error: 'The 4th digit can’t be 0 or 1 in a US number. Check the number.' };
  return { value: `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` };
}

// Common misspellings of the big email providers.
const TYPOS = { 'gmial.com': 'gmail.com', 'gmai.com': 'gmail.com', 'gmal.com': 'gmail.com', 'gamil.com': 'gmail.com', 'gmail.co': 'gmail.com', 'gmail.con': 'gmail.com', 'gmail.cm': 'gmail.com', 'gnail.com': 'gmail.com',
  'hotmal.com': 'hotmail.com', 'hotmial.com': 'hotmail.com', 'hotmail.con': 'hotmail.com', 'outlok.com': 'outlook.com', 'outlook.con': 'outlook.com', 'yaho.com': 'yahoo.com', 'yahoo.con': 'yahoo.com', 'iclod.com': 'icloud.com' };
/** An email address, trimmed and lower-cased. Returns { value } or { error }. */
export function normEmail(raw) {
  const s = String(raw ?? '').trim().replace(/^mailto:/i, '').toLowerCase();
  if (!s) return { error: 'Add an email address. Replies go there.' };
  if (/\s/.test(s)) return { error: 'An email address has no spaces.' };
  const m = s.match(/^([a-z0-9!#$%&'*+/=?^_`{|}~.-]+)@([a-z0-9-]+(\.[a-z0-9-]+)+)$/);
  if (!m || /^\.|\.\.|\.$/.test(m[1]) || !/\.[a-z]{2,}$/.test(m[2]) || /(^|\.)-|-(\.|$)/.test(m[2])) return { error: 'That isn’t a valid email address, like name@company.com.' };
  if (/\.(con|cmo|ocm|comm)$/.test(m[2]) || TYPOS[m[2]]) return { error: `Check the email: did you mean ${m[1]}@${TYPOS[m[2]] || m[2].replace(/\.(con|cmo|ocm|comm)$/, '.com')}?` };
  return { value: s };
}
/** A full name typed in one box: "Dana Lee" → first Dana, last Lee; "Mary Ann de la Cruz" → Mary, Ann de la Cruz. */
export function splitName(raw) {
  const p = String(raw ?? '').trim().replace(/\s+/g, ' ').split(' ').filter(Boolean);
  return { first_name: p[0] || '', last_name: p.slice(1).join(' ') };
}
/** Every problem with a profile, by field: { first_name?, last_name?, email?, phone? }. Empty when it's fine. */
export function senderErrors(s) {
  const e = {};
  if (!String(s.first_name || '').trim()) e.first_name = 'Add a first name. Forms ask for it.';
  if (!String(s.last_name || '').trim()) e.last_name = 'Add a last name. Forms ask for it.';
  const em = normEmail(s.email); if (em.error) e.email = em.error;
  const ph = normPhone(s.phone); if (ph.error) e.phone = ph.error;
  return e;
}
/**
 * Emails for an avatar, each with an optional full name: pasted text, one email a line, or "email, Full Name" (also
 * "Full Name <email>", tabs from a sheet, or several bare emails on one line). An array of strings or
 * { email, first_name, last_name } works too. Each email is checked, lower-cased and kept once, in order.
 * Returns { entries: [{ email, first_name, last_name }] (names '' when none was given), repeats, errors: [{ at, raw, error }] }.
 */
export function parseEmailList(raw) {
  const lines = Array.isArray(raw) ? raw : String(raw ?? '').split(/\r?\n/);
  const entries = [], errors = [], seen = new Set(); let repeats = 0, at = 0;
  const add = (email, name, rawText) => {
    at++;
    const r = normEmail(email);
    if (r.error) { errors.push({ at, raw: String(rawText).trim().slice(0, 160), error: r.error }); return; }
    if (seen.has(r.value)) { repeats++; return; }
    const n = typeof name === 'object' && name ? { first_name: String(name.first_name ?? '').trim(), last_name: String(name.last_name ?? '').trim() } : splitName(name);
    if (n.first_name && !n.last_name) { errors.push({ at, raw: String(rawText).trim().slice(0, 160), error: 'Give the full name, first and last, or leave the name out.' }); return; }
    seen.add(r.value); entries.push({ email: r.value, first_name: n.first_name.slice(0, 60), last_name: n.last_name.slice(0, 60) });
  };
  for (const line of lines) {
    if (line && typeof line === 'object') { add(line.email, line, line.email); continue; }
    const text = String(line ?? '').trim(); if (!text) continue;
    const parts = text.replace(/[<>]/g, ' ').split(/[\s,;]+/).filter(Boolean);
    const mails = parts.filter(x => x.includes('@')), words = parts.filter(x => !x.includes('@'));
    if (!mails.length) { at++; errors.push({ at, raw: text.slice(0, 160), error: 'There’s no email on this line.' }); continue; }
    if (mails.length > 1 && words.length) { at++; errors.push({ at, raw: text.slice(0, 160), error: 'Put one person per line when you add names.' }); continue; }
    if (mails.length > 1) { for (const m of mails) add(m, '', m); continue; }
    add(mails[0], words.join(' '), text);
  }
  return { entries, repeats, errors };
}
