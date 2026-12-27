/** Shared layout primitives: overflow menu, page header (+ phone FAB), scrolling tab row, responsive table, empty state, gestures. */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject, type TableHTMLAttributes, type TouchEvent as ReactTouch } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { calm, useBp } from '../lib/layout';

/** A button that opens a list of actions: a dropdown on large screens, a bottom sheet on a phone (CSS). */
export function Menu({ label = 'More actions', trigger = <MoreHorizontal size={16} />, btn = 'btn', className = '', children }: { label?: string; trigger?: ReactNode; btn?: string; className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <span className={`menu-wrap ${className}`}>
      <button className={btn} aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{trigger}</button>
      {open && <><div className="menu-backdrop" onClick={() => setOpen(false)} /><div className="menu" onClick={() => setOpen(false)}>{children}</div></>}
    </span>
  );
}

export interface Action { label: string; icon?: ReactNode; onClick: () => void; primary?: boolean; disabled?: boolean; fab?: 'main' | 'alt' }

/** Title, subtitle and actions. On a phone: `fab` actions float, primary ones stay, the rest collect under ⋯. */
export function PageHeader({ title, sub, actions = [], menu, children, keepTitle }: { title: ReactNode; sub?: ReactNode; actions?: Action[]; menu?: ReactNode; children?: ReactNode; keepTitle?: boolean }) {
  const phone = useBp() === 'phone';
  const fabs = phone ? actions.filter((a) => a.fab) : [];
  const rest = actions.filter((a) => !fabs.includes(a));
  const secondary = rest.filter((a) => !a.primary);
  const fold = phone && (secondary.length > 1 || !!menu);
  const inline = fold ? rest.filter((a) => a.primary) : rest;
  return (
    <div className={`page-head ${keepTitle ? 'keep-title' : ''}`}>
      <div className="ph-text"><h1>{title}</h1>{sub && <div className="sub">{sub}</div>}</div>
      <div className="ph-acts">
        {children}
        {inline.map((a) => <button key={a.label} className={`btn ${a.primary ? 'primary' : ''}`} disabled={a.disabled} onClick={a.onClick}>{a.icon}{a.label}</button>)}
        {(fold || menu) && <Menu>{fold && secondary.map((a) => <button key={a.label} disabled={a.disabled} onClick={a.onClick}>{a.icon}{a.label}</button>)}{menu}</Menu>}
      </div>
      {fabs.map((a) => <button key={a.label} className={`fab ${a.fab === 'alt' ? 'alt' : ''}`} aria-label={a.label} title={a.label} onClick={a.onClick}>{a.icon}</button>)}
    </div>
  );
}

/** One line of tabs / chips that scrolls sideways, fades at the edges that hide more, and keeps the active one in view. */
export function ScrollRow({ className = '', children, ...rest }: { className?: string; children: ReactNode; role?: string; 'aria-label'?: string }) {
  const r = useRef<HTMLDivElement>(null);
  const fade = () => { const e = r.current!; e.dataset.fade = [e.scrollLeft > 2 ? 'l' : '', e.scrollLeft + e.clientWidth < e.scrollWidth - 2 ? 'r' : ''].join(''); };
  const on = useRef<Element | null>(null);
  useEffect(() => {
    const e = r.current!, a = e.querySelector<HTMLElement>('.on, .active');
    if (a && a !== on.current) { on.current = a; const x = a.getBoundingClientRect().left - e.getBoundingClientRect().left; e.scrollBy({ left: x - (e.clientWidth - a.offsetWidth) / 2, behavior: calm() ? 'auto' : 'smooth' }); }
    fade();
  });
  return <div ref={r} className={`scroll-row ${className}`} onScroll={fade} {...rest}>{children}</div>;
}

/**
 * A normal table on large screens. On a phone (or a tablet where it would not fit) each row becomes a list row:
 * name left, `primary` column right, the other columns as label / value pairs after a tap.
 */
