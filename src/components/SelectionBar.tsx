import { ReactNode, useEffect, useRef, useState } from 'react';
import { CheckSquare, ChevronDown, Download, FileSpreadsheet, FileText, MoreHorizontal } from 'lucide-react';
import type { Selection } from '../lib/useSelection';
import { downloadRows, type ExportSpec, type FileKind } from '../lib/tableExport';
import { Field, Modal, toast } from './ui';

/** The tick box of one row. Shift-click ticks everything between this row and the last one clicked. */
export function SelBox({ sel, id, label }: { sel: Selection; id: string; label?: string }) {
  return <input type="checkbox" className="sel-box" checked={sel.isSel(id)} aria-label={label ? `Select ${label}` : 'Select row'} onChange={() => {}} onClick={(e) => { e.stopPropagation(); sel.toggle(id, e.shiftKey); }} />;
}
/** The header tick box: selects every visible row; "indeterminate" when only some are. */
export function SelHead({ sel, label = 'Select all' }: { sel: Selection; label?: string }) {
  const r = useRef<HTMLInputElement>(null);
  useEffect(() => { if (r.current) r.current.indeterminate = sel.some; }, [sel.some]);
  return <input ref={r} type="checkbox" className="sel-box" checked={sel.all} aria-label={label} onChange={() => sel.toggleAll()} onClick={(e) => e.stopPropagation()} />;
}
/** Around a table: Esc clears, Ctrl/⌘+A selects all, and on a phone the tick boxes only show once "Select" was tapped (or a row long-pressed). */
export function SelScope({ sel, children, className = '' }: { sel: Selection; children: ReactNode; className?: string }) {
  return <div className={`sel-scope ${sel.selecting ? 'selecting' : ''} ${className}`} tabIndex={-1} onKeyDown={sel.onKeyDown}>{children}</div>;
}

export interface BarAction { key: string; label: string; icon?: ReactNode; onClick: () => void; danger?: boolean; disabled?: boolean; title?: string }

/** Build a file of the selected rows (null = all) and save it, with a message. */
export async function runExport(build: (ids: Set<string> | null) => ExportSpec, kind: FileKind, ids: Set<string> | null) {
  try { toast(`Making ${kind === 'pdf' ? 'PDF' : 'Excel'}…`); const name = await downloadRows(build(ids && ids.size ? ids : null), kind); toast(`Saved ${name}`); }
  catch (e) { toast(`Could not make the file${e instanceof Error && e.message ? ': ' + e.message : ''}`); }
}
/** "Export Excel" and "Export PDF" for the action bar (the selected rows). */
export const exportActions = (sel: Selection, build: (ids: Set<string> | null) => ExportSpec): BarAction[] => [
  { key: 'xlsx', label: 'Export Excel', icon: <FileSpreadsheet size={14} />, onClick: () => runExport(build, 'xlsx', sel.selected) },
  { key: 'pdf', label: 'Export PDF', icon: <FileText size={14} />, onClick: () => runExport(build, 'pdf', sel.selected) },
];

/** Sticky bar while rows are selected: "N selected · Select all M · Clear", the actions, and a "…" menu on phones. */
export function SelectionBar({ sel, noun, actions }: { sel: Selection; noun: string; actions: BarAction[] }) {
  const [more, setMore] = useState(false);
  if (!sel.count) return null;
  const run = (a: BarAction) => { setMore(false); a.onClick(); };
  return (
    <div className="bulk-bar sel-bar" role="toolbar" aria-label={`${noun} actions`}>
      <b className="small">{sel.count} selected</b>
      {sel.count < sel.total && <button className="linklike small" onClick={sel.selectAll}>Select all {sel.total}</button>}
      <button className="linklike small" onClick={sel.clear}>Clear</button>
      <span className="grow" />
      <span className="sb-acts">{actions.map((a) => <button key={a.key} className={`btn sm ${a.danger ? 'danger' : ''}`} disabled={a.disabled} title={a.title} onClick={() => run(a)}>{a.icon}{a.label}</button>)}</span>
      <span className="menu-wrap sb-more">
        <button className="btn sm" aria-label="More actions" aria-expanded={more} onClick={() => setMore((m) => !m)}><MoreHorizontal size={15} /> Actions</button>
        {more && <div className="menu-backdrop" onClick={() => setMore(false)} />}
        {more && <div className="menu">{actions.map((a) => <button key={a.key} disabled={a.disabled} className={a.danger ? 'neg' : ''} onClick={() => run(a)}>{a.icon}{a.label}</button>)}</div>}
      </span>
    </div>
  );
}

/** "Export ▾" for a table header: Excel / PDF of the selected rows, or of every visible row when none is selected. */
export function ExportMenu({ build, sel, label = 'Export' }: { build: (ids: Set<string> | null) => ExportSpec; sel?: Selection; label?: string }) {
  const [open, setOpen] = useState(false);
  const n = sel?.count || 0;
  const go = (k: FileKind) => { setOpen(false); runExport(build, k, n ? sel!.selected : null); };
  return (
    <span className="menu-wrap">
      <button className="btn sm" aria-expanded={open} onClick={() => setOpen((o) => !o)}><Download size={14} /> {n ? `${label} selected (${n})` : label} <ChevronDown size={12} /></button>
      {open && <div className="menu-backdrop" onClick={() => setOpen(false)} />}
      {open && <div className="menu" style={{ minWidth: 170 }}><button onClick={() => go('xlsx')}><FileSpreadsheet size={15} /> Excel (.xlsx)</button><button onClick={() => go('pdf')}><FileText size={15} /> PDF</button></div>}
    </span>
  );
}
/** Header tools of a table: the phone-only "Select" toggle and "Export ▾". */
export function TableTools({ sel, build }: { sel: Selection; build: (ids: Set<string> | null) => ExportSpec }) {
  return (
    <span className="row" style={{ gap: 6, alignItems: 'center' }}>
      <button className={`btn sm show-m ${sel.selecting ? 'primary' : ''}`} aria-pressed={sel.selecting} onClick={() => sel.setSelecting(!sel.selecting)}><CheckSquare size={14} /> {sel.selecting ? 'Done' : 'Select'}</button>
      <ExportMenu build={build} sel={sel} />
    </span>
  );
}

/** Ask for one value to apply to the selected rows: a list to choose from, or free text with suggestions. */
export function PickModal({ title, label, note, options, suggestions, initial = '', allowEmpty, confirm, onApply, onClose }: {
  title: string; label: string; note?: string; options?: [string, string][]; suggestions?: string[]; initial?: string; allowEmpty?: boolean; confirm: string; onApply: (v: string) => void; onClose: () => void;
}) {
  const [v, setV] = useState(options ? initial || options[0]?.[0] || '' : initial);
  const ok = allowEmpty || !!v.trim();
  return (
    <Modal title={title} onClose={onClose}>
      <div className="form">
        <Field label={label} full>
          {options
            ? <select className="input" aria-label={label} autoFocus value={v} onChange={(e) => setV(e.target.value)}>{options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            : <><input className="input" aria-label={label} autoFocus list="pick-sugg" value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && ok) { onApply(v.trim()); onClose(); } }} />{suggestions && <datalist id="pick-sugg">{suggestions.map((s) => <option key={s} value={s} />)}</datalist>}</>}
        </Field>
      </div>
      {note && <div className="small muted mt-s">{note}</div>}
      <div className="row between mt"><span /><div className="row" style={{ gap: 8 }}><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!ok} onClick={() => { onApply(v.trim()); onClose(); }}>{confirm}</button></div></div>
    </Modal>
  );
}
