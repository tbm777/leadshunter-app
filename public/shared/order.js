// Drag to reorder Playbook notes: the new positions for the notes shown, as [[id, position], …] for only the notes that move.
// The notes shown (one business, in their new order) reuse the positions they already had, so notes of other businesses
// and notes that kept their place aren't rewritten: Cloudflare bills every row written. If two of the shown notes share a
// position (rare), the whole board is numbered again once, in its current order with the new order spliced in.
const byOrder = (a, z) => (z.pinned - a.pinned) || (a.position - z.position) || (z.id - a.id);
export function noteMoves(notes, ids) {
  const by = new Map(notes.map(n => [n.id, n]));
  ids = ids.filter(id => by.has(id));
  const slots = ids.map(id => by.get(id).position).sort((a, b) => a - b);
  let next;
  if (new Set(slots).size === slots.length) next = ids.map((id, i) => [id, slots[i]]);
  else {
    const shown = new Set(ids); let k = 0;
    next = notes.slice().sort(byOrder).map(n => (shown.has(n.id) ? ids[k++] : n.id)).map((id, i) => [id, i]);
  }
  return next.filter(([id, pos]) => by.get(id).position !== pos);
}
