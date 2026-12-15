// Business or personal email, worked out in the browser from the address alone (no database reads or writes).
// Personal: free webmail (Gmail, Outlook, Yahoo, iCloud, AOL…) and internet-provider mail (Comcast, AT&T…).
// Business: any other domain, usually the company's own, like info@joesplumbing.com.

// Brands that run the same free mail service under many country domains: gmail.com, yahoo.co.uk, hotmail.fr, outlook.com.au…
const BRANDS = 'gmail|googlemail|yahoo|ymail|rocketmail|hotmail|outlook|live|windowslive|msn|aol|gmx|yandex|libero|protonmail|zoho|zohomail|mail';
const BRAND_RE = new RegExp(`^(${BRANDS})\\.(com|net|org|[a-z]{2})(\\.[a-z]{2})?$`);

// Single domains, checked exactly.
const PERSONAL = new Set(`
icloud.com me.com mac.com aim.com proton.me pm.me tutanota.com tuta.io fastmail.com fastmail.fm hey.com inbox.com hushmail.com
mail.ru bk.ru list.ru inbox.ru rambler.ru ya.ru web.de t-online.de freenet.de arcor.de orange.fr wanadoo.fr free.fr laposte.net sfr.fr
virgilio.it tiscali.it alice.it seznam.cz wp.pl o2.pl interia.pl onet.pl terra.com.br uol.com.br bol.com.br
qq.com 163.com 126.com sina.com naver.com hanmail.net daum.net rediffmail.com
att.net sbcglobal.net bellsouth.net pacbell.net ameritech.net flash.net swbell.net prodigy.net nvbell.net snet.net
comcast.net xfinity.com verizon.net cox.net charter.net spectrum.net twc.com rr.com roadrunner.com earthlink.net juno.com netzero.net netzero.com
optonline.net optimum.net frontier.com frontiernet.net windstream.net centurylink.net centurytel.net q.com embarqmail.com mediacombb.net
suddenlink.net bresnan.net wowway.com rcn.com ptd.net tds.net hughes.net
rogers.com shaw.ca sympatico.ca bell.net telus.net videotron.ca eastlink.ca cogeco.ca
btinternet.com btopenworld.com sky.com virginmedia.com blueyonder.co.uk ntlworld.com talktalk.net tiscali.co.uk plus.net
bigpond.com bigpond.net.au optusnet.com.au iinet.net.au tpg.com.au internode.on.net xtra.co.nz
`.trim().split(/\s+/));

/** The domain part of an address, lower case, or '' when there's no usable address. Takes the first of a list. */
export function emailDomain(email) {
  const first = String(email || '').split(/[\s,;]+/).find(s => s.includes('@')) || '';
  const d = first.slice(first.lastIndexOf('@') + 1).toLowerCase().replace(/\.$/, '');
  return d.includes('.') ? d : '';
}

/** True for free webmail and internet-provider domains (gmail.com, outlook.com, yahoo.co.uk, comcast.net…). */
export function isPersonalDomain(domain) {
  const d = String(domain || '').toLowerCase();
  return !!d && (PERSONAL.has(d) || BRAND_RE.test(d));
}

export const EK_NONE = 0, EK_BUSINESS = 1, EK_PERSONAL = 2;
/** 0 no email, 1 business, 2 personal. */
export function emailKind(email) {
  const d = emailDomain(email);
  return !d ? EK_NONE : isPersonalDomain(d) ? EK_PERSONAL : EK_BUSINESS;
}
