// Shift-click range selection for lists with checkboxes (Leads page). Shared by the browser and tests.

/**
 * Apply one click on a row's checkbox to the selection.
 * - ids: row ids in the order they are shown now (after filters and sort).
 * - sel: Set of selected ids; changed in place.
 * - anchor: id of the row clicked last (or null).
 * - id: id of the row clicked now.
 * - shift: Shift was held.
 * A plain click toggles one row. A Shift-click gives every row from the anchor to the clicked row (both included) the
 * clicked row's new state, as Gmail and file managers do. With no anchor, or an anchor that a filter has hidden, a
 * Shift-click acts like a plain click. Returns the new anchor (the clicked row).
 */
export function clickSelect(ids, sel, anchor, id, shift) {
  const on = !sel.has(id);
  const a = shift && anchor != null && anchor !== id ? ids.indexOf(anchor) : -1;
  const b = a < 0 ? -1 : ids.indexOf(id);
  if (a < 0 || b < 0) { on ? sel.add(id) : sel.delete(id); return id; }
  const [lo, hi] = a < b ? [a, b] : [b, a];
  for (let i = lo; i <= hi; i++) on ? sel.add(ids[i]) : sel.delete(ids[i]);
  return id;
}
