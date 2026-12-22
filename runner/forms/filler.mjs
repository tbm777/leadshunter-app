// LeadsHunter form engine: find the contact form, give every field a valid value, submit, and prove the result.
// Works on a Playwright Page. Never bypasses CAPTCHAs: those are reported as manual.
import { brandedFile } from './files.mjs';
import { captchaInPage, usableFrames, evalIn } from './captcha-probe.mjs';
import { personalize, cleanCompanyName } from './personalize.mjs';
import { requestKind, sendMarks } from './requests.mjs';

const SUCCESS = /(thank\s?(you|s)\b|message (has been |was )?(sent|received|delivered)|we('ll| will) (be in touch|get back|contact you|respond|reach out)|successfully (sent|submitted|received)|(sent|submitted|received) successfully|submission (has been |was |is )?(received|successful|complete)|request (has been |was )?(received|sent|submitted)|we (have|'ve) (received|got)|form (has been |was )?(submitted|sent)|thanks for (reaching|contacting|getting|your|submitting|the message)|your (message|inquiry|enquiry|request|submission) (has been|was|is) |got your (message|request|inquiry)|message received|someone (from our team )?will (be in touch|contact you|get back|reach out)|(a|one of our) (team member|representative|specialist)s? will (be in touch|contact you|get back|reach out))/i;
const SUBMIT_TEXT = /^(send|submit|send message|send now|submit (form|request|message|inquiry)|request|get (a |my |your )?(free )?(quote|estimate)|request (a )?(quote|estimate|call|callback|appointment|service)|contact( us| me)?|book( now)?|schedule|get started|send request|let'?s talk|get in touch|reach out|go)\b/i;
const NEXT_TEXT = /^(next|continue|proceed|next step|go to step|forward)\b/i;
// The site says no after a send: a spam filter or score check rejected it (never retried), or its own mail system failed.
const SPAM_REJECT = /captcha|recaptcha|robot|\bspam\b|\bbot\b|suspicious|security (check|token|verification)|verification failed|could not verify|human verification|blocked/i;
const SITE_FAIL = /((error|problem|unable|could ?n[o']t|failed|failure)\b.{0,40}\b(send|sending|submit|submitting|process|deliver)|try again later|server error|something went wrong|internal error|service unavailable|mail_failed)/i;
// Messages a form shows once it was sent (WordPress builders, Webflow, Squarespace, Divi, HubSpot…).
const SUCCESS_SEL = '.wpcf7-mail-sent-ok,.wpcf7 form.sent .wpcf7-response-output,.wpforms-confirmation-container,.wpforms-confirmation-container-full,.gform_confirmation_message,.gform_confirmation_wrapper,.nf-response-msg,.frm_message,.elementor-message-success,.w-form-done,.form-submission-text,.ff-message-success,.forminator-success,.et-pb-contact-message,.submitted-message,.thank-you-message,.thankyou-message,.success-message,.form-success,.alert-success,.message-success';
const ERROR_SEL = '[role="alert"],.error,.errors,.field-error,.invalid-feedback,.help-block.error,.wpcf7-not-valid-tip,.gfield_validation_message,.wpforms-error,.form-error,.error-message,.err,[class*="error-msg"],.elementor-message-danger,.elementor-error .elementor-message,.nf-error-msg,.frm_error,.ff-el-is-error .error,.forminator-error-message,.w-form-fail,.parsley-errors-list li,[aria-live="assertive"]';

/* ------------------------------------------------------------------ in-page scanner */
// Runs inside the page/frame. Picks the best contact container and tags its fields with data-lh ids.
function scanInPage(prevMax) {
  // Cut out of view with CSS clipping: on the page, but nobody can see it.
  const cut = (s) => (/absolute|fixed/.test(s.position) && /^rect\(\s*(\d+)(?:px)?[, ]+(\d+)(?:px)?[, ]+\1(?:px)?[, ]+\2(?:px)?\s*\)$/.test(s.clip)) || /inset\(\s*(100|[5-9]\d)(\.\d+)?%|circle\(\s*0|polygon\(\s*0(px|%)? 0(px|%)?(, 0(px|%)? 0(px|%)?)+\s*\)/.test(s.clipPath || '');
  const vis = (el) => {
    if (!el || !el.isConnected) return false;
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity < 0.05 || cut(s)) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    if (r.right + scrollX < 0 || r.bottom + scrollY < 0 || r.left > innerWidth + 2000) return false;
    if (el.closest('[aria-hidden="true"]')) return false;
    let p = el.parentElement;
    while (p && p !== document.body) { const ps = getComputedStyle(p); if (ps.display === 'none' || ps.visibility === 'hidden' || +ps.opacity < 0.05 || cut(ps)) return false; if (ps.overflow === 'hidden' && p.getBoundingClientRect().height < 2) return false; p = p.parentElement; }
    return true;
  };
  const txt = (el) => (el ? (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim() : '');
  const labelOf = (el) => {
    const parts = [];
    if (el.id) { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l) parts.push(txt(l)); }
    const wrap = el.closest('label'); if (wrap) parts.push(txt(wrap));
    if (el.getAttribute('aria-label')) parts.push(el.getAttribute('aria-label'));
    const lb = el.getAttribute('aria-labelledby'); if (lb) lb.split(/\s+/).forEach(id => { const n = document.getElementById(id); if (n) parts.push(txt(n)); });
    if (!parts.length && !el.getAttribute('placeholder')) {
      // nearest preceding text inside the field's wrapper (fieldset legend, div label, p), never outside the form
      const stop = el.closest('form');
      let w = el.parentElement, hops = 0;
      while (w && hops < 3 && !parts.length && w !== (stop && stop.parentElement)) {
        const cand = [...w.querySelectorAll('label,legend,.label,span,p,div,strong,b')].filter(n => !n.contains(el) && n.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING && /[a-z]/i.test(txt(n)) && txt(n).length < 80 && !n.querySelector('input,select,textarea'));
        if (cand.length) { let c = cand[cand.length - 1]; while (c.parentElement && cand.includes(c.parentElement)) c = c.parentElement; parts.push(txt(c)); }
        w = w.parentElement; hops++;
      }
    }
    return parts.join(' ').slice(0, 160);
  };
  const isField = (el) => {
    const t = el.tagName;
    if (t === 'TEXTAREA' || t === 'SELECT') return true;
    if (t === 'INPUT') return !['hidden', 'submit', 'button', 'image', 'reset'].includes((el.type || 'text').toLowerCase());
    if (el.isContentEditable && el.getAttribute('contenteditable') !== 'false' && !el.parentElement?.isContentEditable) return true;
    const role = el.getAttribute('role');
    return role === 'combobox' || (role === 'button' && el.getAttribute('aria-haspopup') === 'listbox') || el.hasAttribute('data-lh-select');
  };
  const fieldsIn = (root) => [...root.querySelectorAll('input,textarea,select,[contenteditable],[role="combobox"],[role="button"][aria-haspopup="listbox"],[data-lh-select]')].filter(isField);
  const scoreRoot = (root) => {
    const f = fieldsIn(root).filter(e => vis(e) || ((e.type === 'checkbox' || e.type === 'radio') && e.closest('label') && vis(e.closest('label'))));
    if (!f.length) return -99;
    let s = 0;
    const text = f.filter(e => e.tagName === 'INPUT' && /text|email|tel|url|^$/.test(e.type || 'text'));
    if (f.some(e => e.tagName === 'TEXTAREA' || e.isContentEditable)) s += 6;
    if (f.some(e => e.type === 'email' || /mail/i.test(e.name + labelOf(e)))) s += 3;
    if (f.some(e => e.type === 'tel' || /phone/i.test(e.name + labelOf(e)))) s += 2;
    s += Math.min(4, text.length);
    // Only the action's path says what the form is for: the site's own address ("researchpros.com") never does.
    const act = (() => { try { return root.tagName === 'FORM' && root.getAttribute('action') ? new URL(root.getAttribute('action'), location.href).pathname : ''; } catch { return ''; } })();
    if (root.getAttribute && (root.getAttribute('role') === 'search' || /search/i.test(root.className + ' ' + act))) s -= 20;
    if (f.length === 1 && /search|^s$|^q$/i.test(f[0].name || f[0].type)) s -= 20;
    if (f.length <= 2 && !f.some(e => e.tagName === 'TEXTAREA') && f.some(e => e.type === 'email') && !f.some(e => /name/i.test(e.name + labelOf(e)))) s -= 8; // newsletter
    if (/newsletter|subscribe|login|sign.?in|password/i.test((root.className || '') + ' ' + (root.id || '') + ' ' + act)) s -= 10;
    if (f.some(e => e.type === 'password')) s -= 30;
    // A contact form always has somewhere to write a message (possibly on a later step). Without one it's a signup, login or newsletter form.
    const all = fieldsIn(root);
    if (!all.some(e => e.tagName === 'TEXTAREA' || e.isContentEditable || /message|comment|question|details|inquiry|enquiry|describe|project|how can we help|tell us/i.test(`${e.name} ${labelOf(e)} ${e.getAttribute('placeholder') || ''}`))) return -50;
    const btns = [...root.querySelectorAll('button,input[type="submit"],[role="button"]')].map(b => txt(b) || b.value || '').join(' | ');
    if (/sign ?up|create (an |your )?account|\bregister\b|join (now|free|us|today)|log ?in|sign ?in|subscribe|get the app|download the app/i.test(btns)) s -= 25;
    if (all.some(e => /user.?name|confirm.?password|create.?password|new.?password/i.test(`${e.name} ${labelOf(e)}`))) s -= 25;
    return s;
  };
  let roots = [...document.querySelectorAll('form')];
  // Containers without <form>: the closest ancestor of a textarea that also holds a button.
  for (const ta of document.querySelectorAll('textarea,[contenteditable="true"]')) {
    if (ta.closest('form')) continue;
    let p = ta.parentElement;
    while (p && p !== document.body && !p.querySelector('button,[role="button"],input[type="submit"]')) p = p.parentElement;
    if (p && !roots.includes(p)) roots.push(p);
  }
  let best = null, bestScore = -99;
  const kept = document.querySelector('[data-lh-root]');
  if (kept) { best = kept; bestScore = Math.max(3, scoreRoot(kept)); } // stay on the chosen form across wizard steps
  else for (const r of roots) { const sc = scoreRoot(r); if (sc > bestScore) { bestScore = sc; best = r; } }
  if (!best || bestScore < 3) return { found: false, login: !!document.querySelector('input[type="password"]') };
  best.setAttribute('data-lh-root', '1');
  window.__lhDoc = window.__lhDoc || Math.random(); // marks this document, so a reloaded page is never mistaken for a closed form
  const page = document.body.innerText || '';
  // Only a challenge a person must solve counts; invisible score checks (badge only) are sent normally.
  const probe = window.__lhProbe ? window.__lhProbe() : { kind: null, type: null };
  const captcha = probe.kind === 'visible', captchaType = probe.type;
  let n = prevMax;
  const fields = [];
  // The styled dropdown people click, next to the real hidden <select>.
  const standIn = (el) => { const near = (n) => vis(n) && n.tagName !== 'LABEL' && !n.querySelector('input:not([type=hidden]),textarea') && !n.matches('input,textarea,button[type=submit]'); return [el.previousElementSibling, el.nextElementSibling].some(n => n && near(n)) || (!!el.parentElement && el.parentElement.tagName !== 'FORM' && vis(el.parentElement) && [...el.parentElement.children].some(n => n !== el && near(n))); };
  for (const el of fieldsIn(best)) {
    const type = (el.tagName === 'INPUT' ? (el.type || 'text') : el.tagName.toLowerCase()).toLowerCase();
    const isChoice = type === 'checkbox' || type === 'radio';
    const label = labelOf(el);
    const visible = vis(el) || (isChoice && el.closest('label') && vis(el.closest('label'))) || (isChoice && el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`) && vis(document.querySelector(`label[for="${CSS.escape(el.id)}"]`))) || (type === 'file' && el.closest('label,div') && vis(el.closest('label,div')));
    const nm = (el.name || el.id || '');
    // Spam traps: honeypot names, or inputs hidden from screen readers and skipped by Tab (WPForms, Gravity Forms…). Filling one gets the message thrown away.
    const trap = /honey|hpot|^hp[_-]?|ohnohoney|leave.*(blank|empty)|do not fill|bot.?check|^url2$|^website2$|^fax_only$|^confirm_url$/i.test(nm + ' ' + label) || (el.tabIndex === -1 && !isChoice && el.getAttribute('autocomplete') === 'off' && !vis(el)) || (!isChoice && el.getAttribute('aria-hidden') === 'true' && el.tabIndex === -1) || !!el.closest('[aria-hidden="true"][tabindex="-1"]')
      || (!isChoice && el.tagName !== 'SELECT' && type !== 'file' && +getComputedStyle(el).zIndex < 0)   // tucked behind the page
      || (el.tagName === 'SELECT' && !vis(el) && !el.required && !standIn(el));   // a hidden dropdown with no styled one in its place
    if (!el.hasAttribute('data-lh')) el.setAttribute('data-lh', String(++n));
    const req = el.required || el.getAttribute('aria-required') === 'true' || /\*\s*$|\*\s|required/i.test(label) || /required/i.test(el.className || '');
    const opts = el.tagName === 'SELECT' ? [...el.options].map(o => ({ value: o.value, text: o.text.trim(), disabled: o.disabled })) : [];
    let group = null;
    if (isChoice && el.name) group = el.name;
    // Labels for radio/checkbox groups: the group's legend or heading, plus the option's own label.
    let groupLabel = '';
    if (isChoice) {
      const fs = el.closest('fieldset'); if (fs && fs.querySelector('legend')) groupLabel = txt(fs.querySelector('legend'));
      if (!groupLabel) { let w = el.parentElement, hops = 0; while (w && hops < 4) { if (w.querySelectorAll(`input[name="${CSS.escape(el.name || '')}"]`).length > 1) { const h = [...w.querySelectorAll('label,legend,p,span,div,strong')].find(x => !x.querySelector('input') && txt(x).length < 90 && txt(x).length); if (h) groupLabel = txt(h); break; } w = w.parentElement; hops++; } }
    }
    fields.push({
      id: el.getAttribute('data-lh'), tag: el.tagName.toLowerCase(), type, name: el.name || '', elId: el.id || '', label, groupLabel, placeholder: el.getAttribute('placeholder') || '',
      required: !!req, visible: !!visible, trap: !!trap && !visible ? true : !!trap, disabled: !!el.disabled, readonly: !!el.readOnly,
      options: opts, group, checked: !!el.checked, value: el.value ?? '', ownText: isChoice ? txt(el.closest('label')) || (el.id && txt(document.querySelector(`label[for="${CSS.escape(el.id)}"]`))) || el.value : '',
      min: el.getAttribute('min'), max: el.getAttribute('max'), step: el.getAttribute('step'), minLength: el.minLength > 0 ? el.minLength : null, maxLength: el.maxLength > 0 ? el.maxLength : null,
      pattern: el.getAttribute('pattern'), accept: el.getAttribute('accept') || '', multiple: !!el.multiple, autocomplete: el.getAttribute('autocomplete') || '',
      role: el.getAttribute('role') || '', contentEditable: !!el.isContentEditable,
    });
  }
  // Buttons: inside the form, tied to it with form="id", or (for forms whose button sits just outside) in the next wrappers up.
  const BTN = 'button,input[type="submit"],input[type="button"],input[type="image"],[role="button"],a.button,a.btn,a[class*="button" i],a[class*="btn" i],a[class*="submit" i],div[class*="submit" i],span[class*="submit" i]';
  const SUBMITISH = /^(send|submit|request|get (a |my |your )?(free )?(quote|estimate)|contact|book|schedule|get started|let'?s talk|get in touch)\b/i;
  const label = (b) => (txt(b) || b.value || b.getAttribute('alt') || b.getAttribute('aria-label') || b.getAttribute('title') || '').trim();
  let btnEls = [...best.querySelectorAll(BTN)].filter(b => vis(b) && !b.closest('[data-lh-btn-skip]') && (b.tagName !== 'DIV' && b.tagName !== 'SPAN' || !b.querySelector('button,input,a')));
  if (best.tagName === 'FORM' && best.id) btnEls.push(...[...document.querySelectorAll(`button[form="${CSS.escape(best.id)}"],input[form="${CSS.escape(best.id)}"]`)].filter(vis));
  if (!btnEls.some(b => SUBMITISH.test(label(b)) || (b.getAttribute('type') || '').toLowerCase() === 'submit')) {
    let w = best.parentElement;
    for (let hop = 0; w && w !== document.body && hop < 3; hop++, w = w.parentElement) {
      const near = [...w.querySelectorAll(BTN)].filter(b => vis(b) && !best.contains(b) && SUBMITISH.test(label(b)) && !(b.closest('form') && b.closest('form') !== best));
      if (near.length) { btnEls.push(near[0]); break; }
    }
  }
  btnEls = [...new Set(btnEls)];
  const buttons = btnEls.map(b => {
    if (!b.hasAttribute('data-lh-btn')) b.setAttribute('data-lh-btn', String(++n));
    return { id: b.getAttribute('data-lh-btn'), text: label(b).slice(0, 60), type: (b.getAttribute('type') || (b.tagName === 'BUTTON' ? 'submit' : '')).toLowerCase(), tag: b.tagName.toLowerCase() };
  });
  // No button anywhere, but a real <form>: the browser's own submit (with its validation and the site's submit handlers) still works.
  if (!buttons.length && best.tagName === 'FORM') buttons.push({ id: '__form', text: '', type: 'submit', tag: 'form' });
  const mailto = best.tagName === 'FORM' && /^\s*mailto:/i.test(best.getAttribute('action') || '');
  return { found: true, score: bestScore, captcha, captchaType, fields, buttons, maxId: n, isForm: best.tagName === 'FORM', mailto, method: best.tagName === 'FORM' ? (best.getAttribute('method') || 'get').toLowerCase() : '', textLen: page.length };
}

/* ------------------------------------------------------------------ classification and values */
const has = (re, f) => re.test(`${f.label} ${f.groupLabel} ${f.name} ${f.elId} ${f.placeholder} ${f.autocomplete}`);
export function classify(f) {
  const t = f.type;
  if (t === 'file') return 'file';
  if (t === 'checkbox') return has(/agree|consent|terms|privacy|policy|accept|authori[sz]|permission|opt.?in|acknowledg|gdpr|i understand|i confirm|sms|text messages|contact me|not a robot/i, f) ? 'consent' : 'checkbox';
  if (t === 'radio') return 'radio';
  if (f.tag === 'select' || f.role === 'combobox' || f.role === 'button') {
    if (has(/state|province|region/i, f)) return 'state';
    if (has(/country/i, f)) return 'country';
    return 'select';
  }
  if (t === 'range') return 'range';
  if (t === 'date' || t === 'datetime-local' || t === 'month' || t === 'week') return 'date';
  if (t === 'time') return 'time';
  if (t === 'color') return 'color';
  if (has(/confirm|verify|re-?enter|repeat|again/i, f) && has(/mail/i, f)) return 'confirm_email';
  if (t === 'email' || has(/e-?mail/i, f)) return 'email';
  if (t === 'tel' || has(/phone|mobile|cell|\btel\b|telephone|contact number/i, f)) return 'phone';
  if (has(/first.?name|fname|given.?name|^first$|\bfirst\b/i, f)) return 'first';
  if (has(/last.?name|lname|surname|family.?name|^last$|\blast\b/i, f)) return 'last';
  if (t === 'url' || has(/website|\burl\b|web site|domain/i, f)) return 'website';
  if (has(/company|business|organi[sz]ation|firm|employer/i, f) && !has(/name of your (home|house)/i, f)) return 'company';
  if (has(/subject|topic|regarding|title|reason for/i, f) && f.tag !== 'textarea') return 'subject';
  if (f.tag === 'textarea' || f.contentEditable || has(/message|comment|question|details|describe|inquiry|enquiry|project|notes|how can we help|tell us|requirements|description/i, f)) return 'message';
  if (has(/zip|postal|post.?code/i, f)) return 'zip';
  if (has(/\bcity\b|town|suburb/i, f)) return 'city';
  if (has(/address|street/i, f)) return 'address';
  if (has(/full.?name|your.?name|\bname\b|contact.?person/i, f)) return 'name';
  if (t === 'number') return 'number';
  if (has(/budget|price|cost|amount/i, f)) return 'budget';
  if (has(/hear|find us|referr|source/i, f)) return 'source';
  return 'text';
}

const PLACEHOLDER_OPT = /^(select|choose|please|pick|--|—|-\s|none selected|\s*$|click|tap|\.\.\.)/i;
const PREFER = {
  select: /general|other|inquiry|enquiry|question|quote|estimate|consult|information|info|contact/i,
  source: /google|search|internet|online|web/i,
  radio: /email|e-mail|general|other|inquiry|quote|no preference|any|yes/i,
};
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
function chooseOption(f, cls, options, profile) {
  const real = options.filter(o => !o.disabled && String(o.value).trim() !== '' && !PLACEHOLDER_OPT.test(o.text));
  if (!real.length) return options.find(o => !o.disabled && o.value !== '') || null;
  if (cls === 'state' && profile.state) { const s = profile.state.toLowerCase(); const m = real.find(o => o.value.toLowerCase() === s || o.text.toLowerCase() === s || (profile.stateName && o.text.toLowerCase() === profile.stateName.toLowerCase())); if (m) return m; }
  if (cls === 'country') { const m = real.find(o => /united states|^us$|^usa$/i.test(o.text) || /^us$/i.test(o.value)) || real.find(o => (profile.country || '').toLowerCase() === o.text.toLowerCase()); if (m) return m; }
  const pref = has(/hear|find us|referr|source/i, f) ? PREFER.source : PREFER.select;
  const preferred = real.filter(o => pref.test(o.text));
  return preferred.length ? preferred[0] : pick(real);
}
// A usable URL for website fields, even when the profile has none.
const urlOf = (p) => { const w = String(p.website || '').trim(); return !w || w === 'N/A' ? (p.email && p.email.includes('@') ? `https://${p.email.split('@')[1]}` : 'https://example.com') : /^https?:\/\//i.test(w) ? w : `https://${w}`; };
const digitsOf = s => String(s || '').replace(/\D/g, '');
function phoneVariants(phone) {
  let d = digitsOf(phone); if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
  if (d.length !== 10) return [phone, d];
  const a = d.slice(0, 3), b = d.slice(3, 6), c = d.slice(6);
  return [`(${a}) ${b}-${c}`, `${a}-${b}-${c}`, d, `${a}.${b}.${c}`, `${a} ${b} ${c}`, `+1${d}`, `+1 ${a} ${b} ${c}`, `+1 (${a}) ${b}-${c}`, `1${d}`, `(${a})${b}-${c}`];
}
// Put our digits into the shape of an example like 555-555-5555 or (555) 555 5555.
function mirrorFormat(example, phone) { let d = digitsOf(phone); const need = (example.match(/\d/g) || []).length; if (d.length > need) d = d.slice(-need); let i = 0; return example.replace(/\d/g, () => d[i++] ?? '0'); }
const nextBusinessDay = (min) => { const d = new Date(); d.setDate(d.getDate() + 2); while ([0, 6].includes(d.getDay())) d.setDate(d.getDate() + 1); if (min && new Date(min) > d) return new Date(min); return d; };
const iso = d => d.toISOString().slice(0, 10);
function fitPattern(pattern, candidates) {
  if (!pattern) return candidates[0];
  let re; try { re = new RegExp(`^(?:${pattern})$`, 'v'); } catch { try { re = new RegExp(`^(?:${pattern})$`); } catch { return candidates[0]; } }
  return candidates.find(c => re.test(String(c))) ?? null;
}
function genFromPattern(pattern) {
  // Simple generator for common patterns: digits, letters, fixed lengths.
  const m = pattern.match(/^\\d\{(\d+)(?:,(\d+))?\}$|^\[0-9\]\{(\d+)(?:,(\d+))?\}$/);
  if (m) return '1'.repeat(+(m[1] || m[3]));
  if (/^\[A-Za-z\s?\]/.test(pattern)) return 'Info';
  return null;
}
const pad = (s, n) => { let out = s; const extra = [' Thank you for your time.', ' I look forward to hearing from you.', ' Please let me know a good time to talk.', ' Have a great day.']; let i = 0; while (out.length < n) out += extra[i++ % extra.length]; return out; };

export function valueFor(f, cls, profile) {
  const fit = (v) => { let s = String(v ?? ''); if (f.minLength && s.length < f.minLength) s = cls === 'message' ? pad(s, f.minLength) : s.padEnd(f.minLength, '.'); if (f.maxLength && s.length > f.maxLength) s = s.slice(0, f.maxLength); return s; };
  switch (cls) {
    case 'first': return fit(profile.firstName);
    case 'last': return fit(profile.lastName);
    case 'name': return fit(`${profile.firstName} ${profile.lastName}`);
    case 'email': case 'confirm_email': return fit(profile.email);
    case 'company': return fit(profile.company || `${profile.firstName} ${profile.lastName}`);
    case 'website': return fit(f.type === 'url' || /http/i.test(f.placeholder) || !profile.website || profile.website === 'N/A' ? urlOf(profile) : profile.website);
    case 'subject': return fit(profile.subject);
    case 'message': return fit(profile.message);
    case 'phone': { if (f.type === 'number') { const d = digitsOf(profile.phone); return d.length === 11 && d[0] === '1' ? d.slice(1) : d; } const v = phoneVariants(profile.phone); const byPh = /\(\d{3}\)/.test(f.placeholder) ? v[0] : /^\d{3}-\d{3}/.test(f.placeholder) ? v[1] : /^\d{10}$/.test(f.placeholder.replace(/\D/g, '')) && !/\D/.test(f.placeholder) ? v[2] : null; const pv = fitPattern(f.pattern, v); const pick1 = f.pattern ? pv : byPh || (f.maxLength && f.maxLength <= 10 ? v[2] : v[0]); return fit(pick1 ?? v[2]); }
    case 'zip': { const z = profile.zip || '78701'; return fit(fitPattern(f.pattern, [z, z.slice(0, 5), z.replace(/\s/g, '')]) ?? z); }
    case 'city': return fit(profile.city || 'Austin');
    case 'address': return fit(profile.address || '100 Main St');
    case 'number': case 'budget': {
      const min = f.min !== null && f.min !== '' ? +f.min : null, max = f.max !== null && f.max !== '' ? +f.max : null, step = f.step && f.step !== 'any' ? +f.step : 1;
      let v = cls === 'budget' && min !== null && max !== null ? (min + max) / 2 : min !== null ? Math.max(min, 1) : 1;
      if (max !== null) v = Math.min(v, max);
      if (step && min !== null) v = min + Math.round((v - min) / step) * step; else if (step) v = Math.round(v / step) * step || step;
      if (cls === 'budget' && f.type !== 'number' && !f.min) return fit(profile.budget || '5000');
      return String(v);
    }
    case 'date': { const d = nextBusinessDay(f.min); if (f.max && d > new Date(f.max)) return f.max; if (f.type === 'date') return iso(d); if (f.type === 'datetime-local') return iso(d) + 'T10:00'; if (f.type === 'month') return iso(d).slice(0, 7); return fit(`${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`); }
    case 'time': return f.min && f.min > '10:00' ? f.min : '10:00';
    case 'color': return '#336699';
    case 'source': return fit('Online search');
    default: {
      const cands = ['N/A', 'None', 'Other', '1', 'Yes', profile.company || 'Info', profile.city || 'Austin'];
      const lbl = `${f.label} ${f.placeholder}`.toLowerCase();
      if (/ready to start|timeline|time ?frame|how soon|start date|when (would|do|are|can) you/.test(lbl) && !f.pattern) return fit('As soon as possible');
      if (/date|when/.test(lbl)) return valueFor({ ...f, type: 'text' }, 'date', profile);
      if (/how many|number of|\bqty\b|quantity|square f|sq\.? ?ft/.test(lbl)) return fit(fitPattern(f.pattern, ['1', '10', '100']) ?? '1');
      if (f.pattern) return fit(fitPattern(f.pattern, cands) ?? genFromPattern(f.pattern) ?? 'N/A');
      return fit(f.minLength && f.minLength > 3 ? 'No additional details' : 'N/A');
    }
  }
}

/* ------------------------------------------------------------------ messages around the form */
/** Visible error messages that belong to the chosen form: inside it, or right next to it and not inside another form or a cookie banner. */
export async function scopedErrors(frame) {
  return evalIn(frame, (sel) => {
    const root = document.querySelector('[data-lh-root]');
    const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 1 && r.height > 1 && s.display !== 'none' && s.visibility !== 'hidden' && +s.opacity > 0.05; };
    const mine = (e) => {
      if (!root) return true;
      if (root.contains(e)) return true;
      if (e.closest('[class*="cookie" i],[id*="cookie" i],[class*="consent" i],[id*="consent" i],[class*="gdpr" i]')) return false;
      const f = e.closest('form'); if (f && f !== root && !f.contains(root)) return false;
      const r = e.getBoundingClientRect(), q = root.getBoundingClientRect();
      return r.left < q.right + 40 && r.right > q.left - 40 && r.top < q.bottom + 160 && r.bottom > q.top - 160;
    };
    const errs = [];
    for (const e of document.querySelectorAll(sel)) {
      const t = (e.innerText || '').replace(/\s+/g, ' ').trim(); if (!t || !vis(e) || t.length > 220 || !mine(e)) continue;
      if (e.querySelector('input,textarea,select')) continue;   // a whole field group marked "error", its message is matched on its own
      // The send button's own label ("Send"), when the button or the box around it is marked "error": not a message. Read as one,
      // a form the site had accepted was pressed again and then called a failure.
      const B = 'button,input[type=submit],[role=button]', b = e.closest(B) || e.querySelector(B);
      if (b && t === (b.innerText || '').replace(/\s+/g, ' ').trim() && !/error|fail|try again|invalid|required|wrong|problem/i.test(t)) continue;
      let fieldId = null;
      const ref = e.getAttribute('id') && document.querySelector(`[aria-describedby~="${CSS.escape(e.id)}"]`);
      const one = (box) => { if (!box) return null; const fs = box.querySelectorAll('[data-lh]'); const names = new Set([...fs].map(x => x.name || x.getAttribute('data-lh'))); return fs.length && names.size === 1 ? fs[0] : null; };
      const prev = e.previousElementSibling;
      const near = ref || (prev && prev.matches('[data-lh]') ? prev : null) || (prev && one(prev)) || one(e.parentElement) || one(e.parentElement?.parentElement);
      if (near && (!root || root.contains(near))) fieldId = near.getAttribute('data-lh');
      if (!errs.some(x => x.text === t && x.fieldId === fieldId)) errs.push({ text: t, fieldId });
    }
    for (const el of document.querySelectorAll('[data-lh-root] [data-lh][aria-invalid="true"]')) if (vis(el)) errs.push({ text: 'invalid', fieldId: el.getAttribute('data-lh') });
    return errs;
  }, ERROR_SEL, 4000);
}

/** Visible "message sent" boxes in any frame (texts only), used before and after the click. */
export async function successTexts(page) {
  const out = [];
  for (const fr of usableFrames(page)) {
    const t = await evalIn(fr, (sel) => [...document.querySelectorAll(sel)].filter(e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.display !== 'none' && s.visibility !== 'hidden' && +s.opacity > 0.05; })
      .map(e => (e.innerText || '').replace(/\s+/g, ' ').trim()).filter(x => x && x.length < 400), SUCCESS_SEL, 2500).catch(() => []);
    out.push(...t);
  }
  return out;
}

/* ------------------------------------------------------------------ the engine */
/**
 * Wait until the page is ready to fill: a contact form (or a form builder's frame) is on the page, plus a short grace
 * for its scripts, or the network goes quiet, whichever comes first (at most 6 s). Pages with analytics or chat
 * widgets never go quiet, so waiting for silence alone wasted the full 6 s on them. A CAPTCHA that loads late is still
 * caught: the engine checks again just before it submits.
 */
export async function settle(page, max = 6000) {
  const formReady = page.waitForFunction(() => {
    const q = (s) => document.querySelector(s);
    return !!(q('form textarea') || (q('textarea') && q('input[type=email], input[type=tel], input[name*=mail i]')) ||
      q('iframe[src*="form" i], iframe[src*="hsforms"], iframe[src*="jotform"], iframe[src*="typeform"], iframe[title*="form" i]'));
  }, null, { timeout: max, polling: 250 }).then(() => page.waitForTimeout(700)).catch(() => {});
  const quiet = page.waitForLoadState('networkidle', { timeout: max }).catch(() => {});
  await Promise.race([formReady, quiet]);
}

/** Wording that asks salespeople or vendors not to use the contact form. Runs in the page; returns the phrase found. */
export function noSolicitation() {
  const t = (document.body ? document.body.innerText : '').slice(0, 60000).replace(/\s+/g, ' ');
  const m = t.match(/\b(no solicit(ation|ations|ing|ors)( please)?|solicitations? (are|is|will) not( be)? (accepted|welcome|answered|responded to)|we do not accept solicitations?|not accepting (solicitations?|sales (inquiries|calls|pitches))|(sales|vendor|marketing|seo) (inquiries|pitches|solicitations?|offers) (are )?not (accepted|welcome|answered)|no (sales|vendor|marketing|seo) (calls|inquiries|pitches|solicitations?)|(please )?do not use this form (for|to) (sales|solicit|market|sell|pitch|advertis)\w*|this form is not for (sales|solicit|vendor|marketing)\w*)/i);
  return m ? m[0].slice(0, 80) : null;
}

/**
 * Many contractor sites keep their form in a pop-up behind a "Get a free quote" button. Click a button like that (only
 * ones that stay on this page, never links to other pages) and report whether a visible form appeared.
 */
export async function revealForm(page) {
  const ids = await evalIn(page.mainFrame(), () => {
    const RE = /\b((get|request|free|instant)\b.{0,20}\b(quote|estimate|consultation|inspection)|contact us|message us|send (us )?a message|book (now|online|an? )|schedule (a |an |your )?(free )?(service|estimate|appointment|consultation|inspection))/i;
    const vis = (el) => { const r = el.getBoundingClientRect(), st = getComputedStyle(el); return r.width > 20 && r.height > 12 && st.visibility !== 'hidden' && st.display !== 'none'; };
    const out = [];
    for (const el of document.querySelectorAll('button, a, [role=button], [data-toggle], [data-bs-toggle]')) {
      const txt = (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 80);
      if (!RE.test(txt) || !vis(el)) continue;
      const href = el.tagName === 'A' ? (el.getAttribute('href') || '') : '';
      // Stay on the page: buttons, in-page anchors, script links and pop-up triggers only.
      const inPage = el.tagName !== 'A' || !href || href.startsWith('#') || /^javascript:/i.test(href) || el.hasAttribute('data-toggle') || el.hasAttribute('data-bs-toggle') || el.getAttribute('aria-haspopup') || /popup|modal|lightbox|elementor-action/i.test(href + ' ' + el.className);
      if (!inPage) continue;
      const id = 'lhr' + out.length; el.setAttribute('data-lh-reveal', id); out.push(id);
      if (out.length >= 3) break;
    }
    return out;
  }, null, 4000).catch(() => []);
  const visibleForm = () => evalIn(page.mainFrame(), () => [...document.querySelectorAll('textarea')].some(t => { const r = t.getBoundingClientRect(), st = getComputedStyle(t); return r.width > 40 && r.height > 20 && st.visibility !== 'hidden' && st.display !== 'none'; }), null, 3000).catch(() => false);
  if (await visibleForm()) return false;
  for (const id of ids) {
    await page.locator(`[data-lh-reveal="${id}"]`).first().click({ timeout: 3000, noWaitAfter: true }).catch(() => {});
    await page.waitForTimeout(900);
    if (await visibleForm()) return true;
    // Embedded builders open in a frame: count a new form frame as revealed too.
    if (page.frames().length > 1 && await evalIn(page.mainFrame(), () => !!document.querySelector('iframe[src*="form" i]:not([data-lh-seen])')).catch(() => false)) return true;
  }
  return false;
}

/**
 * The robot's own test for a usable form on the current page (visible, fillable, with a message box), opening a pop-up
 * form if needed. The website check uses it too, so "has a form" means the robot can actually send. Returns { frame, scan }.
 */
/**
 * Sites built with React or Vue (Wix, GoDaddy, Next.js…) show their form as plain HTML before their scripts take it over.
 * Anything typed before that is lost, and the send button does nothing. Wait until the fields are connected.
 * Pages without such a framework return at once.
 */
export async function hydrated(page, max = 8000) {
  const state = () => evalIn(page.mainFrame(), () => {
    const live = (el) => Object.keys(el).some(k => /^__react(Props|Fiber|InternalInstance|EventHandlers)|^__vue|^_vei|^__vnode/.test(k)) || !!el._vei;
    const fields = [...document.querySelectorAll('textarea, input[type=email], input[type=tel], input[type=text]')].slice(0, 12);
    if (!fields.length || fields.some(live) || document.querySelector('#__nuxt')?.__vue_app__) return 'ready';
    return document.querySelector('#SITE_CONTAINER, #__next, #__nuxt, [data-reactroot], [data-server-rendered], [data-hydrate], [data-ux="Form"]') || window.wixBiSession || window.__NEXT_DATA__ ? 'waiting' : 'ready';
  }, null, 2000).catch(() => 'waiting');
  for (const end = Date.now() + max; Date.now() < end;) { if (await state() === 'ready') return true; await page.waitForTimeout(200); }
  return false;
}

export async function findFormOnPage(page) {
  await settle(page);
  const look = async () => {
    let best = null, at = null;
    for (const fr of usableFrames(page)) {
      try {
        await evalIn(fr, `window.__lhProbe = ${captchaInPage.toString()}`);
        const sc = await evalIn(fr, scanInPage, 0, 6000);
        if (sc.found && (!best || sc.score > best.score)) { best = sc; at = fr; }
      } catch { /* cross-origin or detached frame */ }
    }
    return { frame: at, scan: best };
  };
  let r = await look();
  if (!r.scan && await revealForm(page)) r = await look();
  return r;
}

/** A stand-in page (a refusal, a browser check, an empty shell) instead of the business's own page: hardly any text, links or fields. */
const standIn = (page) => evalIn(page.mainFrame(), () => {
  if (/just a moment|attention required|access denied|forbidden|request blocked|checking your browser|are you (a )?(human|robot)|security check|too many requests/i.test(document.title)) return true;
  const links = [...document.querySelectorAll('a[href]')];
  if (links.some(a => /contact|quote|touch|consult|appointment|book/i.test(`${a.innerText} ${a.getAttribute('href')}`))) return false;   // a small site of its own: follow its link
  return links.length < 3 && (document.body?.innerText || '').trim().length < 500 && !document.querySelector('textarea, input[type=email], iframe[src*="form" i]');
}).catch(() => false);

/** Which form tool the page uses (for accuracy stats by tool). Runs in the page. */
export function detectFormTool() {
  const h = document.documentElement.innerHTML.slice(0, 400000);
  const has = (re) => re.test(h);
  if (has(/wpforms/i)) return 'wpforms';
  if (has(/gform_wrapper|gravityforms/i)) return 'gravity';
  if (has(/wpcf7/i)) return 'cf7';
  if (has(/elementor-form/i)) return 'elementor';
  if (has(/ninja-forms|nf-form/i)) return 'ninja';
  if (has(/frm_form|formidable/i)) return 'formidable';
  if (has(/hsforms|hs-form|hbspt\.forms/i)) return 'hubspot';
  if (has(/jotform/i)) return 'jotform';
  if (has(/formspree/i)) return 'formspree';
  if (has(/static\.wixstatic|wix-forms|_wixCssImports|wixapps/i)) return 'wix';
  if (has(/squarespace/i)) return 'squarespace';
  if (has(/godaddy|wsimg\.com/i)) return 'godaddy';
  if (has(/typeform/i)) return 'typeform';
  if (has(/wp-content|wp-includes/i)) return 'wordpress-other';
  return 'other';
}

export async function submitForm(page, url, profile, opts = {}) {
  // Fill merge tags like [Company Name] from the lead, and [Sender Name] from the profile it goes out as (also used inside the uploaded file).
  if (opts.lead) profile = { ...profile, subject: personalize(profile.subject, opts.lead, profile), message: personalize(profile.message, opts.lead, profile), leadCompany: cleanCompanyName(opts.lead.name, opts.lead) };
  const log = [];
  const T0 = Date.now(); const note = (m) => { log.push(m); if (opts.debug) console.log('   ·', ((Date.now() - T0) / 1000).toFixed(1) + 's', m); };
  const timeout = opts.timeout || 25000;
  // A time budget for the whole form: the robot stops on its own (with a clear reason) instead of being cut off mid-send.
  const deadline = opts.deadline || Date.now() + 90000;
  const left = () => deadline - Date.now();
  page.setDefaultTimeout(opts.actionTimeout || 3000);
  const mk = (k) => { if (opts.marks) opts.marks[k] = Date.now(); };
  // Pop-ups from the site (alert "Thank you!", confirm "Send this message?"): read them and answer OK, so the send isn't cancelled.
  const dialogs = [];
  page.on('dialog', (d) => { dialogs.push({ text: String(d.message() || '').slice(0, 200), at: Date.now() }); (d.type() === 'prompt' ? d.dismiss() : d.accept()).catch(() => {}); });
  mk('start');
  // A site that drops the first connection often answers the second: one more try, before anything was filled.
  let answer = null;
  try { answer = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: Math.min(timeout, Math.max(5000, left() - 30000)) }); }
  catch (e) {
    if (!/net::|ERR_|Timeout|timeout/.test(e.message) || left() < 45000) throw e;
    note('page did not load, trying once more');
    await page.waitForTimeout(1500);
    answer = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: Math.min(timeout, left() - 30000) });
  }
  const domAt = Date.now();
  mk('dom');
  // Scripts often add a CAPTCHA a moment after the form appears: give them at least 2.5 s before the final check.
  const dwell = async () => { const left = 2500 - (Date.now() - domAt); if (left > 0) await page.waitForTimeout(left); };
  await settle(page);
  if (!await hydrated(page, Math.min(8000, Math.max(0, left() - 40000)))) note('the page\'s scripts did not take over the form in time');
  mk('loaded');

  // Find the best contact container across the page and its frames.
  let frame = null, scan = null, maxId = 0, login = false;
  const rescan = async () => {
    for (const fr of usableFrames(page)) {
      try {
        await evalIn(fr, `window.__lhProbe = ${captchaInPage.toString()}`);
        const s = await evalIn(fr, scanInPage, maxId, 6000);
        if (s.found && (!scan || s.score > scan.score || fr === frame)) { scan = s; frame = fr; }
        if (!s.found && s.login) login = true;
        if (opts.debug && !s.found) note(`no contact form in ${fr === page.mainFrame() ? 'the page' : 'a frame'}`);
      } catch (e) { if (opts.debug) note(`could not scan a frame: ${String(e.message).split('\n')[0].slice(0, 160)}`); }
    }
  };
  await rescan();
  // No form in view: it may sit in a pop-up behind a "Get a quote" button.
  if (!scan && await revealForm(page)) { note('opened a pop-up form'); await rescan(); }
  // No form because this isn't the business's page at all: the site refused the visit, or shows a holding page first. Some
  // holding pages move on by themselves in a few seconds, as they do for anyone; if not, say so instead of "no form".
  if (!scan && !login) {
    const refused = [401, 403, 406, 429].includes(answer?.status()) || answer?.status() >= 500;
    let away = refused || await standIn(page);
    for (const end = Date.now() + Math.min(8000, Math.max(0, left() - 45000)); away && Date.now() < end;) {
      await page.waitForTimeout(1000);
      if (await standIn(page)) continue;
      await settle(page); await rescan();
      if (scan || !refused) away = false; else break;
    }
    if (away) { mk('scanned'); return { status: 'failed', reason: 'site-blocked', evidence: refused ? `The site refused the visit (HTTP ${answer.status()})` : 'The site showed a holding page instead of its own', log }; }
  }
  mk('scanned');
  if (opts.marks) opts.marks.tool = await evalIn(page.mainFrame(), detectFormTool).catch(() => null);
  if (!scan) return login ? { status: 'manual', reason: 'login-required', log } : { status: 'failed', reason: 'no-form', log };
  if (scan.captcha) return { status: 'manual', reason: 'captcha', captcha: scan.captchaType || 'reCAPTCHA', log };
  // A form that opens the visitor's mail app (action="mailto:") sends nothing by itself.
  if (scan.mailto) return { status: 'manual', reason: 'email-only-form', log };
  // The business asks not to be pitched through this form: respect it (and avoid the spam reports it would bring).
  const noPitch = await evalIn(frame, noSolicitation).catch(() => null) || (frame !== page.mainFrame() ? await evalIn(page.mainFrame(), noSolicitation).catch(() => null) : null);
  if (noPitch) { note(`skipped: the page says “${noPitch}”`); return { status: 'skipped', reason: 'no-solicitation', evidence: `The page says “${noPitch}”`, log }; }
  maxId = scan.maxId;

  const filled = new Map();      // field id -> value we set
  const answers = new Map();     // what the robot answered beyond the profile and message, shown in the app
  const PROFILE_CLS = new Set(['first', 'last', 'name', 'email', 'confirm_email', 'phone', 'subject', 'message']);
  const answersText = () => [...answers].map(([k, v]) => `${k}: ${v}`).join(' · ').slice(0, 600);
  const before = await evalIn(page.mainFrame(), () => document.body.innerText, null, 4000).catch(() => '');
  const startUrl = page.url();
  // Error and success messages already on the page before the robot did anything (a static note, an old theme banner) never count.
  const baseline = { errors: new Set((await scopedErrors(frame).catch(() => [])).map(e => e.text)), success: new Set(await successTexts(page).catch(() => [])) };

  const loc = (id) => frame.locator(`[data-lh="${id}"]`);
  const fillField = async (f, override) => {
    // A required dropdown is often a real <select> hidden under a styled one (Wix, Webflow, Weebly): set the real one.
    const hiddenSelect = f.tag === 'select' && !f.visible && f.required && !f.trap;
    if (f.disabled || f.readonly || (!f.visible && !hiddenSelect) || f.trap) return;
    const cls = classify(f);
    const el = loc(f.id);
    try {
      if (cls === 'file') {
        if (!f.required && !opts.alwaysUpload) return;
        const file = await brandedFile(page.context(), f.accept, profile);
        if (!file) throw new Error(profile.fileTemplate === 'none' ? 'file-upload-off' : 'unsupported-file-type');
        await el.setInputFiles(file); filled.set(f.id, file.name); answers.set('File attached', file.name); note(`file → ${file.name}`); return;
      }
      if (f.tag === 'select') {
        // Options that arrived after the first look (many builders load them late): read the list as it is now.
        const live = await el.evaluate(n => [...n.options].map(o => ({ value: o.value, text: o.text.trim(), disabled: o.disabled })), null, { timeout: 2000 }).catch(() => null);
        if (live && live.length) f.options = live;
        const o = override ? f.options.find(x => x.value === override || x.text === override) : chooseOption(f, cls, f.options, profile);
        if (!o) return;
        await el.selectOption(o.value, hiddenSelect ? { force: true } : undefined).catch(async () => { await el.evaluate((n, v) => { n.value = v; n.dispatchEvent(new Event('input', { bubbles: true })); n.dispatchEvent(new Event('change', { bubbles: true })); }, o.value); });
        filled.set(f.id, o.text); answers.set(String(f.label || f.placeholder || f.name || cls).replace(/\s*\*\s*/g, ' ').trim().slice(0, 60), o.text); note(`${f.label || f.name} → ${o.text}`); return;
      }
      if (f.role === 'combobox' || f.role === 'button' || f.tag === 'div' || f.tag === 'span' || f.tag === 'button') {
        if (f.contentEditable) { await el.click(); await el.fill(override ?? valueFor(f, cls, profile)); filled.set(f.id, 'text'); return; }
        await el.click();
        const optLoc = frame.locator('[role="option"]:visible, [data-lh-option]:visible, li[data-value]:visible');
        // Some dropdowns only open on the arrow key, or (typed comboboxes) once you type: try those before giving up.
        if (!(await optLoc.first().waitFor({ timeout: 1500 }).then(() => true).catch(() => false))) {
          await el.press('ArrowDown').catch(() => {});
          if (!(await optLoc.first().waitFor({ timeout: 1200 }).then(() => true).catch(() => false)) && f.tag === 'input') {
            await el.fill(valueFor({ ...f, role: '' }, 'text', profile)).catch(() => {}); await el.press('ArrowDown').catch(() => {});
            if (!(await optLoc.first().waitFor({ timeout: 1200 }).then(() => true).catch(() => false))) { await el.press('Enter').catch(() => {}); filled.set(f.id, 'typed'); note(`${f.label || f.name} → typed (custom dropdown)`); return; }
          }
        }
        await optLoc.first().waitFor({ timeout: 1500 });
        const texts = await optLoc.allInnerTexts();
        const cands = texts.map((t, i) => ({ value: String(i), text: t.trim(), disabled: false }));
        const o = chooseOption(f, cls, cands, profile);
        await optLoc.nth(+o.value).click(); filled.set(f.id, o.text); answers.set(String(f.label || f.placeholder || f.name || cls).replace(/\s*\*\s*/g, ' ').trim().slice(0, 60), o.text); note(`${f.label || f.name} → ${o.text} (custom dropdown)`); return;
      }
      if (f.type === 'checkbox') {
        if (cls === 'consent' || f.required || override === 'check') { if (!(await el.isChecked())) await el.check({ force: true }); filled.set(f.id, 'checked'); answers.set(String(f.ownText || f.label || 'Checkbox').replace(/\s*\*\s*/g, ' ').trim().slice(0, 60), 'Ticked'); note(`☑ ${f.ownText || f.label}`); }
        return;
      }
      if (f.type === 'radio') return; // handled per group
      if (f.type === 'range') {
        const v = valueFor(f, 'number', profile);
        await el.evaluate((n, val) => { n.value = val; n.dispatchEvent(new Event('input', { bubbles: true })); n.dispatchEvent(new Event('change', { bubbles: true })); }, v);
        filled.set(f.id, v); return;
      }
      if (f.contentEditable) { await el.click(); await el.fill(override ?? valueFor(f, cls, profile)); filled.set(f.id, 'text'); return; }
      const v = override ?? valueFor(f, cls, profile);
      await el.fill(String(v));
      // Masked fields (phone, dates) ignore values set directly: type it key by key instead.
      const dv = String(v).replace(/\D/g, '');
      const ok = async () => { const cur = await el.inputValue().catch(() => ''); return dv.length >= 6 ? cur.replace(/\D/g, '').includes(dv.slice(-7)) : !!cur; };
      if (!(await ok())) { await el.fill(''); await el.pressSequentially(String(v), { delay: 15 }); if (!(await ok()) && dv.length >= 7) { await el.fill(''); await el.pressSequentially(dv.replace(/^1(?=\d{10}$)/, ''), { delay: 15 }); } }
      await el.dispatchEvent('blur').catch(() => {});
      filled.set(f.id, v); if (!PROFILE_CLS.has(cls)) answers.set(String(f.label || f.placeholder || f.name || cls).replace(/\s*\*\s*/g, ' ').trim().slice(0, 60), String(v).slice(0, 80)); note(`${(f.label || f.name || cls).slice(0, 40)} [${cls}] → ${String(v).slice(0, 40)}`);
    } catch (e) { note(`could not fill ${f.label || f.name}: ${e.message.split('\n')[0]}`); if (e.message === 'unsupported-file-type' || e.message === 'file-upload-off') throw e; }
  };
  const fillRadios = async (fields) => {
    const groups = {};
    for (const f of fields.filter(x => x.type === 'radio' && x.visible && !x.disabled)) (groups[f.group || f.id] ||= []).push(f);
    for (const [g, items] of Object.entries(groups)) {
      if (items.some(i => i.checked) && !filled.has('g:' + g)) { filled.set('g:' + g, 'pre'); continue; }
      if (filled.has('g:' + g)) continue;
      const cands = items.map((i, k) => ({ value: String(k), text: i.ownText || i.value, disabled: false }));
      const pref = cands.find(c => PREFER.radio.test(c.text)) || pick(cands);
      await loc(items[+pref.value].id).check({ force: true }).catch(async () => { await loc(items[+pref.value].id).click({ force: true }); });
      filled.set('g:' + g, pref.text); answers.set(String(items[0].groupLabel || g).replace(/\s*\*\s*/g, ' ').trim().slice(0, 60), pref.text); note(`◉ ${items[0].groupLabel || g} → ${pref.text}`);
    }
  };
  const fillAll = async () => {
    for (const f of scan.fields) { if (!filled.has(f.id) && f.type !== 'radio') await fillField(f); }
    await fillRadios(scan.fields);
    // Required checkbox groups (one must be ticked): tick the first non-"none" option.
    const cbGroups = {};
    for (const f of scan.fields.filter(x => x.type === 'checkbox' && x.visible && x.group)) (cbGroups[f.group] ||= []).push(f);
    for (const [g, items] of Object.entries(cbGroups)) {
      if (items.length < 2 || items.some(i => filled.has(i.id))) continue;
      const groupRequired = items.some(i => i.required) || /\*|required|at least|select (one|all)/i.test(items[0].groupLabel);
      if (!groupRequired) continue;
      const it = items.find(i => !/none|n\/a/i.test(i.ownText)) || items[0];
      await loc(it.id).check({ force: true }).catch(() => {}); filled.set(it.id, 'checked'); answers.set(String(items[0].groupLabel || g).replace(/\s*\*\s*/g, ' ').trim().slice(0, 60), it.ownText); note(`☑ ${items[0].groupLabel || g} → ${it.ownText}`);
    }
  };

  // Validity: ask the browser which fields are invalid, then fix them.
  const invalidFields = async () => evalIn(frame, () => {
    const out = [];
    for (const el of document.querySelectorAll('[data-lh-root] [data-lh]')) {
      if (el.disabled || !el.willValidate) continue;
      const shown = (n) => !!(n && n.getClientRects().length && getComputedStyle(n).visibility !== 'hidden');
      if (!shown(el) && !((el.type === 'checkbox' || el.type === 'radio' || el.type === 'file') && shown(el.closest('label') || el.parentElement))) continue;
      if (!el.checkValidity()) { const v = el.validity; out.push({ id: el.getAttribute('data-lh'), msg: el.validationMessage, flags: Object.keys(Object.getPrototypeOf(v)).filter(k => v[k] && k !== 'valid') }); }
    }
    return out;
  });
  // Error messages of this form only (inside it or right next to it), minus the ones that were on the page from the start.
  const visibleErrors = async () => (await scopedErrors(frame)).filter(e => e.text === 'invalid' || !baseline.errors.has(e.text));
  const fixField = async (id, hint) => {
    const f = scan.fields.find(x => x.id === id); if (!f) return false;
    const cls = classify(f), h = (hint || '').toLowerCase();
    const sig = 'tried:' + (f.name || f.label || id); const tried = (filled.get(sig) || 0) + 1; filled.set(sig, tried);
    if (tried > 4) return false;
    if (f.type === 'checkbox') { await loc(id).check({ force: true }).catch(() => {}); filled.set(id, 'checked'); return true; }
    if (f.type === 'radio') { filled.delete('g:' + (f.group || f.id)); await fillRadios(scan.fields.filter(x => x.group === f.group)); return true; }
    if (f.tag === 'select' || f.role) { filled.delete(id); await fillField(f); return true; }
    let v;
    if (cls === 'phone' || /phone|digit|number/.test(h)) { const vs = phoneVariants(profile.phone); const ex = (hint || '').match(/[(+]?\d[\d ().+-]{8,}\d/); v = ex ? mirrorFormat(ex[0], profile.phone) : /digit|numbers only|without/.test(h) ? digitsOf(profile.phone).slice(-10) : vs[tried % vs.length]; }
    else if (cls === 'website' || f.type === 'url' || /\burl\b|website|http/.test(h)) v = urlOf(profile);
    else if (cls === 'confirm_email' || (/\bmatch/.test(h) && /mail/.test(h))) v = profile.email;
    else if (/at least (\d+)|minimum (of )?(\d+)|(\d+) characters/.test(h)) { const n = +(h.match(/(\d+)/) || [0, 30])[1]; v = pad(String(filled.get(id) || valueFor(f, cls, profile)), n + 1); }
    else if (/too long|at most|maximum|no more than/.test(h)) { const n = +(h.match(/(\d+)/) || [0, 50])[1]; v = String(filled.get(id) || '').slice(0, n); }
    else if (/email/.test(h)) v = profile.email;
    else if (/url|website|http/.test(h)) v = urlOf(profile);
    else if (/zip|postal/.test(h)) v = (profile.zip || '78701').slice(0, 5);
    else v = valueFor(f, cls === 'text' ? 'text' : cls, profile);
    if (opts.resolveField && tried >= 2) { try { const ai = await opts.resolveField({ field: f, error: hint, current: filled.get(id) }); if (ai) v = ai; } catch { /* fall back to rules */ } }
    await loc(id).fill(String(v)).catch(() => {}); filled.set(id, v); note(`fix ${f.label || f.name} (${hint || 'invalid'}) → ${String(v).slice(0, 40)}`);
    return true;
  };
  const fixInvalid = async () => {
    for (let round = 0; round < 4; round++) {
      const bad = await invalidFields();
      if (!bad.length) return true;
      for (const b of bad) await fixField(b.id, b.msg + ' ' + b.flags.join(' '));
    }
    return !(await invalidFields()).length;
  };

  // Multi-step forms: fill what's visible, press Next, look again.
  for (let step = 0; step < 6; step++) {
    if (left() < 20000) { note('out of time while filling'); break; }
    await fillAll();
    await fixInvalid();
    const submitBtn = pickSubmit(scan.buttons);
    const nextBtn = scan.buttons.find(b => NEXT_TEXT.test(b.text));
    if (nextBtn && (!submitBtn || submitBtn.id === nextBtn.id || !SUBMIT_TEXT.test(submitBtn.text))) {
      note(`next step (${nextBtn.text})`);
      const nb = frame.locator(`[data-lh-btn="${nextBtn.id}"]`);
      if (!(await nb.click({ timeout: 4000 }).then(() => true).catch(() => false))) await nb.evaluate(b => b.click(), null, { timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(500);
      const errs = await visibleErrors();
      for (const e of errs.filter(x => x.fieldId)) await fixField(e.fieldId, e.text);
      if (errs.length) { await frame.locator(`[data-lh-btn="${nextBtn.id}"]`).click().catch(() => {}); await page.waitForTimeout(400); }
      const prevMax = maxId; const s2 = await evalIn(frame, scanInPage, maxId, 6000).catch(() => ({ found: false })); if (s2.found) { scan = s2; maxId = s2.maxId; }
      if (maxId === prevMax && step > 2) break;
      continue;
    }
    // Conditional fields may have appeared after our choices.
    const s2 = await evalIn(frame, scanInPage, maxId, 6000).catch(() => ({ found: false }));
    if (s2.found) { const newOnes = s2.fields.filter(x => x.visible && !filled.has(x.id) && !scan.fields.some(y => y.id === x.id && y.visible)); scan = s2; maxId = s2.maxId; if (newOnes.length) { note(`${newOnes.length} new field(s) appeared`); continue; } }
    break;
  }

  // Some sites only load their CAPTCHA once you start typing: look again before pressing send (in the form's own frame only).
  const captchaNow = async () => {
    const p = await evalIn(frame, captchaInPage).catch(() => null);
    if (p && p.kind === 'visible') { captchaNow.type = p.type; return true; }
    return false;
  };
  // After a successful send many forms simply empty themselves or disappear.
  const formCleared = async () => {
    if ((await visibleErrors().catch(() => [])).length) return null;
    return evalIn(frame, (ids) => {
      if (!window.__lhDoc) return null;   // a new page loaded: only a thank-you text or URL counts there
      const root = document.querySelector('[data-lh-root]');
      if (!root || !root.isConnected) return 'gone';
      const r = root.getBoundingClientRect(); if (r.height < 2 || getComputedStyle(root).display === 'none') return 'hidden';
      const els = ids.map(id => document.querySelector(`[data-lh="${id}"]`)).filter(e => e && (e.tagName === 'TEXTAREA' || /^(text|email|tel|url|)$/.test(e.type || '')));
      if (els.length >= 2 && els.filter(e => !e.value).length / els.length >= 0.8) return 'cleared';
      return null;
    }, [...filled.keys()].filter(k => !String(k).includes(':')), 3000).catch(() => null);
  };
  mk('filled');
  // Test run: everything is filled and valid, but nothing is sent.
  if (opts.dryRun) {
    const btn = pickSubmit(scan.buttons), bad = await invalidFields().catch(() => []);
    const count = [...filled.keys()].filter(k => !String(k).startsWith('tried:')).length;
    if (!btn) return { status: 'failed', reason: 'no-submit-button', log };
    if (bad.length) {
      // Which fields and what the site said about them (the field's kind and the browser's message, never the value).
      for (const b of bad.slice(0, 3)) { const f = scan.fields.find(x => x.id === b.id); note(`still invalid: ${f ? classify(f) : '?'} type=${f?.type || '?'}${f?.pattern ? ' pattern' : ''}${f?.maxLength ? ' maxlength=' + f.maxLength : ''} [${b.flags.join(',')}] ${String(b.msg || '').slice(0, 80)}`); }
      return { status: 'failed', reason: 'fields-still-invalid', log };
    }
    await dwell();
    if (await captchaNow()) return { status: 'manual', reason: 'captcha', captcha: captchaNow.type, answers: answersText(), log };
    return { status: 'ready', evidence: `Filled ${count} field${count === 1 ? '' : 's'}, ready to send with “${btn.text || 'Submit'}”`, answers: answersText(), log };
  }

  // Scripts that took over late may have emptied fields the robot had filled: fill those again before sending.
  const refillLost = async () => {
    const ids = [...filled].filter(([k, v]) => !String(k).includes(':') && String(v).length > 1).map(([k]) => k);
    const lost = await evalIn(frame, (list) => list.filter(id => { const e = document.querySelector(`[data-lh="${id}"]`); return e && (e.tagName === 'TEXTAREA' || (e.tagName === 'INPUT' && /^(text|email|tel|url|)$/.test(e.type || ''))) && !e.value; }), ids, 3000).catch(() => []);
    if (!lost.length) return;
    note(`${lost.length} field(s) were emptied by the page, filling again`);
    for (const id of lost) { const f = scan.fields.find(x => x.id === id), v = filled.get(id); if (f) await fillField(f, String(v)); }
  };

  // What the page sends after the click. Requests are counted as they START: a slow site may not answer before the click times out.
  // Only the form's own request says how the send went (see requests.mjs): trackers and API calls of the page don't.
  const responses = [], pending = new Set(), kinds = new WeakMap(), marksOf = sendMarks(profile);
  let formRequests = 0;
  const kindOf = (r) => {
    if (!kinds.has(r)) { let body = null; try { body = r.postData(); } catch { /* binary */ } kinds.set(r, requestKind({ url: r.url(), type: r.resourceType(), body }, marksOf)); }
    return kinds.get(r);
  };
  let posts = 0, activity = 0, clickAt = 0;
  page.on('request', (r) => {
    const m = r.method();
    if (clickAt && ['xhr', 'fetch', 'document', 'ping', 'other', 'eventsource', 'websocket'].includes(r.resourceType())) activity++;
    if ((m === 'POST' || m === 'PUT') && kindOf(r) !== 'noise') {
      posts++; pending.add(r);
      if (clickAt && kindOf(r) === 'form') formRequests++;
      if (clickAt && opts.marks) opts.marks.posted = Date.now();
    }
  });
  page.on('response', (r) => { const q = r.request(), m = q.method(); if ((m === 'POST' || m === 'PUT') && kindOf(q) !== 'noise') { responses.push(r); pending.delete(q); if (clickAt && opts.marks && kindOf(q) !== 'other' && r.status() < 400) opts.marks.accepted = Date.now(); } });
  page.on('requestfailed', (r) => pending.delete(r));
  const beforeFrame = frame !== page.mainFrame() ? await evalIn(frame, () => document.body ? document.body.innerText : '', null, 3000).catch(() => '') : '';
  const errCount = async () => { try { return (await visibleErrors()).length + (await invalidFields()).length; } catch { return 0; } };
  const done = (status, reason, evidence) => ({ status, ...(reason ? { reason } : {}), ...(evidence ? { evidence } : {}), answers: answersText(), log });

  /** Press the form's send button. Returns true once the press happened. */
  const press = async (btn, direct) => {
    const postsBefore = posts, urlBefore = page.url();
    if (btn.id === '__form' || direct) {
      // The browser's own submit: runs the site's validation and submit handlers, exactly like pressing Enter in the form.
      return evalIn(frame, (id) => {
        const f = document.querySelector('[data-lh-root]'); if (!f || f.tagName !== 'FORM' || !f.requestSubmit) return false;
        const b = id && document.querySelector(`[data-lh-btn="${id}"]`);
        f.requestSubmit(b && b.form === f && /^(submit|image)$/.test(b.type) ? b : undefined); return true;
      }, btn.id === '__form' ? null : btn.id, 3000).catch(() => false);
    }
    // Click without waiting for the next page: a slow site can make Playwright give up on a click that already went through.
    const loc = frame.locator(`[data-lh-btn="${btn.id}"]`);
    if (await loc.click({ timeout: 4000, noWaitAfter: true }).then(() => true).catch(() => false)) return true;
    await page.waitForTimeout(400);
    // Something was sent or the page moved on: the click worked. Never press a second time then, or the form could go twice.
    if (posts > postsBefore || page.url() !== urlBefore) { note('click timed out, but the form was sent'); return true; }
    // Something covers the button (a cookie bar, a chat bubble): press the button itself rather than the spot on the screen.
    const ok = await loc.evaluate((b) => { b.scrollIntoView({ block: 'center' }); b.click(); return true; }, null, { timeout: 3000 }).catch(() => false);
    if (ok) note('pressed the button directly (something covered it)');
    return ok;
  };

  // Submit, then read the outcome. Fix and resubmit only when the site shows errors, so a working form is never sent twice.
  let direct = false, lastErrors = [], acceptedOnce = false;
  for (let attempt = 0; attempt < 4; attempt++) {
    const btn = pickSubmit(scan.buttons);
    // The button went away after a send the site accepted (it hides it while sending, or swaps the form): it went out.
    // Never call that a failure, or the lead lands in the Manual queue and gets the message twice.
    if (!btn && acceptedOnce) return done('submitted', 'sent-no-confirmation', 'The site accepted the message, then hid the form’s button');
    if (!btn) return done('failed', 'no-submit-button');
    if (attempt === 0) { await dwell(); await refillLost(); if (await captchaNow()) return { status: 'manual', reason: 'captcha', captcha: captchaNow.type, answers: answersText(), log }; }
    if (left() < 15000) return done('failed', 'site-too-slow', 'The site was too slow: the robot stopped before pressing send');
    const from = responses.length, formsBefore = formRequests, dialogsFrom = dialogs.length, errBefore = await errCount();
    const activityBefore = activity, postsBefore = posts, urlBefore = page.url();
    note(`submit (${btn.text || btn.type})${direct ? ' via the form itself' : ''}${attempt ? ` attempt ${attempt + 1}` : ''}`);
    const nav = page.waitForNavigation({ timeout: 10000 }).catch(() => null);
    clickAt = Date.now(); mk('pressing');
    const pressed = await press(btn, direct);
    if (!pressed) return done('failed', 'submit-not-clickable');
    mk('clicked');
    const outcome = await waitOutcome({ page, frame, before, beforeFrame, startUrl, responses, from, kindOf, formSent: () => formRequests > formsBefore, dialogs, dialogsFrom, nav, pending, deadline, method: scan.method, successBefore: baseline.success,
      newErrors: async () => (await errCount()) > errBefore, formCleared });
    if (outcome.captcha) return { status: 'manual', reason: 'captcha', captcha: outcome.captcha, evidence: 'A CAPTCHA appeared after pressing send', answers: answersText(), log };
    if (outcome.success) return { ...done('confirmed', null, outcome.evidence), filled: [...filled.entries()].filter(([k]) => !String(k).includes(':')).length };
    if (outcome.stop) return done('failed', outcome.stop, outcome.evidence);
    if (outcome.submittedOk) acceptedOnce = true;
    let errorsSeen = 0;
    try {
      const errs = await visibleErrors();
      const said = errs.map(e => e.text).filter(t => t !== 'invalid');
      const stuck = attempt >= 2 && said.length && said.join('|') === lastErrors.join('|');   // the same complaint after two fixes: more tries won't help
      lastErrors = said;
      // Messages about the whole form (not one field), and pop-ups: a spam filter's no or a broken mail system is never retried.
      const general = errs.filter(e => !e.fieldId).map(e => e.text).concat(dialogs.slice(dialogsFrom).map(d => d.text));
      const spam = general.find(t => SPAM_REJECT.test(t));
      if (spam) return done('failed', 'blocked-by-spam-check', `The site said “${spam.slice(0, 140)}”`);
      const broken = general.find(t => SITE_FAIL.test(t) && !/required|invalid|please (enter|fill|provide|select|complete|correct|check)/i.test(t));
      if (broken) return done('failed', 'site-error', `The site said “${broken.slice(0, 140)}”`);
      if (stuck) break;
      // The site already accepted a send: only a visible error message justifies sending again (empty fields after a reset do not).
      if (outcome.submittedOk && !errs.length) return done('submitted', 'sent-no-confirmation', outcome.evidence);
      // Nothing at all happened (no request, no new page, no error): the click didn't reach the form. Nothing was sent, so
      // submitting through the form itself once is safe.
      if (!outcome.submittedOk && !errs.length && !direct && scan.isForm && posts === postsBefore && activity === activityBefore && page.url() === urlBefore && !(await invalidFields().catch(() => [])).length) {
        direct = true; note('the click did nothing, submitting the form itself'); continue;
      }
      const s2 = await evalIn(frame, scanInPage, maxId, 6000).catch(() => ({ found: false }));
      if (s2.found) {
        const rerendered = !s2.fields.some(x => scan.fields.some(y => y.id === x.id));
        scan = s2; maxId = s2.maxId;
        if (rerendered) { for (const k of [...filled.keys()]) if (!String(k).startsWith('tried:')) filled.delete(k); note('page re-rendered, refilling'); }
        await fillAll();
      }
      const inv = await invalidFields();
      for (const b of inv) { if (outcome.submittedOk && b.flags.length === 1 && b.flags[0] === 'valueMissing') continue; errorsSeen++; await fixField(b.id, b.msg + ' ' + b.flags.join(' ')); }
      for (const e of errs) {
        errorsSeen++;
        if (e.fieldId && scan.fields.some(f => f.id === e.fieldId)) { await fixField(e.fieldId, e.text); continue; }
        const t = e.text.toLowerCase();
        const KW = { phone: /phone|mobile|tel\b/, email: /e-?mail/, confirm_email: /match|confirm/, zip: /zip|postal/, website: /url|website/, message: /message|comment|details/, first: /first name/, last: /last name/, name: /\bname\b/, date: /date/, time: /time/, company: /company|business/, file: /file|upload|attach/ };
        const live = scan.fields.filter(f => f.visible && !f.trap);
        const m = live.find(f => KW[classify(f)]?.test(t)) || live.find(f => (f.label || f.placeholder || f.name || '').toLowerCase().replace(/[*:()]/g, ' ').split(/\s+/).some(w => w.length > 3 && t.includes(w)));
        if (m) await fixField(m.id, e.text);
      }
      direct = false;
    } catch (err) { note('re-sync failed: ' + err.message.split('\n')[0]); }
    if (!errorsSeen) return done(outcome.submittedOk ? 'submitted' : 'failed', outcome.reason || 'no-confirmation', outcome.evidence);
  }
  if (acceptedOnce && !lastErrors.length) return done('submitted', 'sent-no-confirmation', 'The site accepted the message but showed no confirmation');
  return done('failed', 'gave-up-after-retries', lastErrors.length ? `The site kept saying “${lastErrors.join('; ').slice(0, 160)}”` : null);
}

export function pickSubmit(buttons) {
  const cands = buttons.filter(b => !NEXT_TEXT.test(b.text) && !/back|previous|cancel|reset|clear|close|upload|browse|choose file|add file|remove|delete/i.test(b.text));
  return cands.find(b => b.type === 'submit' && SUBMIT_TEXT.test(b.text)) || cands.find(b => SUBMIT_TEXT.test(b.text)) || cands.find(b => b.type === 'submit' || b.type === 'image') || cands[cands.length - 1] || null;
}

/** Reads one reply to the form's POST: success, a spam filter's no, a broken mail system, or nothing decisive. Cached per response. */
const replies = new WeakMap();
async function readReply(r, pageUrl, kind = 'form') {
  if (replies.has(r)) return replies.get(r);
  const out = {};
  try {
    const st = r.status(), req = r.request(), type = req.resourceType();
    let sameSite = false; try { const a = new URL(r.url()).hostname.split('.').slice(-2).join('.'), b = new URL(pageUrl).hostname.split('.').slice(-2).join('.'); sameSite = a === b; } catch { /* bad url */ }
    const formHost = /hsforms|jotform|formspree|wix|squarespace|typeform|wufoo|formstack|cognitoforms|getform|basin|netlify|web3forms|formsubmit/i.test(r.url());
    if (sameSite || formHost) {
      if (st === 403 || st === 429) { out.stop = 'blocked-by-spam-check'; out.evidence = `The site refused the send (HTTP ${st})`; }
      else if (st >= 500) { out.stop = 'site-error'; out.evidence = `The site's server failed (HTTP ${st})`; }
    }
    if (st >= 200 && st < 300 && (type === 'xhr' || type === 'fetch')) {
      const ct = r.headers()['content-type'] || '';
      // A reply that never ends (a stream) must not hold up the form.
      const body = (await Promise.race([r.text().catch(() => ''), new Promise(ok => setTimeout(ok, 3000, ''))])).slice(0, 20000);
      let j = null; if (ct.includes('json') || /^\s*[{[]/.test(body)) { try { j = JSON.parse(body); } catch { /* not json */ } }
      if (j && typeof j === 'object' && !Array.isArray(j)) {
        const msg = [j.message, j.msg, j.data && j.data.message, j.error, typeof j.errors === 'string' ? j.errors : null, j.data && typeof j.data === 'string' ? j.data : null].filter(x => typeof x === 'string').join(' ').replace(/<[^>]+>/g, ' ').trim();
        const status = String(j.status || j.result || '').toLowerCase();
        if (j.success === true || j.ok === true || j.sent === true || status === 'mail_sent' || /^(success|ok|sent|submitted)$/.test(status) || (j.data && j.data.success === true) || (!j.error && msg && SUCCESS.test(msg) && j.success !== false)) { out.ok = true; out.evidence = msg ? msg.slice(0, 160) : `Server replied ${status || 'success'}`; }
        else if (status === 'spam' || (j.success === false || j.ok === false || status === 'error' || status === 'aborted') && SPAM_REJECT.test(msg)) { out.stop = 'blocked-by-spam-check'; out.evidence = msg ? `The site said “${msg.slice(0, 140)}”` : 'The site marked the message as spam'; }
        else if (status === 'mail_failed' || ((j.success === false || j.ok === false || status === 'error') && SITE_FAIL.test(msg))) { out.stop = 'site-error'; out.evidence = msg ? `The site said “${msg.slice(0, 140)}”` : 'The site could not send the message'; }
      } else if (body && body.length < 3000) {
        const text = body.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        if (SUCCESS.test(text) && !/error|invalid|required|fail/i.test(text)) { out.ok = true; out.evidence = text.slice(0, 160); }
        else if (text.length < 400 && /captcha|spam|robot/i.test(text)) { out.stop = 'blocked-by-spam-check'; out.evidence = `The site said “${text.slice(0, 140)}”`; }
      }
    }
  } catch { /* the page moved on */ }
  // An API call of the site itself: its refusal isn't the form's, and only a clear thank-you counts as a yes.
  if (kind === 'other') { delete out.stop; if (!SUCCESS.test(out.evidence || '')) out.ok = false; }
  replies.set(r, out);
  return out;
}

const NOT_SUCCESS = /error|invalid|required|please (fill|enter|complete|correct|check|select|provide)|fail|problem|try again|missing|could ?n[o']t|unable/i;
async function waitOutcome(w) {
  const { page, frame } = w;
  const started = Date.now();
  // The form's own replies when one was seen leaving, else the ones that could be.
  const mine = () => { const all = w.responses.slice(w.from); return w.formSent() ? all.filter(r => w.kindOf(r.request()) === 'form') : all; };
  const accepted = (r, max) => r.status() >= 200 && r.status() < max && w.kindOf(r.request()) !== 'other';
  await Promise.race([w.nav, page.waitForTimeout(700)]);
  let busyAt = 0;
  for (;;) {
    const el = Date.now() - started;
    if (w.pending.size) busyAt = Date.now();
    // A slow backend: keep waiting while the send is still on its way (up to 20 s, within the time budget), and a little
    // after its reply lands, so the page has time to show the confirmation.
    if (el > 9000 && !(w.pending.size && el < 20000) && !(Date.now() - busyAt < 3000 && el < 23000)) break;
    if (w.deadline - Date.now() < 2500) break;
    try {
      for (const d of w.dialogs.slice(w.dialogsFrom)) if (SUCCESS.test(d.text) && !NOT_SUCCESS.test(d.text)) return { success: true, evidence: `The site said “${d.text.slice(0, 140)}”` };
      const url = page.url();
      if (url !== w.startUrl && /thank|success|confirm|sent|received|complete/i.test(url)) return { success: true, evidence: `Redirected to ${new URL(url).pathname}` };
      const frames = [[page.mainFrame(), w.before]]; if (frame !== page.mainFrame() && !frame.isDetached()) frames.push([frame, w.beforeFrame]);
      for (const [fr, before] of frames) {
        const text = await evalIn(fr, () => (document.body ? document.body.innerText : ''), null, 2500).catch(() => '');
        const m = text.match(SUCCESS);
        if (m && (!before.match(SUCCESS) || text.split(m[0]).length > before.split(m[0]).length)) {
          const line = text.split('\n').find(l => SUCCESS.test(l)) || m[0];
          if (!NOT_SUCCESS.test(line) || /thank/i.test(line)) return { success: true, evidence: line.trim().slice(0, 160) };
        }
      }
      const boxes = (await successTexts(page)).filter(t => !w.successBefore.has(t) && !NOT_SUCCESS.test(t));
      if (boxes.length) return { success: true, evidence: boxes[0].slice(0, 160) };
      for (const r of mine()) {
        const v = await readReply(r, w.startUrl, w.kindOf(r.request()));
        if (v.ok) return { success: true, evidence: v.evidence };
        if (v.stop) return { success: false, stop: v.stop, evidence: v.evidence };
      }
      // A challenge that pops up after pressing send (an image grid, a puzzle) or a widget that appeared next to the form.
      for (const fr of frame === page.mainFrame() ? [frame] : [frame, page.mainFrame()]) {
        const p = await evalIn(fr, captchaInPage).catch(() => null);
        if (p && p.kind === 'visible' && (p.challenge || (fr === frame && await evalIn(frame, () => !!document.querySelector('[data-lh-root]')).catch(() => false)))) return { success: false, captcha: p.type };
      }
      // The site accepted the send (2xx) and the form emptied itself or went away: that's how many forms confirm.
      if (w.formCleared && el > 1200 && mine().some(r => accepted(r, 300))) {
        const how = await w.formCleared(); if (how) return { success: true, evidence: how === 'cleared' ? 'The site accepted the message and cleared the form' : 'The site accepted the message and closed the form' };
      }
      // The page now shows a new validation or server error: stop waiting and go fix it.
      if (el > 1200 && w.newErrors && await w.newErrors()) return { success: false, submittedOk: false, reason: 'validation-error' };
      if (w.dialogs.length > w.dialogsFrom && el > 1200) return { success: false, submittedOk: mine().some(r => accepted(r, 400)), reason: 'validation-error' };
    } catch { /* navigating */ }
    await page.waitForTimeout(400);
  }
  // A plain GET form moves to a new address when it's sent; any other form counts as sent once its POST was accepted.
  const ok = mine().some(r => accepted(r, 400)) || (w.method === 'get' && page.url() !== w.startUrl);
  return { success: false, submittedOk: ok, reason: ok ? 'sent-no-confirmation' : 'no-response', evidence: ok ? 'The site accepted the request but showed no confirmation' : '' };
}
