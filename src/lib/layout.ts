/** One source of truth for the layout: <html data-bp="phone|tablet|desktop">, so CSS needs one rule set (the "Phone view" frame counts as a phone). */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { onViewMode } from './viewMode';

export type Bp = 'phone' | 'tablet' | 'desktop';
const phone = matchMedia('(max-width: 640px)'), tablet = matchMedia('(max-width: 1024px)');
const listeners = new Set<() => void>();
let bp: Bp = 'desktop';
function apply(forced: boolean) {
  const next: Bp = phone.matches || (forced && innerWidth > 520) ? 'phone' : tablet.matches ? 'tablet' : 'desktop';
  document.documentElement.dataset.bp = next;
  if (next !== bp) { bp = next; listeners.forEach((l) => l()); }
}
let framed = false;
onViewMode((m) => { framed = m === 'phone'; apply(framed); });
[phone, tablet].forEach((q) => q.addEventListener('change', () => apply(framed)));
export const useBp = () => useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => bp);
export const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The sub-tab shown after the page name in the phone's top bar (Portfolio › Growth). */
let crumb = '';
const crumbs = new Set<(c: string) => void>();
export const setCrumb = (c: string) => { crumb = c; crumbs.forEach((l) => l(c)); };
export function useCrumb() {
  const [c, set] = useState(crumb);
  useEffect(() => { crumbs.add(set); set(crumb); return () => { crumbs.delete(set); }; }, []);
  return c;
}
