// Merge tags for subjects, messages and files: [Company Name], {company}, {{company}} and friends.

// Google Maps names are often stuffed with keywords: "ABC Plumbing - 24/7 Emergency Plumber Austin TX".
// lead (optional) gives hints the name alone doesn't have: its city and state, and its website address.
const compact = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');
const SERVICE_WORDS = /^(and|&|drain|drains|cleaning|repair|repairs|plumbing|plumber|plumbers|heating|cooling|air|conditioning|ac|a\/c|hvac|roofing|roofers?|electric|electrical|electrician|services?|installation|install|replacement|emergency|24\/7|24-hour|sewer|water|heaters?|septic|residential|commercial|remodeling|construction|contractors?|landscaping|lawn|care|pest|control|painting|solar|restoration|cleaners?|maintenance|more|inc|llc)$/i;
const STATES = { AL: 'alabama', AK: 'alaska', AZ: 'arizona', AR: 'arkansas', CA: 'california', CO: 'colorado', CT: 'connecticut', DE: 'delaware', FL: 'florida', GA: 'georgia', HI: 'hawaii', ID: 'idaho', IL: 'illinois', IN: 'indiana', IA: 'iowa', KS: 'kansas', KY: 'kentucky', LA: 'louisiana', ME: 'maine', MD: 'maryland', MA: 'massachusetts', MI: 'michigan', MN: 'minnesota', MS: 'mississippi', MO: 'missouri', MT: 'montana', NE: 'nebraska', NV: 'nevada', NH: 'new hampshire', NJ: 'new jersey', NM: 'new mexico', NY: 'new york', NC: 'north carolina', ND: 'north dakota', OH: 'ohio', OK: 'oklahoma', OR: 'oregon', PA: 'pennsylvania', RI: 'rhode island', SC: 'south carolina', SD: 'south dakota', TN: 'tennessee', TX: 'texas', UT: 'utah', VT: 'vermont', VA: 'virginia', WA: 'washington', WV: 'west virginia', WI: 'wisconsin', WY: 'wyoming', DC: 'district of columbia' };
const words = s => s.split(/\s+/).filter(w => /[a-z0-9]/i.test(w));
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function hostCore(url) { try { const h = new URL(/^https?:/i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, ''); return compact(h.split('.').slice(0, -1).join('')); } catch { return ''; } }

export function cleanCompanyName(name, lead) {
  if (lead && typeof lead === 'object' && lead.short_name) return String(lead.short_name);   // cleaned when the lead was saved (src/names.js)
  const base = cleanBasic(name);
  if (!lead || typeof lead !== 'object') return base;
  let n = base;
  const dom = hostCore(lead.website || '');
  // "Anytime Plumbing 365, Drain Cleaning & Repair": the part after the comma lists services.
  // Drop it when the website address doesn't include it, or when it's only service words.
  const ci = n.indexOf(', ');
  if (ci > 0) {
    const head = n.slice(0, ci).trim(), tail = n.slice(ci + 2).trim();
    if (words(head).length >= 2 && tail && ((dom && dom.includes(compact(head).slice(0, 8)) && !dom.includes(compact(tail))) || words(tail).every(w => SERVICE_WORDS.test(w)))) n = head;
  }
  // "The Waterboy Plumbing Services San Antonio", "Mister Rooter Plumbing of Austin, TX": drop the lead's own city at the end.
  const city = String(lead.city || '').trim();
  if (city.length >= 3 && !(dom && dom.includes(compact(city)) && (dom.includes(compact(n)) || !dom.includes(compact(n).slice(0, 6))))) {
    const st = String(lead.state || lead.region || '').trim(), stName = STATES[st.toUpperCase()] || st.toLowerCase();
    const stRe = st ? `(?:,?\\s*(?:${reEsc(st)}${stName ? '|' + reEsc(stName) : ''}))?` : '';
    const m = n.match(new RegExp(`^(.*?)[,\\s]+(?:(?:of|in|serving|-|–|—)\\s+)?(?:the\\s+)?${reEsc(city)}(?:\\s+area)?${stRe}\\.?$`, 'i'));
    if (m && words(m[1]).length >= 2) n = m[1].replace(/[\s,;\-–—]+$/, '').trim();
  }
  return n || base;
}

