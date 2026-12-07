import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EMPTY_SEL, intersectSel, selectAllSel, selFlags, toggleAllSel, toggleManySel, toggleSel, type SelState } from './selection';

const typing = (t: EventTarget | null) => { const e = t as HTMLElement | null; return !!e && (/^(TEXTAREA|SELECT)$/.test(e.tagName) || (e.tagName === 'INPUT' && (e as HTMLInputElement).type !== 'checkbox') || e.isContentEditable); };

/**
 * Row selection for a table. `ids` = the visible rows in display order; the selection is cut down to them whenever they change (filters, portfolio switch).
 * `selecting` is the phone mode: checkboxes show after the "Select" button or a long-press on a row (on a computer they are always there, see .sel-col in styles.css).
 */
export function useSelection(ids: string[]) {
  const [st, setSt] = useState<SelState>(EMPTY_SEL);
  const [selecting, setSel] = useState(false);
  const key = ids.join('\u0001');
  const ref = useRef(ids); ref.current = ids;
  const cur = useMemo(() => intersectSel(st, ids), [st, key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (cur !== st) setSt(cur); }, [cur, st]);
  const flags = selFlags(cur, ids);

  const toggle = useCallback((id: string, shift = false) => setSt((s) => toggleSel(intersectSel(s, ref.current), id, ref.current, shift)), []);
  const toggleAll = useCallback(() => setSt((s) => toggleAllSel(s, ref.current)), []);
  const toggleGroup = useCallback((group: string[]) => setSt((s) => toggleManySel(intersectSel(s, ref.current), group)), []);
  const selectAll = useCallback(() => setSt((s) => selectAllSel(s, ref.current)), []);
  const clear = useCallback(() => { setSt(EMPTY_SEL); setSel(false); }, []);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const fired = useRef(false);
  /** Long-press a row (touch) to start selecting; the click that follows the press is swallowed. */
  const press = useCallback((id: string) => {
    const stop = () => { clearTimeout(timer.current); };
    return {
      onPointerDown: (e: React.PointerEvent) => { if (e.pointerType !== 'touch') return; fired.current = false; stop(); timer.current = setTimeout(() => { fired.current = true; setSel(true); setSt((s) => toggleSel(s, id, ref.current, false)); try { navigator.vibrate?.(15); } catch { /* */ } }, 500); },
      onPointerUp: stop, onPointerLeave: stop, onPointerCancel: stop, onPointerMove: stop,
      onClickCapture: (e: React.MouseEvent) => { if (fired.current) { fired.current = false; e.stopPropagation(); e.preventDefault(); } },
    };
  }, []);
  /** Put on the element around the table: Esc clears, Ctrl/⌘+A selects every row (not while typing in a field). */
  const onKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (typing(e.target)) return;
    if (e.key === 'Escape') { if (cur.sel.size || selecting) { e.stopPropagation(); clear(); } }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && ref.current.length) { e.preventDefault(); selectAll(); }
  }, [cur, selecting, clear, selectAll]);

  return {
    selected: cur.sel, count: flags.count, all: flags.all, some: flags.some, total: ids.length, ids,
    isSel: (id: string) => cur.sel.has(id), toggle, toggleAll, toggleGroup, selectAll, clear, press, onKeyDown,
    selecting: selecting || cur.sel.size > 0, setSelecting: (v: boolean) => (v ? setSel(true) : clear()),
  };
}
export type Selection = ReturnType<typeof useSelection>;
