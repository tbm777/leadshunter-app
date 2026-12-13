// Merge tags for subjects, messages and files: [Company Name], {company}, {{company}} and friends.

// Google Maps names are often stuffed with keywords: "ABC Plumbing - 24/7 Emergency Plumber Austin TX".
export function cleanCompanyName(name) {
  let n = String(name || '').replace(/\s+/g, ' ').trim();
  const cut = n.split(/\s+[-–—|•:]\s+|\s*\|\s*/)[0];
  if (cut && cut.length >= 3) n = cut;
  n = n.replace(/\(.*?\)/g, '').trim();
  // Legal suffixes, with or without dots and a comma: "Inc.", "LLC.", ", L.L.C.", "Co., Ltd."
  for (let i = 0; i < 2; i++) n = n.replace(/[,\s]+(l\.?\s?l\.?\s?c|p\.?\s?l\.?\s?l\.?\s?c|inc|incorporated|ltd|limited|corp|corporation|pty\.?\s?ltd|l\.?\s?l\.?\s?p|p\.?\s?c)\.?$/i, '').trim();
  n = n.replace(/[\s,;\-–—]+$/, '').trim();
  if (n === n.toUpperCase() && /[A-Z]{4}/.test(n)) n = n.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase());
  return n || String(name || '').trim();
}

const num = n => Number(n).toLocaleString('en-US');
const andList = s => { const a = String(s || '').split(',').map(x => x.trim()).filter(Boolean); return a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}` : a[0] || ''; };
const years = l => { const y = +l.founded, n = new Date().getFullYear() - y; return y && n >= 1 ? String(n) : ''; };
const TAGS = {
  'company name': l => cleanCompanyName(l.name), company: l => cleanCompanyName(l.name), business: l => cleanCompanyName(l.name), 'business name': l => cleanCompanyName(l.name),
  city: l => l.city || '', state: l => l.state || '', industry: l => l.industry || '', category: l => l.category || '', website: l => l.domain || l.website || '',
  // Signals: from the Google listing and the website check. Empty when unknown, so write a fallback: [Reviews|many].
  rating: l => (+l.rating > 0 ? (+l.rating).toFixed(1) : ''), 'google rating': l => (+l.rating > 0 ? (+l.rating).toFixed(1) : ''),
  reviews: l => (+l.reviews > 0 ? num(l.reviews) : ''), 'review count': l => (+l.reviews > 0 ? num(l.reviews) : ''), 'google reviews': l => (+l.reviews > 0 ? num(l.reviews) : ''),
  'years in business': years, years,
  'year founded': l => (+l.founded ? String(+l.founded) : ''),
  hours: l => l.hours || '', 'opening hours': l => l.hours || '',
  'chat tool': l => l.chat || '', 'chat widget': l => l.chat || '',
  'ad platforms': l => andList(l.ads), ads: l => andList(l.ads),
};
const FALLBACK = { 'company name': 'your company', company: 'your company', business: 'your business', 'business name': 'your business', city: 'your area' };
// [Tag], {Tag}, {{Tag}}, each with an optional fallback after a bar: [Reviews|many].
export const TAG_RE = /\{\{\s*([\w -]+?)\s*(?:\|([^{}\n]*?))?\s*\}\}|\[([\w -]+?)\s*(?:\|([^[\]\n]*?))?\]|\{([\w -]+?)\s*(?:\|([^{}\n]*?))?\}/g;
const keyOf = raw => String(raw || '').trim().toLowerCase().replace(/[_-]+/g, ' ');
/** The tag name and fallback of one TAG_RE match. */
export const tagParts = m => ({ name: m[1] || m[3] || m[5], fallback: m[2] ?? m[4] ?? m[6] });

export function personalize(text, lead = {}) {
  const EMPTY = '\u0000';
  const out = String(text || '').replace(TAG_RE, (...m) => {
    const { name, fallback } = tagParts(m), k = keyOf(name);
    if (!(k in TAGS)) return m[0];
    return TAGS[k](lead) || (fallback != null ? fallback.trim() : FALLBACK[k]) || EMPTY;
  });
  // A tag with nothing to say leaves no double space or space before punctuation behind.
  return out.replace(/ ?\u0000(?=[,.!?;:])/g, '').replace(/ \u0000 /g, ' ').replace(/ ?\u0000 ?/g, '');
}

/** Tags offered in the editor (all styles above work; these are the ones shown as buttons). */
export const MERGE_TAGS = ['Company Name', 'City', 'State', 'Industry'];
/** Signal tags offered in the editor: [label, what the button inserts]. */
export const SIGNAL_TAGS = [['Rating', '[Rating|great]'], ['Reviews', '[Reviews|many]'], ['Years in business', '[Years in business|many]'], ['Hours', '[Hours]'], ['Chat tool', '[Chat tool]'], ['Ad platforms', '[Ad platforms]']];
/** Signal tags used in a text: [{ key, label, fallback }], for "known for N of M leads" notes. */
const SIGNAL_KEYS = { rating: 'Rating', 'google rating': 'Rating', reviews: 'Reviews', 'review count': 'Reviews', 'google reviews': 'Reviews', 'years in business': 'Years in business', years: 'Years in business', 'year founded': 'Year founded', hours: 'Hours', 'opening hours': 'Hours', 'chat tool': 'Chat tool', 'chat widget': 'Chat tool', 'ad platforms': 'Ad platforms', ads: 'Ad platforms' };
export function signalTags(text) {
  const out = new Map();
  for (const m of String(text || '').matchAll(TAG_RE)) {
    const { name, fallback } = tagParts(m), k = keyOf(name);
    if (SIGNAL_KEYS[k] && !out.has(SIGNAL_KEYS[k])) out.set(SIGNAL_KEYS[k], { key: k, label: SIGNAL_KEYS[k], fallback: fallback?.trim() || '' });
  }
  return [...out.values()];
}
/** True when a lead has a value for the tag (so the fallback is not used). */
export const hasTag = (key, lead) => !!(TAGS[key] && TAGS[key](lead || {}));
const KNOWN = new Set(Object.keys(TAGS));
/** Bracketed words that are not merge tags, so the editor can warn before they're sent as written. */
export function unknownTags(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(TAG_RE)) if (!KNOWN.has(keyOf(tagParts(m).name))) out.add(m[0]);
  return [...out];
}
/** True when the bracketed word is a merge tag (for highlighting in the editor). */
export const isMergeTag = raw => KNOWN.has(keyOf(raw));
