// One definition of "CAPTCHA", used by the website check, the browser check and the form robot.
// visible   = a challenge a person must solve (checkbox, puzzle, Turnstile box, a typed code or a sum): goes to the manual queue.
// invisible = a background score check with only a badge (reCAPTCHA v3, invisible v2): a person is never asked anything, so it's sent normally.
// Only a real widget counts. Stray words in scripts, a loader script that every page includes, a hidden response field or a
// CAPTCHA on some other form of the page (newsletter, login pop-up) never mark the contact form as having a CAPTCHA.
// The robot never solves or works around a CAPTCHA: a visible one always stops it.

/** Raw HTML without inline scripts, styles, comments and noscript fallbacks: only real markup is left. */
function markupOnly(html) {
  return String(html || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b([^>]*)>[\s\S]*?<\/script>/gi, (m, attrs) => (/\bsrc\s*=/i.test(attrs) ? `<script${attrs}></script>` : ' '))
    .replace(/<(style|noscript|template|textarea)\b[\s\S]*?<\/\1>/gi, ' ');
}
const attr = (tag, name) => { const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')); return m ? (m[2] ?? m[3] ?? m[4] ?? '') : null; };
const hasClass = (tag, re) => re.test(` ${attr(tag, 'class') || ''} `);

/** The provider and whether a widget tag (container or iframe) asks a person to do something. */
function widgetOf(tag) {
  const name = (tag.match(/^<([a-z][\w-]*)/i) || [])[1]?.toLowerCase() || '';
  const src = name === 'iframe' ? attr(tag, 'src') || '' : '';
  let type = null;
  if (src) {
    if (/google\.com\/recaptcha\/(api2|enterprise)\/anchor|recaptcha\/api\/fallback/i.test(src)) type = 'reCAPTCHA';
    else if (/hcaptcha\.com/i.test(src) && /frame=checkbox|hcaptcha\.com\/captcha/i.test(src)) type = 'hCaptcha';
    else if (/challenges\.cloudflare\.com/i.test(src)) type = 'Turnstile';
    if (!type) return null;
    return { type, visible: !/size=invisible|checkbox-invisible/i.test(src) };
  }
  if (hasClass(tag, /\s(g-recaptcha|ginput_recaptcha|elementor-g-recaptcha)\s/i)) type = 'reCAPTCHA';
  else if (hasClass(tag, /\sh-captcha\s/i)) type = 'hCaptcha';
  else if (hasClass(tag, /\scf-turnstile\s/i)) type = 'Turnstile';
  else if (hasClass(tag, /\sfrc-captcha\s/i)) type = 'Friendly Captcha';
  if (!type) return null;
  // A widget bound to the submit button, sized "invisible", with a badge position or marked v3 never asks a person anything.
  const invisible = ['button', 'input', 'a', 'form'].includes(name) || /invisible/i.test(attr(tag, 'data-size') || '') || !!(attr(tag, 'data-badge') || '').trim()
    || /v3/i.test(`${attr(tag, 'data-type') || ''} ${attr(tag, 'data-version') || ''}`) || /interaction-only/i.test(attr(tag, 'data-appearance') || '') || hasClass(tag, /invisible|recaptcha-v3/i);
  return { type, visible: !invisible };
}

/** Typed-code and sum CAPTCHAs ("What is 3 + 4?", Really Simple CAPTCHA images) in a block of form markup. */
const TEXT_CAPTCHA_NAME = /captcha|security.?code|verification.?code|anti.?spam|spam.?(check|question|answer)|human.?(check|test|verification)/i;
const NOT_A_CAPTCHA_FIELD = /(g-recaptcha|h-captcha|cf-turnstile|frc-captcha)-response|recaptcha.?(token|response|v3)|captcha.?(token|response)|captcha_settings/i;
// Kept word for word in three places (here, captchaInPage below and extension/fill.js), as each runs on its own; a test compares them.
const NUM = '(?:\\d{1,3}|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)', OPS = '(?:\\+|plus|added to|-|−|–|minus|x|×|\\*|times|multiplied by|÷|\\s/\\s|divided by)';
export const MATH_QUESTION = new RegExp(`(?<![\\w.])${NUM}\\s*(?:\\+|plus|added to|minus|x|×|\\*|times|multiplied by|÷|divided by)\\s*${NUM}\\s*(?:=|\\?|equals?\\b)|(?<![\\w.])${NUM}\\s*[-−–/]\\s*${NUM}\\s*(?:=|equals?\\b)|\\b(?:what(?:\\s+is|'s|’s)|solve|calculate|compute|how much is|answer|value|result|enter|add)(?:\\s+(?:the|this|that|result|value|answer|sum|total|of|to|for|is|simple|math|maths|problem|question|equation|please))*[\\s:]*(?<![\\w.])${NUM}\\s*${OPS}\\s*${NUM}(?![\\w/-])|\\b(?:sum|total|product|difference)\\s+(?:of|between)\\s+${NUM}\\s+(?:and|&|\\+)\\s+${NUM}\\b|\\b(?:add|multiply)\\s+${NUM}\\s+(?:and|to|by|with)\\s+${NUM}\\b`, 'i');
function textCaptchaIn(html) {
  for (const m of html.matchAll(/<input\b[^>]*>/gi)) {
    const tag = m[0], type = (attr(tag, 'type') || 'text').toLowerCase();
    if (!['text', 'number', 'tel', ''].includes(type)) continue;
    const id = `${attr(tag, 'name') || ''} ${attr(tag, 'id') || ''} ${attr(tag, 'placeholder') || ''}`;
    if (TEXT_CAPTCHA_NAME.test(id) && !NOT_A_CAPTCHA_FIELD.test(id)) return 'Text CAPTCHA';
  }
  if (/<img\b[^>]*src=["'][^"']*captcha/i.test(html) && /<input\b/i.test(html)) return 'Text CAPTCHA';
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  if (MATH_QUESTION.test(text)) return 'Math question';
  return null;
}

/**
 * Raw HTML (no JavaScript run). Returns 'reCAPTCHA', 'hCaptcha', 'Turnstile', 'Friendly Captcha', 'Text CAPTCHA', 'Math question',
 * the same with ' (invisible)' for a score check only, or null. Pass the contact form's own markup to know whether that form has one.
 */
export function captchaFromHtml(html) {
  const raw = String(html || '');
  const m = markupOnly(raw);
  let invisible = null;
  for (const t of m.matchAll(/<[a-z][\w-]*\b[^>]*>/gi)) {
    const w = widgetOf(t[0]);
    if (!w) continue;
    if (w.visible) return w.type;
    invisible = invisible || w.type;
  }
  const text = textCaptchaIn(m);
  if (text) return text;
  if (invisible) return `${invisible} (invisible)`;
  // Score checks that only show a badge: a v3 site key in the loader, an execute() call or a plugin's v3 module.
  if (/recaptcha\/(api|enterprise)\.js\?[^"'>]*render=(?!explicit)[\w-]{20,}/i.test(raw) || /grecaptcha\.(enterprise\.)?execute\s*\(/i.test(raw) || /wpcf7[-_]recaptcha|grecaptcha-badge/i.test(raw)) return 'reCAPTCHA (invisible)';
  return null;
}
export const isInvisible = (c) => /invisible/i.test(c || '');
/** A CAPTCHA that stops the robot (a person must solve it). */
export const isBlocking = (c) => !!c && !isInvisible(c);

/** Runs inside a page (pass to page.evaluate). Looks at what is actually rendered, next to the chosen form when there is one. */
export function captchaInPage() {
  const root = document.querySelector('[data-lh-root]');
  const styleOk = (el) => { for (let n = el; n && n.nodeType === 1; n = n.parentElement) { const s = getComputedStyle(n); if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity <= 0.05) return false; } return true; };
  const sized = (el, w, h) => { const r = el.getBoundingClientRect(); return r.width >= w && r.height >= h && r.right + scrollX > 0 && r.bottom + scrollY > 0 && styleOk(el); };
  // Only a widget in or right next to the chosen form counts: another form's CAPTCHA (a newsletter, a login pop-up) doesn't block this one.
  const near = (el) => {
    if (!root) return true;
    if (root.contains(el)) return true;
    const f = el.closest('form'); if (f && f !== root && f !== root.closest('form') && !f.contains(root)) return false;
    const r = el.getBoundingClientRect(), q = root.getBoundingClientRect();
    return r.left < q.right + 60 && r.right > q.left - 60 && r.top < q.bottom + 260 && r.bottom > q.top - 120;
  };
  const kindOf = (s) => /hcaptcha/i.test(s) ? 'hCaptcha' : /turnstile|challenges\.cloudflare/i.test(s) ? 'Turnstile' : /friendlycaptcha|frc-captcha/i.test(s) ? 'Friendly Captcha' : /recaptcha/i.test(s) ? 'reCAPTCHA' : null;
  let any = null;
  // 1. A challenge pop-up that is open right now (image grid, puzzle): always a person's job.
  for (const f of document.querySelectorAll('iframe[src*="/recaptcha/api2/bframe"],iframe[src*="/recaptcha/enterprise/bframe"],iframe[src*="hcaptcha.com"][src*="frame=challenge"]')) {
    if (sized(f, 200, 200)) return { kind: 'visible', type: kindOf(f.src), challenge: true };
  }
  // 2. Rendered widgets: the reCAPTCHA / hCaptcha checkbox frame, Cloudflare Turnstile's frame.
  for (const f of document.querySelectorAll('iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="challenges.cloudflare.com"],iframe[src*="friendlycaptcha"]')) {
    const src = f.src || '', type = kindOf(src);
    if (!type) continue;
    any = any || type;
    if (/bframe|frame=challenge/.test(src)) continue;
    if (/size=invisible|checkbox-invisible/.test(src) || f.closest('.grecaptcha-badge')) continue;
    if (/recaptcha/.test(src) && !/\/anchor/.test(src)) continue;
    if (sized(f, 120, 35) && near(f)) return { kind: 'visible', type };
  }
  // 3. Widget containers (also before their frame loads, and Turnstile, which draws inside a closed shadow root).
  for (const el of document.querySelectorAll('.g-recaptcha,.ginput_recaptcha,.elementor-g-recaptcha,.h-captcha,.cf-turnstile,.frc-captcha')) {
    const c = ` ${el.getAttribute("class") || ""} `;
    const type = /\sh-captcha\s/.test(c) ? 'hCaptcha' : /\scf-turnstile\s/.test(c) ? 'Turnstile' : /\sfrc-captcha\s/.test(c) ? 'Friendly Captcha' : 'reCAPTCHA';
    any = any || type;
    const tag = el.tagName;
    if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'A' || tag === 'FORM') continue;   // bound to the submit button: invisible
    if (/invisible/i.test(el.getAttribute('data-size') || '') || (el.getAttribute('data-badge') || '').trim() || /v3/i.test(`${el.getAttribute('data-type') || ''} ${el.getAttribute('data-version') || ''}`) || /interaction-only/i.test(el.getAttribute('data-appearance') || '')) continue;
    if (el.querySelector('iframe[src*="size=invisible"],iframe[src*="checkbox-invisible"]')) continue;
    if ([...el.querySelectorAll('input,textarea,select')].some(x => x.type !== 'hidden' && !/-response$/.test(x.name || ''))) continue;   // a wrapper around the form, not a widget
    if (sized(el, 120, 35) && near(el)) return { kind: 'visible', type };
  }
  // 4. Typed codes and sums inside the chosen form ("Enter the code shown", "What is 3 + 4?").
  if (root) {
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2 && styleOk(el); };
    const NAME = /captcha|security.?code|verification.?code|anti.?spam|spam.?(check|question|answer)|human.?(check|test|verification)/i;
    const NOT = /(g-recaptcha|h-captcha|cf-turnstile|frc-captcha)-response|recaptcha.?(token|response|v3)|captcha.?(token|response)|captcha_settings/i;
    const NUM = '(?:\\d{1,3}|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)', OPS = '(?:\\+|plus|added to|-|−|–|minus|x|×|\\*|times|multiplied by|÷|\\s/\\s|divided by)';
    const MATH = new RegExp(`(?<![\\w.])${NUM}\\s*(?:\\+|plus|added to|minus|x|×|\\*|times|multiplied by|÷|divided by)\\s*${NUM}\\s*(?:=|\\?|equals?\\b)|(?<![\\w.])${NUM}\\s*[-−–/]\\s*${NUM}\\s*(?:=|equals?\\b)|\\b(?:what(?:\\s+is|'s|’s)|solve|calculate|compute|how much is|answer|value|result|enter|add)(?:\\s+(?:the|this|that|result|value|answer|sum|total|of|to|for|is|simple|math|maths|problem|question|equation|please))*[\\s:]*(?<![\\w.])${NUM}\\s*${OPS}\\s*${NUM}(?![\\w/-])|\\b(?:sum|total|product|difference)\\s+(?:of|between)\\s+${NUM}\\s+(?:and|&|\\+)\\s+${NUM}\\b|\\b(?:add|multiply)\\s+${NUM}\\s+(?:and|to|by|with)\\s+${NUM}\\b`, 'i');
    // The question is often a line of its own above the box: read whatever belongs to this input alone, and the line before it.
    const around = (inp) => { let w = inp; while (w.parentElement && w.parentElement !== root && w.parentElement.querySelectorAll('input:not([type=hidden]),textarea,select').length === 1) w = w.parentElement; const before = w.previousElementSibling; return `${w === inp ? '' : w.innerText || ''} ${before && !before.querySelector('input,textarea,select') ? before.innerText || '' : ''}`.slice(-300); };
    for (const inp of root.querySelectorAll('input')) {
      if (!['text', 'number', 'tel', ''].includes((inp.getAttribute('type') || 'text').toLowerCase()) || !vis(inp)) continue;
      const lab = [inp.id && document.querySelector(`label[for="${CSS.escape(inp.id)}"]`), inp.closest('label')].filter(Boolean).map(l => l.innerText).join(' ');
      const near1 = (inp.parentElement && inp.parentElement.innerText || '').slice(0, 160);
      const sig = `${inp.name} ${inp.id} ${inp.placeholder || ''} ${inp.getAttribute('aria-label') || ''} ${lab}`;
      if (NAME.test(sig) && !NOT.test(sig)) return { kind: 'visible', type: 'Text CAPTCHA' };
      if (MATH.test(lab) || MATH.test(inp.placeholder || '') || MATH.test(inp.getAttribute('aria-label') || '') || MATH.test(near1) || MATH.test(around(inp))) return { kind: 'visible', type: 'Math question' };
    }
    for (const img of root.querySelectorAll('img[src*="captcha" i]')) if (vis(img)) return { kind: 'visible', type: 'Text CAPTCHA' };
  }
  const scripts = [...document.scripts].map(s => s.src).join(' ');
  const fromScripts = /recaptcha/i.test(scripts) ? 'reCAPTCHA' : /hcaptcha/i.test(scripts) ? 'hCaptcha' : /turnstile/i.test(scripts) ? 'Turnstile' : null;
  if (any || fromScripts || document.querySelector('.grecaptcha-badge')) return { kind: 'invisible', type: `${any || fromScripts || 'reCAPTCHA'} (invisible)` };
  return { kind: null, type: null };
}

/** Frames that can't hold the business's contact form: skip them (asking a frame that never loads can hang forever). */
const SKIP_FRAME = /^about:|^data:|^chrome|recaptcha|hcaptcha|challenges\.cloudflare|doubleclick|googlesyndication|googletagmanager|google\.com\/maps|maps\.google|youtube|vimeo|facebook\.com\/plugins|twitter\.com|instagram|tiktok|intercom|drift|tawk|livechat|zendesk|hotjar/i;
export const usableFrames = (page) => [page.mainFrame(), ...page.frames().filter(f => f !== page.mainFrame() && !f.isDetached() && !SKIP_FRAME.test(f.url() || 'about:'))];
/** frame.evaluate with a time limit. */
export function evalIn(frame, fn, arg, ms = 3000) {
  let t;
  return Promise.race([frame.evaluate(fn, arg), new Promise((_, rej) => { t = setTimeout(() => rej(new Error('frame timeout')), ms); })]).finally(() => clearTimeout(t));
}
