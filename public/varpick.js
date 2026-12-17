// Type / in a message box to insert a variable: a small list opens at the cursor, narrows as you type
// ("/cit" shows City), arrow keys move, Enter or Tab inserts, Esc closes. A / inside a word or a web address
// ("and/or", "acme.com/contact") never opens it.
import { VARIABLES } from './shared/personalize.js';

const FIELDS = new Set(['m-subj', 'm-body', 'st-subj', 'st-body', 'nt-subj', 'nt-body']);
const P = { el: null, field: null, at: -1, items: [], i: 0, skip: -1 };
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** The "/query" just before the cursor: { at, q }, or null. */
function slashBefore(f) {
  if (f.selectionStart !== f.selectionEnd) return null;
  const head = f.value.slice(0, f.selectionStart), m = head.match(/(^|[\s(“"'])\/([A-Za-z][A-Za-z ]{0,24})?$/);
  if (!m) return null;
  return { at: head.length - (m[2] || '').length - 1, q: (m[2] || '').toLowerCase() };
}
/** Variables that match what's typed after the /: a word of the name starts with it, or the name contains it. */
function matches(q) {
  if (!q) return VARIABLES;
  const t = q.trim(), starts = [], has = [];
  for (const v of VARIABLES) { const l = v[0].toLowerCase(); if (l.startsWith(t) || l.split(' ').some(w => w.startsWith(t))) starts.push(v); else if (l.includes(t)) has.push(v); }
  return [...starts, ...has];
}
/** Where the cursor is on screen, measured with a hidden copy of the box (same font, width and wrapping). */
function caretXY(f) {
  const cs = getComputedStyle(f), d = document.createElement('div');
  for (const k of ['boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'textTransform', 'wordSpacing', 'tabSize']) d.style[k] = cs[k];
  Object.assign(d.style, { position: 'absolute', visibility: 'hidden', top: '0', left: '-9999px', whiteSpace: f.tagName === 'TEXTAREA' ? 'pre-wrap' : 'pre', overflowWrap: 'break-word' });
  d.textContent = f.value.slice(0, f.selectionStart);
  const s = document.createElement('span'); s.textContent = '\u200b'; d.appendChild(s);
  document.body.appendChild(d);
  const r = f.getBoundingClientRect(), x = r.left + s.offsetLeft - f.scrollLeft, y = r.top + s.offsetTop - f.scrollTop, lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
  d.remove();
  return { x: Math.min(x, r.right - 8), y, lh };
}
function close() { P.el?.remove(); P.field?.removeAttribute('aria-activedescendant'); P.el = null; P.field = null; P.at = -1; }
function draw() {
  if (!P.items.length) { close(); return; }
  if (!P.el) {
    P.el = document.createElement('div'); P.el.className = 'vpop'; P.el.setAttribute('role', 'listbox'); P.el.setAttribute('aria-label', 'Variables');
    P.el.addEventListener('mousedown', e => e.preventDefault());   // keep the cursor in the message box
    P.el.addEventListener('click', e => { const o = e.target.closest('[data-vi]'); if (o) pick(+o.dataset.vi); });
    document.body.appendChild(P.el);
  }
  P.el.innerHTML = `<div class="vpop-h">Variables</div>${P.items.map((v, i) => `<div class="vpop-o ${i === P.i ? 'on' : ''}" role="option" id="vpop-${i}" aria-selected="${i === P.i}" data-vi="${i}"><b>${esc(v[0])}</b><span>${esc(v[2])}</span></div>`).join('')}<div class="vpop-f"><kbd>↑</kbd><kbd>↓</kbd> to move · <kbd>Enter</kbd> to insert · <kbd>Esc</kbd> to close</div>`;
  P.field.setAttribute('aria-activedescendant', `vpop-${P.i}`);
  place();
  P.el.querySelector('.vpop-o.on')?.scrollIntoView({ block: 'nearest' });
}
function place() {
  if (!P.el || !P.field) return;
  const { x, y, lh } = caretXY(P.field), w = P.el.offsetWidth, h = P.el.offsetHeight, vw = window.innerWidth, vh = window.innerHeight;
  const below = y + lh + 6, top = below + h > vh - 8 && y - h - 6 > 8 ? y - h - 6 : below;
  P.el.style.left = `${Math.max(8, Math.min(x - 12, vw - w - 8))}px`;
  P.el.style.top = `${Math.max(8, Math.min(top, vh - h - 8))}px`;
}
function pick(i) {
  const v = P.items[i], f = P.field; if (!v || !f) return;
  const end = f.selectionStart, ins = v[1];
  f.value = f.value.slice(0, P.at) + ins + f.value.slice(end);
  const pos = P.at + ins.length; close();
  f.focus(); f.setSelectionRange(pos, pos);
  f.dispatchEvent(new Event('input', { bubbles: true }));   // saves, counts and previews update as if typed
}
function onInput(e) {
  const f = e.target; if (!FIELDS.has(f.id)) return;
  const s = slashBefore(f);
  if (!s || s.at === P.skip) { if (P.field === f) close(); if (!s) P.skip = -1; return; }
  const items = matches(s.q);
  if (!items.length) { close(); return; }
  if (P.field !== f || P.at !== s.at) P.i = 0;
  Object.assign(P, { field: f, at: s.at, items, i: Math.min(P.i, items.length - 1) });
  draw();
}
function onKey(e) {
  if (!P.el || e.target !== P.field) return;
  const n = P.items.length;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { P.i = (P.i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; draw(); }
  else if (e.key === 'Enter' || e.key === 'Tab') pick(P.i);
  else if (e.key === 'Escape') { P.skip = P.at; close(); }
  else return;
  e.preventDefault(); e.stopPropagation();
}
export function installVarPicker() {
  document.addEventListener('input', onInput);
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('focusout', e => { if (e.target === P.field) close(); });
  document.addEventListener('click', e => { if (P.el && e.target === P.field) onInput({ target: P.field }); });   // the cursor moved
  addEventListener('resize', close);
  addEventListener('scroll', () => place(), { passive: true, capture: true });
}