function cleanBasic(name) {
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
/** How an ad platform reads everywhere people see it: "Meta" is stored, "Meta Ads" is shown and sent. Names that already end in Ads stay as they are. */
export const adName = n => { const s = String(n || '').trim(); return !s || /\bads$/i.test(s) ? s : `${s} Ads`; };
/** A lead's stored ad platforms ("Google Ads, Meta") as shown: "Google Ads, Meta Ads". */
export const adNames = s => String(s || '').split(',').map(x => x.trim()).filter(Boolean).map(adName).join(', ');
const andList = s => { const a = String(s || '').split(',').map(x => x.trim()).filter(Boolean); return a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}` : a[0] || ''; };
/** First name of a sender profile: the app's shape ({ first_name }) or the form engine's ({ firstName }). */
export const senderFirst = (_l, s) => String(s?.first_name ?? s?.firstName ?? '').trim().split(/\s+/)[0] || '';
/** Which ad platform a message names when a business runs several: Google Ads first, then Meta, then the rest in this order. */
export const AD_ORDER = ['Google Ads', 'Meta', 'Microsoft Ads', 'Nextdoor', 'TikTok', 'LinkedIn', 'Pinterest', 'Snapchat', 'Reddit'];
const adRank = n => { const i = AD_ORDER.findIndex(a => adName(a).toLowerCase() === adName(n).toLowerCase()); return i < 0 ? AD_ORDER.length : i; };
/** The one ad platform a lead's stored list ("Meta, Google Ads, TikTok") leads with: "Google Ads". Unknown names keep their stored order, after the known ones. */
const adsInOrder = s => String(s || '').split(',').map(x => x.trim()).filter(Boolean).map((n, i) => [adRank(n), i, n]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => adName(x[2]));
export const topAd = s => adsInOrder(s)[0] || '';
const adTag = l => topAd(l.ads);
const adsTag = l => andList(adsInOrder(l.ads).join(', '));
const years = l => { const y = +l.founded, n = new Date().getFullYear() - y; return y && n >= 1 ? String(n) : ''; };
/** A web address as people say it: "https://www.acme.com/contact" reads "acme.com". */
const siteName = u => String(u || '').trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/[/?#].*$/, '').toLowerCase();
// What the site is built on, from the website check. "Custom" means no known builder, so it says nothing.
const platformTag = l => { const p = String(l.platform || '').trim(); return p && p.toLowerCase() !== 'custom' ? p : ''; };
// How long the homepage took to load in the website check: "3.2 seconds". Empty when the site didn't load or wasn't checked.
const speedTag = l => {
  const ms = +l.site_ms; if (!(ms > 0) || (l.site_status != null && +l.site_status > 1)) return '';
  const s = (ms / 1000).toFixed(1).replace(/\.0$/, '');
  return `${s} second${s === '1' ? '' : 's'}`;
};
const TAGS = {
  'company name': l => cleanCompanyName(l.name, l), company: l => cleanCompanyName(l.name, l), business: l => cleanCompanyName(l.name, l), 'business name': l => cleanCompanyName(l.name, l),
  city: l => l.city || '', state: l => l.state || '', industry: l => l.industry || '', category: l => l.category || '', website: l => siteName(l.domain || l.website),
  'website platform': platformTag, platform: platformTag, 'site platform': platformTag, 'site builder': platformTag,
  'site speed': speedTag, 'load time': speedTag, 'page speed': speedTag, 'website speed': speedTag,
  // Signals: from the Google listing and the website check. Empty when unknown, so write a fallback: [Reviews|many].
  rating: l => (+l.rating > 0 ? (+l.rating).toFixed(1) : ''), 'google rating': l => (+l.rating > 0 ? (+l.rating).toFixed(1) : ''),
  reviews: l => (+l.reviews > 0 ? num(l.reviews) : ''), 'review count': l => (+l.reviews > 0 ? num(l.reviews) : ''), 'google reviews': l => (+l.reviews > 0 ? num(l.reviews) : ''),
  'years in business': years, years,
  'year founded': l => (+l.founded ? String(+l.founded) : ''),
  hours: l => l.hours || '', 'opening hours': l => l.hours || '',
  'chat tool': l => l.chat || '', 'chat widget': l => l.chat || '',
  // [Ad platform] names one: the business's top platform (Google Ads, then Meta Ads...). [Ad platforms] and {ads} were the
  // full list until Dec 2026 and now name one too, so saved messages read "running Google Ads". [All ad platforms] lists every one.
  'ad platform': adTag, 'ad platforms': adTag, ads: adTag, 'top ad platform': adTag, 'all ad platforms': adsTag,
  // The sender: the first name of the sender profile a message goes out as (each send uses its own profile).
  // [Your Name] is the placeholder people already type in signatures, so it means the same.
  'sender name': senderFirst, 'sender first name': senderFirst, 'sender': senderFirst, 'your name': senderFirst, 'my name': senderFirst,
};
const FALLBACK = { 'company name': 'your company', company: 'your company', business: 'your business', 'business name': 'your business', city: 'your area' };
// [Tag], {Tag}, {{Tag}}, each with an optional fallback after a bar: [Reviews|many].
export const TAG_RE = /\{\{\s*([\w -]+?)\s*(?:\|([^{}\n]*?))?\s*\}\}|\[([\w -]+?)\s*(?:\|([^[\]\n]*?))?\]|\{([\w -]+?)\s*(?:\|([^{}\n]*?))?\}/g;
const keyOf = raw => String(raw || '').trim().toLowerCase().replace(/[_-]+/g, ' ');
/** The tag name and fallback of one TAG_RE match. */
export const tagParts = m => ({ name: m[1] || m[3] || m[5], fallback: m[2] ?? m[4] ?? m[6] });

/** Fill the merge tags of a text for one business (lead) and, for [Sender Name], the sender profile it goes out as. */
export function personalize(text, lead = {}, sender = null) {
  const EMPTY = '\u0000', AD = '\u0001';
  const out = String(text || '').replace(TAG_RE, (...m) => {
    const { name, fallback } = tagParts(m), k = keyOf(name);
    if (!(k in TAGS)) return m[0];
    const v = TAGS[k](lead || {}, sender);
    if (v && (TAGS[k] === adsTag || TAGS[k] === adTag)) return v + AD;   // ad platform names end in Ads, so "[Ad platforms] ads" must not read "Meta Ads ads"
    return v || (fallback != null ? fallback.trim() : FALLBACK[k]) || EMPTY;
  });
  // A tag with nothing to say leaves no double space or space before punctuation behind.
  return out.replace(/\u0001\s+ads\b/gi, '').replace(/\u0001/g, '')
    .replace(/ ?\u0000(?=[,.!?;:])/g, '').replace(/ \u0000 /g, ' ').replace(/ ?\u0000 ?/g, '');
}

/** Tags offered in the editor (all styles above work; these are the ones shown as buttons). */
export const MERGE_TAGS = ['Company Name', 'City', 'State', 'Industry', 'Sender Name'];
/** True when a text uses the sender's name, so previews can say whose name it shows. */
export const usesSender = text => [...String(text || '').matchAll(TAG_RE)].some(m => TAGS[keyOf(tagParts(m).name)] === senderFirst);
/** Signal tags offered in the editor: [label, what the button inserts]. */
export const SIGNAL_TAGS = [['Rating', '[Rating|great]'], ['Reviews', '[Reviews|many]'], ['Years in business', '[Years in business|many]'], ['Hours', '[Hours]'], ['Chat tool', '[Chat tool]'], ['Ad platform', '[Ad platform]'], ['All ad platforms', '[All ad platforms]']];
/** What a signal chip's tooltip says it inserts, when the tag name alone doesn't say it. */
export const SIGNAL_HINTS = { 'Ad platform': 'Names one ad platform per business: Google Ads when they run it, otherwise Meta Ads, otherwise their next one', 'All ad platforms': 'Lists every ad platform a business runs, for example Google Ads, Meta Ads and TikTok Ads' };
/**
 * Variables: everything a message can fill in for each business, in the order the editor shows them.
 * [label, what it inserts, what it fills in with]. Typing / in a message box offers the same list.
 */
export const VARIABLES = [
  ['Company name', '[Company Name]', 'The business name, cleaned up'],
  ['City', '[City]', 'The city it\u2019s in'],
  ['State', '[State]', 'The state it\u2019s in'],
  ['Industry', '[Industry]', 'Its industry in LeadsHunter, like Plumbing'],
  ['Category', '[Category]', 'Its Google category, like Plumber'],
  ['Website', '[Website]', 'Its web address, like acme.com'],
  ['Website platform', '[Website Platform]', 'What its website is built on, like WordPress or Wix'],
  ['Site speed', '[Site Speed]', 'How long its homepage took to load, like 3.2 seconds'],
  ['Rating', '[Rating|great]', 'Its Google rating, like 4.8'],
  ['Reviews', '[Reviews|many]', 'How many Google reviews it has'],
  ['Years in business', '[Years in business|many]', 'How many years since it was founded'],
  ['Hours', '[Hours]', 'Its opening hours'],
  ['Chat tool', '[Chat tool]', 'The chat tool on its website, like Podium'],
  ['Ad platform', '[Ad platform]', SIGNAL_HINTS['Ad platform']],
  ['All ad platforms', '[All ad platforms]', SIGNAL_HINTS['All ad platforms']],
  ['Sender first name', '[Sender First Name]', 'The first name of the sender profile it goes out as'],
];
/** Signal tags used in a text: [{ key, label, fallback }], for "known for N of M leads" notes. */
const SIGNAL_KEYS = { rating: 'Rating', 'google rating': 'Rating', reviews: 'Reviews', 'review count': 'Reviews', 'google reviews': 'Reviews', 'years in business': 'Years in business', years: 'Years in business', 'year founded': 'Year founded', hours: 'Hours', 'opening hours': 'Hours', 'chat tool': 'Chat tool', 'chat widget': 'Chat tool', 'ad platform': 'Ad platform', 'ad platforms': 'Ad platform', ads: 'Ad platform', 'top ad platform': 'Ad platform', 'all ad platforms': 'All ad platforms',
  category: 'Category', website: 'Website', 'website platform': 'Website platform', platform: 'Website platform', 'site platform': 'Website platform', 'site builder': 'Website platform',
  'site speed': 'Site speed', 'load time': 'Site speed', 'page speed': 'Site speed', 'website speed': 'Site speed' };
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
/** A tag's own tooltip where "Filled in for each business" doesn't say enough (the ad platform tags). */
export const tagHint = raw => { const f = TAGS[keyOf(raw)]; return f === adTag ? SIGNAL_HINTS['Ad platform'] : f === adsTag ? SIGNAL_HINTS['All ad platforms'] : ''; };
/** True when the bracketed word is a merge tag (for highlighting in the editor). */
export const isMergeTag = raw => KNOWN.has(keyOf(raw));
