// Playbook drag and drop: the small decisions, kept apart from the page so they can be tested.

/** How long a card has to rest over the middle of another card before letting go makes a folder (like phone home screens). */
export const MERGE_MS = 550;

/**
 * What a drop over card `r` would do, with the pointer at x, y: 'merge' (make a folder with it) when the pointer rests in
 * the middle of the card and merging is allowed, otherwise 'before' or 'after' it (reorder), by which half the pointer is in.
 */
export function dropZone(r, x, y, canMerge = true) {
  const inX = x > r.left + r.width * 0.22 && x < r.right - r.width * 0.22;
  const inY = y > r.top + r.height * 0.15 && y < r.bottom - r.height * 0.15;
  if (canMerge && inX && inY) return 'merge';
  return x > r.left + r.width / 2 ? 'after' : 'before';
}

const SMALL = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'for', 'to', 'in', 'on', 'with', 'my', 'your', 'new', 'copy']);
/**
 * A name for a folder made from two cards: the words their titles start with ("Roofing website pitch" and
 * "Roofing follow-up" → "Roofing"), or "New folder" when they share none worth naming.
 */
export function folderName(a, b) {
  const words = t => String(t || '').replace(/\s*\(copy\)\s*$/i, '').trim().split(/\s+/).filter(Boolean);
  const x = words(a), y = words(b), out = [];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i].toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') !== y[i].toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')) break;
    out.push(x[i]);
  }
  // "HVAC missed calls - day 1" and "… - day 4": stop at the last separator rather than keep half a part ("- day").
  const sep = out.findLastIndex(w => /^[-–—|:·]$/.test(w) || /[:|]$/.test(w));
  if (sep >= 0 && sep < out.length - 1 && out.length < Math.min(x.length, y.length)) out.splice(/^[-–—|:·]$/.test(out[sep]) ? sep : sep + 1);
  while (out.length && SMALL.has(out[out.length - 1].toLowerCase().replace(/[^\p{L}]/gu, ''))) out.pop();
  const name = out.join(' ').replace(/[\s,;:\-–—|]+$/, '').trim();
  return name.replace(/[^\p{L}\p{N}]/gu, '').length >= 3 && !SMALL.has(name.toLowerCase()) ? name.slice(0, 60) : 'New folder';
}
