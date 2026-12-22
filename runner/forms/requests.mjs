// Which of a page's requests is the form being sent? A page also posts analytics, session recordings and API tokens of its
// own; reading their replies as the form's reply gives false results both ways ("blocked" when a tracker was refused,
// "sent" when a tracker was accepted).
const TELEMETRY = /(^|[./-])(frog\.wix\.com|panorama\.wixapps\.net|bi\.wix|sentry(-cdn)?\.|ingest\.sentry|google-analytics|analytics|googletagmanager|doubleclick|googleadservices|clarity\.ms|hotjar|fullstory|mouseflow|luckyorange|smartlook|logrocket|newrelic|nr-data\.net|datadoghq|bugsnag|rollbar|segment\.(io|com)|mixpanel|amplitude|heapanalytics|facebook\.com\/tr|px\.ads|bat\.bing|csp\.secureserver|events\.api\.secureserver|img\.secureserver|collected-forms|callrail|whatconverts|calltrk)|\/(collect|beacon|cdn-cgi\/rum|csp-report|_vercel\/insights|telemetry|metrics|pageview)\b/i;
const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9@.]+/g, '');
const decode = (s) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; } };

/** Pieces of the filled form that only its own request carries: the sender's email, and the start of the message. */
export function sendMarks(profile) {
  return [squash(profile.email), squash(profile.message).slice(0, 40)].filter(x => x.length >= 8);
}
/**
 * 'form'    = carries what was typed (or is a page submit): its reply decides the outcome.
 * 'unknown' = the body can't be read (binary, encoded): treated as the form's when nothing clearer was sent.
 * 'other'   = readable, without the form's contents: an API call of the site itself.
 * 'noise'   = analytics and session recorders, even when they copy what was typed.
 */
export function requestKind({ url, type, body }, marks) {
  if (type === 'document') return 'form';
  if (type === 'ping' || TELEMETRY.test(String(url).split('?')[0])) return 'noise';
  if (body == null) return 'unknown';
  // JSON writes line breaks as \n: drop them before comparing.
  const text = String(body), plain = [text, decode(text)].map(t => squash(t.replace(/\\[nrt]/g, ' ')));
  if (marks.some(m => plain.some(p => p.includes(m)))) return 'form';
  return /[A-Za-z0-9+/_-]{160,}={0,2}/.test(text) || /[\u0000-\u0008\ufffd]/.test(text) ? 'unknown' : 'other';
}
