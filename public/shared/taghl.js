// Merge tags highlighted inside message boxes: a mirror layer behind a transparent textarea paints a soft pill under each
// tag (unknown bracketed words get a warning tint). The textarea keeps its own text, caret and selection.
// The mirror has to wrap lines exactly like the textarea, or a pill lands on the wrong words. So it copies every style that
// changes text width, takes the textarea's inner width (which shrinks when a scrollbar shows), and follows resizes.
import { isMergeTag, TAG_RE, tagParts } from './personalize.js';

const SEL = 'textarea.mbody, textarea.sheet-body, textarea.sheet-subj';
const RE = TAG_RE;
const esc = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const COPY = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontStretch', 'fontVariant', 'fontKerning', 'fontFeatureSettings', 'fontVariationSettings',
  'fontOpticalSizing', 'lineHeight', 'letterSpacing', 'textIndent', 'textTransform', 'wordSpacing', 'tabSize', 'textRendering', 'wordBreak', 'overflowWrap',
  'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'boxSizing', 'borderRadius'];
const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(es => { for (const e of es) { fit(e.target); paint(e.target); } }) : null;

/** Same font and box as the textarea, and the same width for text (scrollbar excluded). */
function fit(ta) {
  const back = ta.previousElementSibling; if (!back || !back.classList.contains('hl-back')) return;
  const cs = getComputedStyle(ta);
  for (const k of COPY) if (cs[k] != null && back.style[k] !== cs[k]) back.style[k] = cs[k];
  const bl = parseFloat(cs.borderLeftWidth) || 0, br = parseFloat(cs.borderRightWidth) || 0, pl = parseFloat(cs.paddingLeft) || 0, pr = parseFloat(cs.paddingRight) || 0;
  if (ta.clientWidth > 0) { back.style.right = 'auto'; back.style.width = (cs.boxSizing === 'border-box' ? ta.clientWidth + bl + br : ta.clientWidth - pl - pr) + 'px'; }
}
function paint(ta) {
  const back = ta.previousElementSibling; if (!back || !back.classList.contains('hl-back')) return;
  let html = '', last = 0;
  for (const m of ta.value.matchAll(RE)) {
    html += esc(ta.value.slice(last, m.index));
    html += `<mark class="${isMergeTag(tagParts(m).name) ? 'hl-tag' : 'hl-bad'}">${esc(m[0])}</mark>`;
    last = m.index + m[0].length;
  }
  back.innerHTML = html + esc(ta.value.slice(last)) + '\n';
  back.scrollTop = ta.scrollTop;
}
function wrap(ta) {
  if (ta.dataset.hl) return; ta.dataset.hl = '1';
  const w = document.createElement('div'), back = document.createElement('div');
  w.className = 'hl-wrap'; back.className = 'hl-back'; back.setAttribute('aria-hidden', 'true');
  ta.parentNode.insertBefore(w, ta); w.append(back, ta);
  ta.classList.add('hl-ta');
  ta.addEventListener('scroll', () => { back.scrollTop = ta.scrollTop; });
  fit(ta); paint(ta);
  ro?.observe(ta);
  // Web fonts can finish loading after the box is drawn, which changes the width of every line.
  document.fonts?.ready?.then(() => { fit(ta); paint(ta); });
}
const scan = root => root.querySelectorAll?.(SEL).forEach(wrap);
new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) { if (n.matches(SEL)) wrap(n); else scan(n); } })
  .observe(document.documentElement, { childList: true, subtree: true });
document.addEventListener('input', e => { if (e.target.matches?.(SEL)) { fit(e.target); paint(e.target); } }, true);
// Values set from code (inserting a tag) repaint too.
document.addEventListener('click', () => requestAnimationFrame(() => document.querySelectorAll('.hl-ta').forEach(ta => { fit(ta); paint(ta); })), true);
scan(document);