export function Table({ primary, className = 'table', onClick, ...props }: TableHTMLAttributes<HTMLTableElement> & { primary?: number }) {
  const ref = useRef<HTMLTableElement>(null);
  const bp = useBp();
  useLayoutEffect(() => {
    const t = ref.current!, box = t.parentElement!;
    const fit = () => {
      delete t.dataset.stack;
      if (bp === 'desktop' || !box.clientWidth) return;
      if (bp === 'phone' || t.scrollWidth > box.clientWidth + 1) t.dataset.stack = '';
    };
    const heads = [...(t.tHead?.rows[t.tHead.rows.length - 1]?.cells || [])];
    const title = heads.findIndex((h) => !h.classList.contains('sel-col') && !!h.textContent?.trim());
    const value = primary ?? heads.findIndex((h, i) => i > title && h.classList.contains('r'));
    for (const body of t.tBodies) for (const row of body.rows) {
      if ([...row.cells].some((c) => c.colSpan > 1)) continue;
      [...row.cells].forEach((c, i) => {
        c.dataset.c = c.classList.contains('sel-col') ? 'sel' : i === title ? 'title' : i === value ? 'value' : 'more';
        c.dataset.l = heads[i]?.textContent?.replace('↓', '').trim() || '';
      });
    }
    fit();
    const ro = new ResizeObserver(() => fit()); ro.observe(box);
    return () => ro.disconnect();
  });
  return <table ref={ref} className={className} {...props} onClick={(e) => {
    onClick?.(e);
    const el = e.target as HTMLElement;
    if (!ref.current!.hasAttribute('data-stack') || el.closest('button, a, input, select, label, thead')) return;
    el.closest('tr')?.toggleAttribute('data-open');
  }} />;
}

export function Empty({ children, action }: { children: ReactNode; action?: Action }) {
  return <div className="empty">{children}{action && <div><button className="btn primary" onClick={action.onClick}>{action.icon}{action.label}</button></div>}</div>;
}

/** A number that counts up to its value when it first shows or changes (not with reduced motion). */
export function CountUp({ value, format }: { value: number; format: (n: number) => string }) {
  const [n, setN] = useState(value);
  const from = useRef(0);
  useEffect(() => {
    const a = from.current; from.current = value;
    if (calm() || a === value || document.hidden) { setN(value); return; }
    let id = 0; const t0 = performance.now();
    const step = (t: number) => { const k = Math.min(1, (t - t0) / 450); setN(k === 1 ? value : a + (value - a) * (1 - (1 - k) ** 3)); if (k < 1) id = requestAnimationFrame(step); };
    id = requestAnimationFrame(step);
    return () => cancelAnimationFrame(id);
  }, [value]);
  return <>{format(n)}</>;
}

/** Touches that belong to something else: side-scrolling content, charts, fields, dialogs. */
const busy = (t: EventTarget) => {
  for (let e = t as HTMLElement | null; e && e !== document.body; e = e.parentElement) {
    if (e.matches('input, select, textarea, canvas, .recharts-wrapper, .modal-bg, .sheet-bg, .menu') || (e.scrollWidth > e.clientWidth + 4 && /auto|scroll/.test(getComputedStyle(e).overflowX))) return true;
  }
  return false;
};
/** Swipe left / right (phone): +1 / −1. */
export function useSwipe(go: (step: 1 | -1) => void) {
  const at = useRef<[number, number] | null>(null);
  return {
    onTouchStart: (e: ReactTouch) => { at.current = e.touches.length === 1 && !busy(e.target) ? [e.touches[0].clientX, e.touches[0].clientY] : null; },
    onTouchEnd: (e: ReactTouch) => {
      if (!at.current) return;
      const dx = e.changedTouches[0].clientX - at.current[0], dy = e.changedTouches[0].clientY - at.current[1]; at.current = null;
      if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 2) go(dx < 0 ? 1 : -1);
    },
  };
}
/** Pull down at the top of the page (phone) to run `refresh`. Returns 0..1 pull progress. */
export function usePull(root: RefObject<HTMLElement | null>, refresh: () => void, on: boolean) {
  const [pull, setPull] = useState(0);
  const run = useRef(refresh); run.current = refresh;
  useEffect(() => {
    const el = root.current;
    if (!on || !el) return;
    let y: number | null = null, p = 0;
    const top = () => (el.closest('.phone-scroll')?.scrollTop ?? window.scrollY) <= 0;
    const start = (e: TouchEvent) => { y = top() && !busy(e.target!) ? e.touches[0].clientY : null; p = 0; };
    const move = (e: TouchEvent) => { if (y === null) return; p = Math.max(0, Math.min(1, (e.touches[0].clientY - y - 20) / 90)); setPull(p); };
    const end = () => { if (y !== null && p === 1) run.current(); y = null; p = 0; setPull(0); };
    el.addEventListener('touchstart', start, { passive: true }); el.addEventListener('touchmove', move, { passive: true }); el.addEventListener('touchend', end); el.addEventListener('touchcancel', end);
    return () => { el.removeEventListener('touchstart', start); el.removeEventListener('touchmove', move); el.removeEventListener('touchend', end); el.removeEventListener('touchcancel', end); };
  }, [on, !!root.current]);
  return pull;
}
