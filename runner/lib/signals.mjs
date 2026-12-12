// Signals for messages, read from pages the website check already downloaded (no extra requests):
// years in business, chat widget, ad tracking tags. Plus a short opening-hours summary from the map listing.

/* ---------- years in business: only an explicit statement on the site counts */
const YEAR = '(1[89]\\d{2}|20\\d{2})';
const FOUNDED = [
  new RegExp(`\\b(?:established|founded|est\\.?|incorporated|opened|started)\\s*(?:in\\s+|:\\s*)?${YEAR}\\b`, 'i'),
  new RegExp(`\\b(?:in business|serving[^.!?]{0,60}?|family[- ]owned[^.!?]{0,60}?|locally owned[^.!?]{0,60}?|operating|proudly)\\s+since\\s+${YEAR}\\b`, 'i'),
  new RegExp(`\\bsince\\s+${YEAR}\\s*[,!.]?\\s*(?:we|our|the|serving|providing|family)`, 'i'),
  new RegExp(`^\\s*since\\s+${YEAR}\\b`, 'i'),
];
// "Member since 2019", "BBB accredited since 2015", "Angi Super Service Award since…": not the business's own age.
const NOT_FOUNDED = /(member|accredited|award|winner|partner|certified|licensed|rated|dealer|a\+)[^.!?]{0,25}$/i;
const YEARS_OF = /\b(?:over|more than|nearly|almost|about)?\s*(\d{1,3})\+?\s*(?:years?|yrs?)\s+(?:of\s+)?(?:experience|in business|serving|of service|in the industry|of combined experience|in the trade)/i;

/** The year the business started, or null. `text` is the page's visible text. */
export function foundedYear(text, now = new Date(), why = null) {
  const t = String(text || '').replace(/\s+/g, ' ');
  const thisYear = now.getFullYear();
  for (const [ri, re] of FOUNDED.entries()) {
    for (const m of t.matchAll(new RegExp(re.source, 'gi'))) {
      const y = +m[1], before = t.slice(Math.max(0, m.index - 40), m.index);
      if (y < 1850 || y > thisYear - 1 || NOT_FOUNDED.test(before)) continue;
      if (why) why.rule = ['established/founded', 'serving/in business since', 'since YEAR, we…', 'starts with since'][ri];
      return y;
    }
  }
  const m = t.match(YEARS_OF);
  if (m && !/combined/i.test(m[0])) { const n = +m[1]; if (n >= 2 && n <= 150) { if (why) why.rule = 'N years of experience'; return thisYear - n; } }
  return null;
}

