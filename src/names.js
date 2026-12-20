// Clean business names with Cloudflare Workers AI, safely.
// Google Maps names often carry keywords: "Anytime Plumbing 365, Drain Cleaning & Repair", "The Waterboy Plumbing Services San Antonio".
// The model may only REMOVE words: every word it returns must appear in the original name, in the same order.
// Anything else is thrown away and the rules in personalize.js are used, so a message never gets a made-up name.
import { cleanCompanyName } from '../public/shared/personalize.js';

export const NAME_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
export const NAME_BATCH = 40;

const PROMPT = `You clean business names from Google Maps so they read naturally in a short personal message ("I came across ___").
Return the name the owner would use for the business, by REMOVING words only:
- remove legal suffixes (LLC, Inc, Ltd, Corp, PLLC)
- remove the location (city, state, "of Austin", "in Dallas", "San Antonio") unless it is clearly part of the brand (for example "Houston Plumbing Pros", or the website contains it)
- remove lists of services after a comma, dash or pipe ("Anytime Plumbing 365, Drain Cleaning & Repair" -> "Anytime Plumbing 365"), slogans, keywords, "24/7", "#1", "near me", phone numbers
- keep the brand words exactly as written, in the same order; keep "The", "&", numbers and words like "Plumbing" or "Services" when they are part of the brand
- never add, reword, translate or reorder words; if the name is already clean, return it unchanged
- if a name is in ALL CAPS, return it in Title Case
Input: a JSON array of {"i": number, "name": string, "city": string, "state": string, "website": string}.
Output: ONLY a JSON array of {"i": number, "name": string}, one per input, nothing else.`;

const norm = w => w.toLowerCase().normalize('NFKD').replace(/[^a-z0-9&]/g, '');
const toks = s => String(s || '').split(/[\s,|/:;()\-–—.]+/).map(norm).filter(Boolean);
const GENERIC = new Set(['the', 'and', '&', 'plumbing', 'plumber', 'plumbers', 'services', 'service', 'heating', 'cooling', 'air', 'hvac', 'roofing', 'roofer', 'roofers',
  'electric', 'electrical', 'electrician', 'drain', 'cleaning', 'repair', 'repairs', 'company', 'co', 'contractors', 'contractor', 'construction', 'solutions', 'pros', 'pro', 'experts', 'group', 'llc', 'inc',
  'law', 'firm', 'office', 'offices', 'attorney', 'attorneys', 'lawyer', 'lawyers', 'legal', 'pc', 'pllc', 'pa',
  'financial', 'advisor', 'advisors', 'advisory', 'planning', 'planner', 'planners', 'wealth', 'management', 'investment', 'investments', 'retirement', 'partners',
  'medical', 'medicine', 'family', 'internal', 'primary', 'care', 'clinic', 'health', 'practice', 'physician', 'physicians', 'doctor', 'doctors', 'dr', 'md', 'pediatrics', 'dermatology']);
const host = u => { try { return new URL(/^https?:/i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, ''); } catch { return ''; } };

/** The model's answer, if it only removed words from the original; otherwise null. */
export function acceptName(out, name) {
  const o = String(out ?? '').replace(/\s+/g, ' ').trim().replace(/^["'“”]+|["'“”]+$/g, '').replace(/[\s,;:\-–—|]+$/, '');
  if (o.length < 2 || o.length > 100 || !/[a-z0-9]/i.test(o)) return null;
  const src = toks(name), got = toks(o);
  if (!got.length) return null;
  let k = 0;   // same words, same order (a subsequence of the original)
  for (const t of got) { while (k < src.length && src[k] !== t) k++; if (k === src.length) return null; k++; }
  // Not just a trade word ("Plumbing Services") when the original has a brand word.
  if (got.every(t => GENERIC.has(t)) && src.some(t => !GENERIC.has(t))) return null;
  return o;
}

/** Ask the model for a batch. Returns an array of answers (strings or null) in input order; throws if the call fails. */
export async function aiNames(env, leads) {
  const list = leads.map((l, i) => ({ i, name: String(l.name || '').slice(0, 160), city: l.city || '', state: l.state || l.region || '', website: host(l.website || '') }));
  const r = await env.AI.run(NAME_MODEL, { messages: [{ role: 'system', content: PROMPT }, { role: 'user', content: JSON.stringify(list) }], max_tokens: 60 * leads.length + 200, temperature: 0 });
  let v = r && r.response;
  if (typeof v === 'string') { const a = v.indexOf('['), b = v.lastIndexOf(']'); v = a >= 0 && b > a ? JSON.parse(v.slice(a, b + 1)) : null; }
  if (!Array.isArray(v)) throw new Error('Unexpected answer from the name model');
  const out = new Array(leads.length).fill(null);
  for (const x of v) if (x && Number.isInteger(+x.i) && +x.i >= 0 && +x.i < leads.length && typeof x.name === 'string') out[+x.i] = x.name;
  return out;
}

/** Clean a list of leads ({name, city, state|region, website}). Returns [{name, src}] in order:
 *  src 'ai' (model answer accepted), 'rules' (model answered but was rejected), or null when the model couldn't be reached (try later). */
export async function cleanNames(env, leads) {
  const res = [];
  for (let s = 0; s < leads.length; s += NAME_BATCH) {
    const part = leads.slice(s, s + NAME_BATCH);
    let ai = null;
    if (env.AI) { try { ai = await aiNames(env, part); } catch (e) { res.error = whyFailed(e); console.error('Name cleaning: model call failed', res.error); } }   // never log names
    for (const [k, l] of part.entries()) res.push(pickName(ai ? ai[k] : undefined, l, !!ai));
  }
  return res;
}

/** Why the model call failed, for the Usage page: Cloudflare's own error (code and wording), first line only, short.
 *  Our prompt holds lead names, so anything after a newline or a quote is dropped in case an error repeats the input. */
export function whyFailed(e) {
  return String((e && e.message) || e || 'Unknown error').split('\n')[0].split(/["“]/)[0].trim().slice(0, 140) || 'Unknown error';
}

/** The final name for one lead from the model's answer (undefined when the model wasn't reached). */
export function pickName(answer, l, answered = answer !== undefined) {
  const lead = { name: l.name, city: l.city, state: l.state || l.region, website: l.website };
  const a = answered && acceptName(answer, l.name), rule = cleanCompanyName(l.name, lead);
  // The model sometimes keeps a service list after a comma ("Anytime Plumbing 365, Drain Cleaning & Repair").
  // The rules only remove locations, legal suffixes and service lists, so when they removed more of the same words, use them.
  const best = a && acceptName(rule, a) && toks(rule).length < toks(a).length ? rule : a;
  return { name: best || rule, src: a ? 'ai' : answered ? 'rules' : null };
}
