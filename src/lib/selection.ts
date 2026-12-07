/** Row selection of a table (pure functions, so they can be unit tested; the React hook is lib/useSelection.ts). `anchor` = the row last clicked, for shift-click ranges. */
export interface SelState { sel: Set<string>; anchor: string | null }
export const EMPTY_SEL: SelState = { sel: new Set(), anchor: null };

/** Click on a row checkbox: toggle it. With shift, every row between the anchor and this one gets this row's new state. */
export function toggleSel(s: SelState, id: string, ids: string[], shift = false): SelState {
  const sel = new Set(s.sel), on = !sel.has(id);
  const a = shift && s.anchor != null ? ids.indexOf(s.anchor) : -1, b = ids.indexOf(id);
  if (a >= 0 && b >= 0) for (const k of ids.slice(Math.min(a, b), Math.max(a, b) + 1)) { if (on) sel.add(k); else sel.delete(k); }
  else if (on) sel.add(id); else sel.delete(id);
  return { sel, anchor: id };
}
/** Header checkbox: everything visible, or nothing when everything already is. */
export function toggleAllSel(s: SelState, ids: string[]): SelState {
  return ids.length && ids.every((k) => s.sel.has(k)) ? EMPTY_SEL : { sel: new Set(ids), anchor: s.anchor };
}
export const selectAllSel = (s: SelState, ids: string[]): SelState => ({ sel: new Set(ids), anchor: s.anchor });
/** The visible rows changed (filter, search, portfolio switch): keep only the selected rows that are still there. Same object when nothing changed. */
export function intersectSel(s: SelState, ids: string[]): SelState {
  if (!s.sel.size) return s;
  const have = new Set(ids), sel = new Set([...s.sel].filter((k) => have.has(k)));
  return sel.size === s.sel.size ? s : { sel, anchor: s.anchor != null && have.has(s.anchor) ? s.anchor : null };
}
/** all = every visible row selected; some = a part of them (the header checkbox is then "indeterminate"). */
export function selFlags(s: SelState, ids: string[]) {
  const n = ids.filter((k) => s.sel.has(k)).length;
  return { count: n, all: ids.length > 0 && n === ids.length, some: n > 0 && n < ids.length };
}
/** Tick or untick a group of rows at once (a section's own checkbox): all of them unless they already are. */
export function toggleManySel(s: SelState, group: string[]): SelState {
  const sel = new Set(s.sel), all = group.length > 0 && group.every((k) => sel.has(k));
  for (const k of group) { if (all) sel.delete(k); else sel.add(k); }
  return { sel, anchor: s.anchor };
}