/* ---------- chat widgets: the tool's own script or embed in the page code */
const CHAT = [
  ['Podium', /podium\.com\/(widget|connect)|connect\.podium\.com|podium-widget/i],
  ['Birdeye', /birdeye\.com\/(embed|widget)|birdeye-widget|birdeye\.com\/v2\/webchat/i],
  ['GoHighLevel', /leadconnectorhq\.com\/(loader|chat)|chat-widget[^>]{0,200}leadconnector|msgsndr\.com\/chat/i],
  ['Tidio', /code\.tidio\.co/i],
  ['Intercom', /widget\.intercom\.io|js\.intercomcdn\.com/i],
  ['Drift', /js\.driftt\.com|drift\.com\/(include|core)/i],
  ['LiveChat', /cdn\.livechatinc\.com|__lc\.license/i],
  ['tawk.to', /embed\.tawk\.to/i],
  ['HubSpot chat', /js\.usemessages\.com/i],
  ['Zendesk chat', /static\.zdassets\.com\/ekr\/snippet|zopim/i],
  ['Freshchat', /wchat\.freshchat\.com|freshchat\.com\/js/i],
  ['Crisp', /client\.crisp\.chat/i],
  ['Olark', /static\.olark\.com/i],
  ['Smartsupp', /smartsuppchat\.com/i],
  ['JivoChat', /code\.jivosite\.com|code\.jivo\.chat/i],
  ['Chatra', /call\.chatra\.io/i],
  ['Zoho SalesIQ', /salesiq\.zoho(public)?\.com/i],
  ['Pure Chat', /purechat\.com\/(VisitorWidget|widget)/i],
  ['ApexChat', /apexchat\.(net|com)/i],
  ['Ngage', /ngageics\.com|ngagelive/i],
  ['Kenect', /kenect\.com\/(widget|webchat)/i],
  ['Weave', /getweave\.com\/(widget|webchat)|weave-webchat/i],
  ['Broadly', /broadly\.com\/(webchat|widget)/i],
  ['Leadferno', /leadferno\.com/i],
  ['Facebook Messenger', /fb-customerchat|xfbml\.customerchat/i],
  ['Wix Chat', /14517e1a-3ff0-af98-408e-2bd6953c36a2/i],
];
/* ---------- ad platforms: conversion or pixel tags, not plain analytics */
const ADS = [
  ['Google Ads', /['"]AW-\d{6,}|googleadservices\.com\/pagead\/conversion|googleads\.g\.doubleclick\.net\/pagead/i],
  ['Meta', /fbq\(\s*['"]init|connect\.facebook\.net\/[^"']*\/fbevents\.js/i],
  ['TikTok', /analytics\.tiktok\.com|ttq\.load\(/i],
  ['Microsoft Ads', /bat\.bing\.com\/bat\.js|uetq\s*=|ti:\s*['"]\d{5,}/i],
  ['LinkedIn', /snap\.licdn\.com|_linkedin_partner_id/i],
  ['Pinterest', /s\.pinimg\.com\/ct\/core\.js|pintrk\(\s*['"]load/i],
  ['Snapchat', /sc-static\.net\/scevent|snaptr\(\s*['"]init/i],
  ['Nextdoor', /ads\.nextdoor\.com|ndp\(\s*['"]init/i],
  ['Reddit', /redditstatic\.com\/ads|rdt\(\s*['"]init/i],
];
const TAG_MANAGER = /googletagmanager\.com\/gtm\.js|GTM-[A-Z0-9]{5,}/;
// Inside a Google Tag Manager container or Google tag script, ads show up as tag types or conversion IDs.
const IN_CONTAINER = [
  ['Google Ads', /"__awct"|"__sp"|vtp_conversionId|AW-\d{6,}/],
  ['Meta', /fbq\(\s*\\?['"]init|fbevents\.js|"__cvt_[^"]*facebook|facebook[ _-]?pixel/i],
  ['TikTok', /analytics\.tiktok\.com|ttq\.load/i],
  ['Microsoft Ads', /bat\.bing\.com|"__baut"/i],
  ['LinkedIn', /snap\.licdn\.com|_linkedin_partner_id|"__bzi"/i],
  ['Pinterest', /pintrk|s\.pinimg\.com\/ct/i],
  ['Snapchat', /sc-static\.net\/scevent|snaptr/i],
  ['Nextdoor', /ads\.nextdoor\.com/i],
  ['Reddit', /redditstatic\.com\/ads|rdt\(/i],
];
/** Tag manager / Google tag scripts a page loads, as URLs we can download (at most 2). */
export function containerUrls(html) {
  const out = new Set(), h = String(html || '');
  for (const m of h.matchAll(/GTM-[A-Z0-9]{5,9}\b/g)) out.add(`https://www.googletagmanager.com/gtm.js?id=${m[0]}`);
  for (const m of h.matchAll(/googletagmanager\.com\/gtag\/js\?id=((?:G|GT|AW)-[A-Z0-9]{4,12})/g)) out.add(`https://www.googletagmanager.com/gtag/js?id=${m[1]}`);
  return [...out].slice(0, 2);
}
/** Ad platforms and chat tools configured inside downloaded container scripts. */
export function fromContainers(texts) {
  const all = texts.join('\n');
  return { ads: IN_CONTAINER.filter(([, re]) => re.test(all)).map(([n]) => n), chat: CHAT.find(([, re]) => re.test(all))?.[0] || '' };
}
/** Add what tag manager containers reveal: their ads and chat tools would otherwise stay hidden from the quick check. */
export function mergeContainers(g, found, readAll) {
  if (!g) return g;
  const ads = [...new Set([...(g.ads ? g.ads.split(', ') : []), ...found.ads])];
  const why = g.why;
  const out = { ...g, ads: ads.join(', '), chat: g.chat == null ? null : g.chat || found.chat, tagmgr: g.tagmgr && !readAll ? 1 : 0 };
  return Object.defineProperty(out, 'why', { value: why });
}

/** Signals from the downloaded pages (home page first). Returns { founded, chat, ads, tagmgr }:
 *  chat and ads are '' when looked for and not found; tagmgr = 1 when a tag manager could load ad tags we can't see. */
export function detectSignals(pages, now = new Date(), want = ['years', 'chat', 'ads']) {
  const htmls = pages.map(p => String(p.html || '')).filter(Boolean);
  if (!htmls.length) return null;
  const all = htmls.join('\n');
  // A signal not asked for stays null ("not checked"), so it isn't shown as "none found".
  const chat = want.includes('chat') ? CHAT.find(([, re]) => re.test(all))?.[0] || '' : null;
  const ads = want.includes('ads') ? ADS.filter(([, re]) => re.test(all)).map(([n]) => n).join(', ') : null;
  const tagmgr = want.includes('ads') && TAG_MANAGER.test(all) ? 1 : 0;
  // Years: the home page, then the other pages (an About page often says it).
  let founded = want.includes('years') ? null : undefined;   // undefined: not asked for, so not sent
  const why = {};
  if (want.includes('years')) for (const h of htmls) { founded = foundedYear(visibleText(h), now, why); if (founded) break; }
  return Object.defineProperty({ founded, chat, ads, tagmgr }, 'why', { value: why.rule || null });   // not enumerable: not sent to the app
}
export function visibleText(html) {
  return String(html || '').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<\/(p|div|li|h\d|br|section|td|span|a)>/gi, '. ').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&#8217;|&rsquo;/g, '’').replace(/\s+/g, ' ');
}

/* ---------- opening hours: {"Monday": ["8 AM–5 PM"], …} → "Mon–Fri 8 AM–5 PM, Sat 9 AM–1 PM, Sun closed" */
const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export function hoursSummary(open) {
  if (!open || typeof open !== 'object' || Array.isArray(open)) return null;
  const byDay = new Map(Object.entries(open).map(([d, v]) => [String(d).trim().toLowerCase(), v]));
  const slot = d => {
    const v = byDay.get(d); if (v == null) return null;
    const s = (Array.isArray(v) ? v : [v]).map(x => String(x).replace(/[   ]/g, ' ').replace(/\s*[–-]\s*/g, '–').trim()).filter(Boolean).join(', ');
    return /^closed$/i.test(s) ? 'closed' : /24 hours/i.test(s) ? 'open 24 hours' : s || null;
  };
  const slots = DAYS.map(slot);
  if (slots.every(s => s == null)) return null;
  if (slots.every(s => s === 'open 24 hours')) return 'Open 24 hours';
  const parts = [];
  for (let i = 0; i < 7;) {
    let j = i; while (j + 1 < 7 && slots[j + 1] === slots[i]) j++;
    if (slots[i] != null) parts.push(`${SHORT[i]}${j > i ? (j === i + 1 ? `, ${SHORT[j]}` : `–${SHORT[j]}`) : ''} ${slots[i]}`);
    i = j + 1;
  }
  return parts.join(', ').slice(0, 160);
}
