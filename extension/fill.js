// LeadsHunter Form Filler. Runs on every page but only acts when opened from the Manual queue (or in a frame of such a page).
// It fills the form and points at the CAPTCHA; you solve it and press send yourself.
(() => {
  if (window.__lhFill) return; window.__lhFill = true;
  const TOP = window === window.top;
  const send = (m) => new Promise(r => { try { chrome.runtime.sendMessage(m, r); } catch { r(null); } });

  // Let LeadsHunter know the extension is installed.
  if (TOP && document.querySelector('meta[name="leadshunter-app"]')) {
    document.documentElement.dataset.lhExt = chrome.runtime.getManifest().version;
    document.dispatchEvent(new CustomEvent('lh-ext-ready'));
    // Forms marked sent here that LeadsHunter hasn't taken yet (it was over its daily limit): the page hides them so they
    // aren't sent twice. Kept up to date as the extension sends them.
    const pending = async () => {
      const ids = await send({ type: 'getOutbox', api: location.origin });
      document.documentElement.dataset.lhPending = (Array.isArray(ids) ? ids : []).join(',');
      document.dispatchEvent(new CustomEvent('lh-ext-pending'));
    };
    pending(); send({ type: 'flushOutbox' });
    // Forms the extension sent and LeadsHunter took: the page takes them off its queue without asking LeadsHunter.
    const sent = async () => {
      const l = await send({ type: 'getSent', api: location.origin });
      document.documentElement.dataset.lhSent = (Array.isArray(l) ? l : []).join(',');
      document.dispatchEvent(new CustomEvent('lh-ext-sent'));
    };
    sent();
    chrome.storage.onChanged.addListener((ch, area) => { if (area !== 'local') return; if (ch.lhSent) sent(); if (ch.lhOutbox) pending(); });
    // Next form: the page puts the next form's link in lhNext, if it has one.
    chrome.runtime.onMessage.addListener((m, _s, reply) => {
      if (m.type !== 'nextForm') return;
      sent().then(() => { const d = document.documentElement.dataset; delete d.lhNext; document.dispatchEvent(new CustomEvent('lh-ext-next')); reply(d.lhNext || null); delete d.lhNext; });
      return true;
    });
    return;
  }

  const SUCCESS = /(thank\s?(you|s)\b|message (has been |was )?(sent|received|delivered)|we('ll| will) (be in touch|get back|contact you|respond|reach out)|successfully (sent|submitted)|submission (received|successful)|request (has been |was )?(received|sent|submitted)|we (have|'ve) received|form (has been |was )?submitted|thanks for (reaching|contacting|getting))/i;
  const CAPTCHA = 'iframe[src*="recaptcha"],.g-recaptcha,iframe[src*="hcaptcha"],.h-captcha,iframe[src*="challenges.cloudflare.com"],.cf-turnstile,[data-sitekey]';

  /* ---------------------------------------------------------- reading the fill data */
  function readHash() {
    const m = location.hash.match(/lh-fill=([A-Za-z0-9_-]+)/);
    if (!m) return null;
    try {
      const b = m[1].replace(/-/g, '+').replace(/_/g, '/');
      const json = decodeURIComponent(escape(atob(b + '==='.slice((b.length + 3) % 4))));
      history.replaceState(null, '', location.href.replace(/#?lh-fill=[A-Za-z0-9_-]+/, '').replace(/#$/, ''));
      return JSON.parse(json);
    } catch { return null; }
  }

  /* ---------------------------------------------------------- fields */
  // Cut out of view with CSS clipping: on the page, but nobody can see it.
  const cut = (s) => (/absolute|fixed/.test(s.position) && /^rect\(\s*(\d+)(?:px)?[, ]+(\d+)(?:px)?[, ]+\1(?:px)?[, ]+\2(?:px)?\s*\)$/.test(s.clip)) || /inset\(\s*(100|[5-9]\d)(\.\d+)?%|circle\(\s*0|polygon\(\s*0(px|%)? 0(px|%)?(, 0(px|%)? 0(px|%)?)+\s*\)/.test(s.clipPath || '');
  const vis = (el) => {
    if (!el || !el.isConnected) return false;
    const s = getComputedStyle(el), r = el.getBoundingClientRect();
    if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity < 0.05 || r.width < 2 || r.height < 2 || r.right + scrollX < 0 || r.bottom + scrollY < 0 || cut(s)) return false;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const ps = getComputedStyle(p); if (ps.display === 'none' || ps.visibility === 'hidden' || +ps.opacity < 0.05 || cut(ps)) return false; }
    return true;
  };
  const shown = (el) => vis(el) || ((el.type === 'checkbox' || el.type === 'radio' || el.type === 'file') && (vis(el.closest('label')) || (el.id && vis(document.querySelector(`label[for="${CSS.escape(el.id)}"]`))) || vis(el.parentElement)));
  const txt = (el) => (el ? (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim() : '');
  function labelOf(el) {
    const parts = [];
    if (el.id) { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l) parts.push(txt(l)); }
    const wrap = el.closest('label'); if (wrap) parts.push(txt(wrap));
    if (el.getAttribute('aria-label')) parts.push(el.getAttribute('aria-label'));
    const lb = el.getAttribute('aria-labelledby'); if (lb) lb.split(/\s+/).forEach(id => { const n = document.getElementById(id); if (n) parts.push(txt(n)); });
    if (!parts.length && !el.getAttribute('placeholder') && !el.name) {
      const stop = el.closest('form') || document.body;
      for (let w = el.parentElement, i = 0; w && i < 3 && !parts.length && w !== stop.parentElement; w = w.parentElement, i++) {
        const c = [...w.querySelectorAll('label,legend,span,p,div,strong,b')].filter(n => !n.contains(el) && (n.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) && /[a-z]/i.test(txt(n)) && txt(n).length < 80 && !n.querySelector('input,select,textarea'));
        if (c.length) parts.push(txt(c[c.length - 1]));
      }
    }
    return parts.join(' ').slice(0, 160);
  }
  const isField = (el) => el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || (el.tagName === 'INPUT' && !['hidden', 'submit', 'button', 'image', 'reset', 'password', 'search'].includes((el.type || 'text').toLowerCase()));
  const fieldsIn = (root) => [...root.querySelectorAll('input,textarea,select')].filter(isField);
  function score(root) {
    const f = fieldsIn(root).filter(shown); if (!f.length) return -99;
    let s = 0;
    if (f.some(e => e.tagName === 'TEXTAREA')) s += 6;
    if (f.some(e => e.type === 'email' || /mail/i.test(e.name + labelOf(e)))) s += 3;
    if (f.some(e => e.type === 'tel' || /phone/i.test(e.name + labelOf(e)))) s += 2;
    s += Math.min(4, f.filter(e => e.tagName === 'INPUT').length);
    if (root.querySelector && root.querySelector('input[type=password]')) s -= 30;
    if (root.getAttribute && (root.getAttribute('role') === 'search' || /search|newsletter|subscribe|login/i.test((root.className || '') + ' ' + (root.id || '') + ' ' + (root.action || '')))) s -= 15;
    if (f.length <= 2 && !f.some(e => e.tagName === 'TEXTAREA')) s -= 6;
    return s;
  }
  function findRoot() {
    const roots = [...document.querySelectorAll('form')];
    for (const ta of document.querySelectorAll('textarea')) { if (ta.closest('form')) continue; let p = ta.parentElement; while (p && p !== document.body && !p.querySelector('button,[role=button],input[type=submit]')) p = p.parentElement; if (p && !roots.includes(p)) roots.push(p); }
    let best = null, bs = 2;
    for (const r of roots) { const s = score(r); if (s > bs) { bs = s; best = r; } }
    return best;
  }

  /* ---------------------------------------------------------- classification and values (same rules as the robot) */
  const has = (re, f) => re.test(`${f.label} ${f.name} ${f.id} ${f.ph} ${f.ac}`);
  function classify(el, f) {
    const t = (el.type || '').toLowerCase();
    if (t === 'file') return 'file';
    if (t === 'checkbox') return has(/agree|consent|terms|privacy|policy|accept|authori[sz]|permission|opt.?in|acknowledg|gdpr|i understand|i confirm|sms|text messages|contact me/i, f) ? 'consent' : 'checkbox';
    if (t === 'radio') return 'radio';
    if (el.tagName === 'SELECT') return has(/state|province|region/i, f) ? 'state' : has(/country/i, f) ? 'country' : has(/hear|find us|referr|source/i, f) ? 'source' : 'select';
    if (t === 'range') return 'range';
    if (/^(date|datetime-local|month|week)$/.test(t)) return 'date';
    if (t === 'time') return 'time';
    if (has(/confirm|verify|re-?enter|repeat|again/i, f) && has(/mail/i, f)) return 'email';
    if (t === 'email' || has(/e-?mail/i, f)) return 'email';
    if (t === 'tel' || has(/phone|mobile|cell|\btel\b|telephone|contact number/i, f)) return 'phone';
    if (has(/first.?name|fname|given.?name|^first$|\bfirst\b/i, f)) return 'first';
    if (has(/last.?name|lname|surname|family.?name|^last$|\blast\b/i, f)) return 'last';
    if (t === 'url' || has(/website|\burl\b|web site|domain/i, f)) return 'website';
    if (has(/company|business|organi[sz]ation|firm|employer/i, f)) return 'company';
    if (has(/subject|topic|regarding|title|reason for/i, f) && el.tagName !== 'TEXTAREA') return 'subject';
    if (el.tagName === 'TEXTAREA' || has(/message|comment|question|details|describe|inquiry|enquiry|project|notes|how can we help|tell us|requirements|description/i, f)) return 'message';
    if (has(/zip|postal|post.?code/i, f)) return 'zip';
    if (has(/\bcity\b|town|suburb/i, f)) return 'city';
    if (has(/address|street/i, f)) return 'address';
    if (has(/full.?name|your.?name|\bname\b|contact.?person/i, f)) return 'name';
    if (t === 'number') return 'number';
    return 'text';
  }
  const digits = s => String(s || '').replace(/\D/g, '');
  function phoneFor(el, phone) {
    let d = digits(phone); if (d.length === 11 && d[0] === '1') d = d.slice(1);
    if (el.type === 'number') return d;   // number fields only take digits
    if (d.length !== 10) return phone;
    const a = d.slice(0, 3), b = d.slice(3, 6), c = d.slice(6);
    const opts = [`(${a}) ${b}-${c}`, `${a}-${b}-${c}`, d, `${a}.${b}.${c}`, `+1${d}`, `+1 ${a} ${b} ${c}`];
    const pat = el.getAttribute('pattern');
    if (pat) { try { const re = new RegExp(`^(?:${pat})$`); const m = opts.find(o => re.test(o)); if (m) return m; } catch { /* bad pattern */ } }
    const ph = el.getAttribute('placeholder') || '';
    if (/\(\d{3}\)/.test(ph)) return opts[0];
    if (/^\d{3}-\d{3}/.test(ph)) return opts[1];
    if (el.maxLength > 0 && el.maxLength <= 10) return d;
    return opts[0];
  }
  const nextBizDay = () => { const d = new Date(); d.setDate(d.getDate() + 2); while ([0, 6].includes(d.getDay())) d.setDate(d.getDate() + 1); return d; };
  const pad = (s, n) => { const x = [' Thank you for your time.', ' I look forward to hearing from you.', ' Have a great day.']; let i = 0; while (s.length < n) s += x[i++ % x.length]; return s; };
  function valueFor(el, cls, P) {
    const fit = (v) => { let s = String(v ?? ''); if (el.minLength > 0 && s.length < el.minLength) s = cls === 'message' ? pad(s, el.minLength) : s.padEnd(el.minLength, '.'); if (el.maxLength > 0 && s.length > el.maxLength) s = s.slice(0, el.maxLength); return s; };
    const url = /^https?:/.test(P.website || '') ? P.website : P.website && P.website !== 'N/A' ? `https://${P.website}` : `https://${(P.email || '').split('@')[1] || 'example.com'}`;
    switch (cls) {
      case 'first': return fit(P.firstName); case 'last': return fit(P.lastName); case 'name': return fit(`${P.firstName} ${P.lastName}`);
      case 'email': return fit(P.email); case 'phone': return fit(phoneFor(el, P.phone));
      case 'company': return fit(P.company); case 'website': return fit(el.type === 'url' || !P.website || P.website === 'N/A' ? url : P.website);
      case 'subject': return fit(P.subject); case 'message': return fit(P.message);
      case 'zip': return fit(P.zip); case 'city': return fit(P.city); case 'address': return fit(P.address);
      case 'date': { const d = nextBizDay(), iso = d.toISOString().slice(0, 10); return el.type === 'datetime-local' ? iso + 'T10:00' : el.type === 'month' ? iso.slice(0, 7) : iso; }
      case 'time': return el.min && el.min > '10:00' ? el.min : '10:00';
      case 'number': case 'range': { const min = el.min !== '' ? +el.min : null, max = el.max !== '' ? +el.max : null; let v = min !== null ? Math.max(min, 1) : 1; if (max !== null) v = Math.min(v, max); return String(v); }
      default: {
        const l = `${labelOf(el)} ${el.placeholder || ''}`.toLowerCase();
        if (/ready to start|timeline|time ?frame|how soon|when (would|do|are|can) you/.test(l)) return 'As soon as possible';
        if (/date|when/.test(l)) { const d = nextBizDay(); return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`; }
        if (/how many|number of|quantity/.test(l)) return '1';
        return fit('N/A');
      }
    }
  }
  const PLACEHOLDER = /^(select|choose|please|pick|--|—|-\s|none selected|\s*$|\.\.\.)/i;
  function pickOption(el, cls, P) {
    const real = [...el.options].filter(o => !o.disabled && o.value.trim() !== '' && !PLACEHOLDER.test(o.text.trim()));
    if (!real.length) return null;
    const by = (re) => real.find(o => re.test(o.text) || re.test(o.value));
    if (cls === 'state' && P.state) { const s = P.state.toLowerCase(); const m = real.find(o => o.value.toLowerCase() === s || o.text.toLowerCase() === s || (P.stateName && o.text.toLowerCase() === P.stateName.toLowerCase())); if (m) return m; }
    if (cls === 'country') { const m = by(/united states|^us$|^usa$/i); if (m) return m; }
    if (cls === 'source') { const m = by(/google|search|internet|online|web/i); if (m) return m; }
    return by(/general|other|inquiry|enquiry|question|quote|estimate|consult|information|contact/i) || real[Math.floor(Math.random() * real.length)];
  }

  // Set values the way a person typing would, so React/Vue forms see them.
  function setValue(el, v) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    el.focus({ preventScroll: true });
    setter.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    if (el.tagName !== 'SELECT' && !stuck(el, v)) typeInto(el, v);
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    return el.tagName === 'SELECT' || stuck(el, v);
  }
  // Masked fields (phone, dates) ignore values set directly: type it like a person instead.
  const stuck = (el, v) => { const a = String(el.value || ''); if (!a) return false; const dv = digits(v); return dv.length >= 6 ? digits(a).includes(dv.slice(-7)) : a.length > 0; };
  function typeInto(el, v) {
    for (const attempt of [v, digits(v).length >= 7 ? digits(v).replace(/^1(?=\d{10}$)/, '') : null]) {
      if (!attempt) continue;
      el.focus(); try { el.select(); } catch { /* not selectable */ }
      document.execCommand('delete');
      document.execCommand('insertText', false, attempt);
      if (stuck(el, attempt)) return true;
      // Character by character, like a keyboard: works with masks that only listen to typing events.
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(el, ''); el.dispatchEvent(new InputEvent('beforeinput', { inputType: 'deleteContentBackward', bubbles: true, cancelable: true })); el.dispatchEvent(new Event('input', { bubbles: true }));
      for (const ch of attempt) {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true, cancelable: true }));
        el.dispatchEvent(new KeyboardEvent('keypress', { key: ch, charCode: ch.charCodeAt(0), bubbles: true, cancelable: true }));
        const bi = new InputEvent('beforeinput', { data: ch, inputType: 'insertText', bubbles: true, cancelable: true });
        if (el.dispatchEvent(bi)) setter.call(el, el.value + ch);   // the site's mask didn't handle it: insert it ourselves
        el.dispatchEvent(new InputEvent('input', { data: ch, inputType: 'insertText', bubbles: true }));
        el.dispatchEvent(new KeyboardEvent('keyup', { key: ch, bubbles: true }));
      }
      if (stuck(el, attempt)) return true;
    }
    return false;
  }
  function check(el) { if (!el.checked) { el.click(); if (!el.checked) { el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); } } }
  const mark = (el) => { const t = el.type === 'checkbox' || el.type === 'radio' ? (el.closest('label') || el) : el; t.style.outline = '2px solid #0B7A53'; t.style.outlineOffset = '1px'; if (t === el && el.type !== 'file') t.style.backgroundColor = 'rgba(11,122,83,.07)'; };

  /* ---------------------------------------------------------- branded PDF for required uploads */
  function pdfFile(P) {
    const W = 612, H = 792, ascii = s => String(s || '').normalize('NFKD').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/[^\x20-\x7E\n]/g, '');
    const esc = s => ascii(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
    const wrap = (s, n) => ascii(s).split('\n').flatMap(line => { const out = []; let cur = ''; for (const w of line.split(' ')) { if ((cur + ' ' + w).trim().length > n) { out.push(cur); cur = w; } else cur = (cur + ' ' + w).trim(); } out.push(cur); return out; });
    const lines = [];
    const T = (font, size, x, y, s, rgb = '0.08 0.09 0.11') => lines.push(`BT ${rgb} rg /${font} ${size} Tf ${x} ${y} Td (${esc(s)}) Tj ET`);
    lines.push('0.98 0.976 0.965 rg 0 0 612 792 re f', '0.949 0.722 0.027 rg 72 712 26 4 re f');
    T('F2', 10, 72, 696, (P.company || '').toUpperCase());
    T('F1', 8, 72, 640, 'SUBJECT', '0.4 0.4 0.42');
    let y = 616; for (const l of wrap(P.subject, 34)) { T('F2', 24, 72, y, l); y -= 30; }
    lines.push(`0.949 0.722 0.027 rg 72 ${y - 2} 40 3 re f`); y -= 34;
    const size = P.message.length > 1600 ? 9 : 10.5, lh = size * 1.6;
    for (const l of wrap(P.message, size > 10 ? 88 : 100)) { if (y < 90) break; T('F1', size, 72, y, l); y -= lh; }
    lines.push('0.89 0.88 0.86 RG 0.5 w 72 64 m 540 64 l S');
    T('F1', 8, 72, 50, [P.website, P.phone, P.email].filter(Boolean).join('  |  '), '0.42 0.43 0.46');
    const content = lines.join('\n');
    const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`];
    let out = '%PDF-1.4\n'; const offs = [];
    objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const x = out.length;
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF`;
    const name = `${(P.company || 'introduction').toLowerCase().replace(/[^a-z0-9]+/g, '-')}${P.leadCompany ? '-for-' + P.leadCompany.toLowerCase().replace(/[^a-z0-9]+/g, '-') : ''}.pdf`.replace(/-+/g, '-');
    return new File([new TextEncoder().encode(out)], name, { type: 'application/pdf' });
  }

  /* ---------------------------------------------------------- fill */
  // Questions and codes that check for a person: never filled, only pointed at. Same wording as the robot's (runner/forms/captcha-probe.mjs).
  const NUM = '(?:\\d{1,3}|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)', OPS = '(?:\\+|plus|added to|-|−|–|minus|x|×|\\*|times|multiplied by|÷|\\s/\\s|divided by)';
  const MATH = new RegExp(`(?<![\\w.])${NUM}\\s*(?:\\+|plus|added to|minus|x|×|\\*|times|multiplied by|÷|divided by)\\s*${NUM}\\s*(?:=|\\?|equals?\\b)|(?<![\\w.])${NUM}\\s*[-−–/]\\s*${NUM}\\s*(?:=|equals?\\b)|\\b(?:what(?:\\s+is|'s|’s)|solve|calculate|compute|how much is|answer|value|result|enter|add)(?:\\s+(?:the|this|that|result|value|answer|sum|total|of|to|for|is|simple|math|maths|problem|question|equation|please))*[\\s:]*(?<![\\w.])${NUM}\\s*${OPS}\\s*${NUM}(?![\\w/-])|\\b(?:sum|total|product|difference)\\s+(?:of|between)\\s+${NUM}\\s+(?:and|&|\\+)\\s+${NUM}\\b|\\b(?:add|multiply)\\s+${NUM}\\s+(?:and|to|by|with)\\s+${NUM}\\b`, 'i');
  const CODE = /captcha|security.?code|verification.?code|anti.?spam|spam.?(check|question|answer)|human.?(check|test|verification)/i;
  function isQuestion(el, f, root) {
    if (el.tagName !== 'INPUT' || !/^(text|number|tel)$/.test(el.type)) return false;
    if (CODE.test(`${f.name} ${f.id} ${f.ph} ${f.label}`)) return true;
    let w = el; while (w.parentElement && w.parentElement !== root && w.parentElement.querySelectorAll('input:not([type=hidden]),textarea,select').length === 1) w = w.parentElement;
    const before = w.previousElementSibling;
    return [f.label, f.ph, w === el ? '' : txt(w), before && !before.querySelector('input,textarea,select') ? txt(before) : ''].some(t => MATH.test(t));
  }
  function fill(P) {
    const root = findRoot(); if (!root) return { count: 0, root: null, skipped: [] };
    let count = 0, ask = null; const skipped = [], radios = new Set(), groups = {};
    for (const el of fieldsIn(root)) {
      if (el.disabled || el.readOnly || !shown(el)) continue;
      const f = { label: labelOf(el), name: el.name || '', id: el.id || '', ph: el.getAttribute('placeholder') || '', ac: el.getAttribute('autocomplete') || '' };
      // Spam traps: honeypot names, or inputs hidden from screen readers and skipped by Tab. Filling one gets the message thrown away.
      if (/honey|hpot|^hp[_-]?|leave.*(blank|empty)|do not fill|bot.?check|^url2 ?$|^website2 ?$|^fax_only ?$|^confirm_url ?$/i.test(`${f.name || f.id} ${f.label}`) || (el.closest('[aria-hidden="true"]') && el.tabIndex === -1) || (/^(text|email|tel|url|number|textarea)$/.test(el.type) && +getComputedStyle(el).zIndex < 0)) continue;
      if (isQuestion(el, f, root)) { if (!el.value) { ask = ask || el; el.style.outline = '3px solid #96664B'; el.style.outlineOffset = '2px'; } continue; }   // "What is 3 + 4?": yours to answer
      const cls = classify(el, f);
      const req = el.required || el.getAttribute('aria-required') === 'true' || /\*/.test(f.label);
      try {
        if (cls === 'file') {
          if (!req && !el.closest('form')?.querySelector('input[type=file][required]')) continue;
          if (/image/.test(el.accept || '') && !/pdf/.test(el.accept || '')) { skipped.push('an image upload (attach one yourself)'); continue; }
          if (/\.docx?|msword/.test(el.accept || '') && !/pdf/.test(el.accept)) { skipped.push('a Word file upload'); continue; }
          const dt = new DataTransfer(); dt.items.add(pdfFile(P)); el.files = dt.files; el.dispatchEvent(new Event('change', { bubbles: true })); mark(el); count++; continue;
        }
        if (cls === 'radio') { if (el.name) { (groups[el.name] ||= []).push(el); radios.add(el.name); } continue; }
        if (cls === 'checkbox' || cls === 'consent') { if (cls === 'consent' || req) { check(el); mark(el); count++; } else if (el.name) (groups['cb:' + el.name] ||= []).push(el); continue; }
        if (el.tagName === 'SELECT') { if (el.value && !PLACEHOLDER.test(el.options[el.selectedIndex]?.text || '')) { mark(el); count++; continue; } const o = pickOption(el, cls, P); if (o) { setValue(el, o.value); mark(el); count++; } continue; }
        if (el.value && el.value.trim()) { mark(el); count++; continue; } // already filled (by us earlier, or by you): keep it
        const v = valueFor(el, cls, P);
        if (!v || /undefined/.test(v)) { skipped.push(f.label || f.name); el.dataset.lhAtt = 9; continue; }   // nothing to put here: leave it to you
        el.dataset.lhAtt = (+el.dataset.lhAtt || 0) + 1;
        if (setValue(el, v)) { mark(el); el.dataset.lhFilled = '1'; count++; } else skipped.push(f.label || f.name || cls);
      } catch { skipped.push(f.label || f.name); }
    }
    for (const name of radios) {
      const items = groups[name]; if (items.some(r => r.checked)) continue;
      const text = r => (r.closest('label') ? txt(r.closest('label')) : r.value);
      const pick = items.find(r => /email|general|other|inquiry|quote|no preference|any|yes/i.test(text(r))) || items[0];
      check(pick); mark(pick); count++;
    }
    for (const [k, items] of Object.entries(groups)) {
      if (!k.startsWith('cb:') || items.length < 2 || items.some(i => i.checked)) continue;
      const legend = txt(items[0].closest('fieldset')?.querySelector('legend'));
      if (/\*|required|at least/i.test(legend)) { const it = items.find(i => !/none|n\/a/i.test(txt(i.closest('label')))) || items[0]; check(it); mark(it); count++; }
    }
    if (root.querySelector('[role="combobox"],[aria-haspopup="listbox"]')) skipped.push('a custom dropdown');
    return { count, root, skipped, ask };
  }

  /* ---------------------------------------------------------- panel and send detection */
  let panel = null;
  function showPanel(html) {
    if (!TOP) return;
    if (!panel) {
      panel = document.createElement('div');
      panel.attachShadow({ mode: 'open' });
      panel.style.cssText = 'position:fixed;top:16px;right:16px;z-index:2147483647';
      document.documentElement.appendChild(panel);
    }
    panel.shadowRoot.innerHTML = `<style>
      .p{font:14px/1.45 Geist,system-ui,-apple-system,Segoe UI,sans-serif;color:#14201B;background:#fff;border:1px solid #E4E8E6;border-radius:16px;box-shadow:0 14px 40px rgba(15,47,37,.18);padding:16px 18px 18px;width:310px}
      .h{display:flex;align-items:center;gap:9px;font-weight:620;margin-bottom:12px}.h i{width:26px;height:26px;border-radius:8px;background:#7BE8BA;display:grid;place-items:center}
      .x{margin:-4px -6px -4px auto;width:30px;height:30px;border:0;border-radius:8px;background:none;font-size:19px;line-height:1;cursor:pointer;color:#52605A}.x:hover{background:#F1F4F2}
      p{margin:0 0 12px;color:#52605A}p b{color:#14201B;font-weight:620}.r{display:flex;gap:8px;flex-wrap:wrap}
      button.b{border:1px solid #CDD5D1;background:#fff;color:#14201B;border-radius:9px;padding:8px 13px;font:inherit;font-weight:550;cursor:pointer}button.b:hover{background:#F7F9F8}
      button.pr{background:#0B7A53;border-color:#0B7A53;color:#fff}button.pr:hover{background:#0A6B49}button:focus-visible{outline:2px solid #0B7A53;outline-offset:2px}.ok{color:#0A6B49;font-weight:600}.bad{color:#C9302C}
      .who{display:flex;align-items:center;gap:10px;margin:0 0 12px;padding:10px 12px;border-radius:11px;background:#F1F7F4;font-size:13.5px;color:#14201B}.who div{min-width:0}
      .who b{font-weight:600}.who em{font-style:normal;color:#52605A;display:block;font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .who i{flex:none;width:28px;height:28px;border-radius:50%;background:#DFF3E9;color:#0A6B49;display:grid;place-items:center;font-style:normal;font-weight:620;font-size:13px}</style>
      <div class="p"><div class="h"><i><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#0F2F25" stroke-width="2.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.6"/></svg></i>LeadsHunter<button class="x" data-a="close" aria-label="Close">×</button></div>${who(CUR)}${html}</div>`;
    panel.shadowRoot.querySelectorAll('[data-a]').forEach(b => b.addEventListener('click', () => actions[b.dataset.a] && actions[b.dataset.a]()));
  }
  let CUR = null;
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // Who this form goes out as: with message variants, different leads are sent from different sender profiles.
  function who(P) {
    if (!P || !(P.firstName || P.email)) return '';
    const name = [P.firstName, P.lastName].filter(Boolean).join(' ');
    return `<div class="who">${P.variant ? `<i title="Message variant">${esc(P.variant)}</i>` : ''}<div><b>As ${esc(name || P.email)}</b><em>${esc([P.email, P.campaign].filter(Boolean).join(', '))}</em></div></div>`;
  }
  const actions = {
    close: () => { panel && panel.remove(); panel = null; },
    refill: () => { run(CUR, true); send({ type: 'refillFrames' }); },
    captcha: () => { const c = document.querySelector(CAPTCHA); if (c) { c.scrollIntoView({ behavior: 'smooth', block: 'center' }); c.style.outline = '3px solid #96664B'; c.style.outlineOffset = '4px'; } },
    sent: () => report(CUR, 'Marked sent from the extension'),
    done: () => send({ type: 'closeTab' }),
    next: () => { if (NEXT) location.href = NEXT; },
  };
  let NEXT = null;
  const doneButtons = async (P) => { NEXT = await send({ type: 'nextForm', api: P.api, oid: P.oid }); return NEXT ? '<div class="r"><button class="b pr" data-a="next">Next form</button><button class="b" data-a="done">Back to the queue</button></div>' : '<div class="r"><button class="b pr" data-a="done">Back to the queue</button></div>'; };
  async function report(P, evidence) {
    const r = await send({ type: 'markSent', api: P.api, oid: P.oid, token: P.token, evidence });
    if (r && r.ok && r.queued) { await send({ type: 'clearPending' }); showPanel(`<p class="ok">✓ Saved as sent</p><p>LeadsHunter can’t sync right now. It catches up by itself.</p>${await doneButtons(P)}`); }
    else if (r && r.ok) { await send({ type: 'clearPending' }); showPanel(`<p class="ok">✓ Marked as sent</p>${evidence ? `<p>${esc(evidence)}</p>` : ''}${await doneButtons(P)}`); }
    else showPanel(`<p class="bad">${(r && r.error) || 'Could not update LeadsHunter.'}</p><div class="r"><button class="b" data-a="sent">Try again</button></div>`);
  }
  function watchForSuccess(P) {
    const before = (document.body.innerText.match(new RegExp(SUCCESS.source, 'gi')) || []).length;
    const onSubmit = () => send({ type: 'setPending', pending: { api: P.api, oid: P.oid, token: P.token, before, firstName: P.firstName, lastName: P.lastName, email: P.email, variant: P.variant, campaign: P.campaign } });
    document.addEventListener('submit', onSubmit, true);
    document.addEventListener('click', (e) => { if (e.target.closest('button,[type=submit],[role=button]')) onSubmit(); }, true);
    const iv = setInterval(async () => {
      const now = (document.body.innerText.match(new RegExp(SUCCESS.source, 'gi')) || []).length;
      if (now > before && await send({ type: 'getPending' })) { clearInterval(iv); const line = document.body.innerText.split('\n').find(l => SUCCESS.test(l)) || ''; report(P, line.trim().slice(0, 160)); }
    }, 1000);
    setTimeout(() => clearInterval(iv), 10 * 60e3);
  }
  // A challenge you must solve (checkbox, puzzle) vs an invisible check that only shows a small badge.
  function captchaKind() {
    const big = (el) => { const r = el.getBoundingClientRect(); return r.width >= 150 && r.height >= 50 && vis(el); };
    for (const el of document.querySelectorAll('iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="challenges.cloudflare.com"],.cf-turnstile,.h-captcha,.g-recaptcha'))
      if (!el.closest('.grecaptcha-badge') && !/size=invisible/.test(el.src || '') && el.getAttribute('data-size') !== 'invisible' && big(el)) return 'visible';
    return document.querySelector(CAPTCHA) || [...document.scripts].some(x => /recaptcha|hcaptcha|turnstile/.test(x.src)) ? 'invisible' : null;
  }
  // Pop-up forms aren't on the page until you open them, and many builders show a fresh copy of the form each time.
  // So after a Fill link opens a page, watch it: whenever a visible form has empty fields we haven't filled, fill them.
  // A field the site cleared right after we filled it gets filled again (twice at most).
  let watching = false;
  function needsFill(root) {
    let need = false;
    for (const el of fieldsIn(root)) {
      if (!shown(el) || el.disabled || el.readOnly || ['checkbox', 'radio', 'file'].includes(el.type) || el.tagName === 'SELECT') continue;
      if (el.value && el.value.trim()) continue;
      if (+el.dataset.lhAtt >= 3) continue;   // tried enough: never fight you for the cursor
      if (el.dataset.lhFilled) { const n = +(el.dataset.lhTries || 0); if (n >= 2) continue; el.dataset.lhTries = n + 1; delete el.dataset.lhFilled; }
      need = true;
    }
    return need;
  }
  function watchForms(P) {
    if (watching) return; watching = true;
    const until = Date.now() + 5 * 60e3;
    let t = 0;
    const tick = () => {
      t = 0;
      if (Date.now() > until) { obs.disconnect(); clearInterval(iv); return; }
      const root = findRoot(); if (!root || !needsFill(root)) return;
      const r = fill(P);
      if (!r.count) return;
      toForm(r.root);
      if (TOP) filledPanel(r); else send({ type: 'frameFilled', count: r.count, skipped: r.skipped, ask: !!r.ask, cap: captchaKind() });
    };
    const obs = new MutationObserver(() => { if (!t) t = setTimeout(tick, 250); });
    obs.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'open'] });
    const iv = setInterval(tick, 1000);   // pop-ups that only change position or opacity
  }
  // Bring the form into view once, so you land on it instead of the top of the page.
  let scrolled = false;
  function toForm(root) {
    if (scrolled || !root || !root.isConnected) return; scrolled = true;
    if (getComputedStyle(root).position === 'fixed' || root.closest('[role=dialog],[aria-modal=true],dialog')) return;   // pop-ups are already in view
    const r = root.getBoundingClientRect();
    if (r.top >= 0 && r.top < innerHeight * 0.5 && r.bottom > 0) return;   // already on screen
    root.scrollIntoView({ behavior: 'smooth', block: r.height > innerHeight * 0.85 ? 'start' : 'center' });
  }
  // No form on the page: open the pop-up behind a "Free estimate" / "Contact us" style button, once.
  // Only buttons that stay on this page: links that go to another page are left alone.
  const OPENER = /^(get (a |an |your |my )?(free |instant )?(quote|estimate|pricing|price|consultation|started)|request (a |an |your )?(free )?(quote|estimate|service|appointment|call ?back|consultation|info(rmation)?)|free (quote|estimate|consultation|inspection|assessment)s?|contact( us)?|get in touch|send (us )?a message|message us|book (now|online|an appointment|a call)|schedule (now|service|an appointment|a call|online|a consultation)|let'?s talk|enquire|inquire|reach out)( now| today| here| online)?[.!]?$/i;
  let opened = false;
  function openPopup() {
    if (opened || !TOP) return null; opened = true;
    const stays = (el) => {
      if (el.closest('form')) return false;
      if (el.tagName !== 'A') return true;
      const h = (el.getAttribute('href') || '').trim();
      return !h || h.startsWith('#') || /^javascript:/i.test(h) || /modal|popup|lightbox|fancybox/i.test(`${el.className} ${el.getAttribute('data-toggle') || ''} ${el.getAttribute('data-bs-toggle') || ''}`);
    };
    const hint = (el) => /modal|popup|popmake|lightbox|fancybox|dialog/i.test(`${el.className} ${el.getAttribute('href') || ''} ${el.getAttribute('data-toggle') || ''} ${el.getAttribute('data-bs-toggle') || ''} ${el.getAttribute('aria-haspopup') || ''}`) ? 1 : 0;
    const c = [...document.querySelectorAll('button,a,[role=button]')].filter(el => { const t = txt(el); return t.length < 40 && OPENER.test(t) && vis(el) && stays(el); });
    if (!c.length) return null;
    const pick = c.sort((a, b) => hint(b) - hint(a))[0];
    pick.click();
    return txt(pick);
  }
  function filledPanel(r, cap = captchaKind()) {
    showPanel(`<p><b>${r.count} field${r.count === 1 ? '' : 's'} filled</b> (outlined in green). ${r.ask ? 'Answer the question outlined in brown, then press the form’s send button.' : cap === 'visible' ? 'Solve the CAPTCHA, then press the form’s send button.' : cap === 'invisible' ? 'This form only has an invisible CAPTCHA check, so there’s nothing to solve: just press the form’s send button.' : 'Check them, then press the form’s send button.'}</p>
      ${r.skipped && r.skipped.length ? `<p class="bad">Fill yourself: ${[...new Set(r.skipped)].join(', ')}.</p>` : ''}
      <p>It’s marked sent here automatically when the site confirms.</p>
      <div class="r">${cap === 'visible' ? '<button class="b pr" data-a="captcha">Go to CAPTCHA</button>' : ''}<button class="b" data-a="refill">Fill again</button><button class="b" data-a="sent">I sent it</button></div>`);
  }
  function run(P, again) {
    CUR = P;
    const r = fill(P);
    const cap = captchaKind();
    watchForms(P);
    if (!TOP) return;
    if (!r.root) {
      if (!again) watchForSuccess(P);
      const noForm = (lead) => showPanel(`<p>${lead}</p><div class="r"><button class="b pr" data-a="refill">Fill</button><button class="b" data-a="sent">I sent it</button></div>`);
      noForm('No form showing yet. Looking for it…');
      // Give slow forms a moment to appear, then try the pop-up button. The form fills in as soon as it shows.
      setTimeout(() => {
        if (findRoot()) return;
        const b = openPopup();
        setTimeout(() => { if (findRoot()) return; noForm(b ? `Clicked “${esc(b)}” but no form opened. If the form is in a pop-up, open it: it fills in as soon as it appears.` : 'No form showing yet. If the form opens in a pop-up (a “Free estimate” or “Contact us” button), open it: it fills in as soon as it appears.'); }, 2500);
      }, 1500);
      return;
    }
    toForm(r.root);
    filledPanel(r, cap);
    if (r.ask && !again) { const at = r.ask; setTimeout(() => at.focus({ preventScroll: true }), 700); }
    if (!again) { watchForSuccess(P); if (cap === 'visible') { const c = document.querySelector(CAPTCHA); if (c) { c.style.outline = '3px solid #96664B'; c.style.outlineOffset = '4px'; } } }
  }

  // Messages relayed by the extension's background: Fill again reaches forms inside frames; frames report what they filled.
  try {
    chrome.runtime.onMessage.addListener((m) => {
      if (m && m.type === 'refill' && !TOP && CUR) { const r = fill(CUR); if (r.count) send({ type: 'frameFilled', count: r.count, skipped: r.skipped, ask: !!r.ask, cap: captchaKind() }); }
      if (m && m.type === 'frameFilled' && TOP && CUR) filledPanel(m, m.cap);
    });
  } catch { /* extension reloaded */ }

  /* ---------------------------------------------------------- start */
  (async () => {
    if (TOP) {
      const fromHash = readHash();
      if (fromHash) { await send({ type: 'setPayload', payload: fromHash }); setTimeout(() => run(fromHash), 600); return; }
      // Came back on a thank-you page after submitting?
      const pend = await send({ type: 'getPending' });
      if (pend) {
        const hit = /thank|success|confirm|sent|received|complete/i.test(location.pathname) || SUCCESS.test(document.body.innerText);
        if (hit) { CUR = pend; const line = document.body.innerText.split('\n').find(l => SUCCESS.test(l)) || `Redirected to ${location.pathname}`; report(pend, line.trim().slice(0, 160)); }
        return;
      }
      const p = await send({ type: 'getPayload' });
      if (p) setTimeout(() => run(p, false), 600); // same tab, next page of the site (for example the contact page)
    } else {
      const p = await send({ type: 'getPayload' });
      if (p) setTimeout(() => { CUR = p; const r = fill(p); if (r.count) toForm(r.root); if (r.count) send({ type: 'frameFilled', count: r.count, skipped: r.skipped, ask: !!r.ask, cap: captchaKind() }); watchForms(p); }, 900);
    }
  })();
})();
