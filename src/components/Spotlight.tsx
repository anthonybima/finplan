import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftRight, CandlestickChart, Compass, History, Search, Target, TrendingUp, Wallet, Zap } from 'lucide-react';
import type { AppData } from '../lib/types';
import { useIsOwner } from '../lib/users';
import { securityEnv } from '../lib/passkey';
import { buildItems, flatten, search, suggestions, type Group, type Item } from '../lib/spotlight';

const ICON: Record<Group, typeof Search> = { Recent: History, Pages: Compass, Actions: Zap, Accounts: Wallet, Holdings: TrendingUp, Goals: Target, Transactions: ArrowLeftRight, Markets: CandlestickChart };
export const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
export const SHORTCUT = () => (isMac() ? '⌘K' : 'Ctrl K');

/** ⌘K / Ctrl+K command palette: pages, actions, accounts (loans too), holdings, goals, transactions and market symbols. Full screen on a phone. */
export default function Spotlight({ data, onClose, onPick }: { data: AppData; onClose: () => void; onPick: (it: Item) => void }) {
  const owner = useIsOwner();
  const items = useMemo(() => buildItems(data, { owner, passkey: securityEnv() }), [data, owner]);
  const [q, setQ] = useState('');
  const [cur, setCur] = useState(0);
  const results = useMemo(() => (q.trim() ? search(items, q) : suggestions(items, data.settings.recentSpotlight)), [items, q, data.settings.recentSpotlight]);
  const flat = useMemo(() => flatten(results), [results]);
  const input = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null);
  useEffect(() => setCur(0), [q]);
  useEffect(() => { // give focus back to where it was when the search closes
    const prev = document.activeElement as HTMLElement | null;
    return () => prev?.focus?.();
  }, []);
  useEffect(() => { list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' }); }, [cur, results]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const k = e.key;
    if (k === 'Escape' || ((e.metaKey || e.ctrlKey) && k.toLowerCase() === 'k')) { e.preventDefault(); e.stopPropagation(); onClose(); }
    else if (k === 'ArrowDown' || k === 'ArrowUp') { e.preventDefault(); if (flat.length) setCur((c) => (c + (k === 'ArrowDown' ? 1 : flat.length - 1)) % flat.length); }
    else if (k === 'Enter') { e.preventDefault(); if (flat[cur]) onPick(flat[cur]); }
    else if (k === 'Tab') { e.preventDefault(); input.current?.focus(); } // focus stays in the box: the list is driven by the arrow keys
    e.stopPropagation(); // nothing under the search (a form's Escape, shortcuts) reacts while it is open
  };
  let n = -1;
  return (
    <div className="spot-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="spot" role="dialog" aria-modal="true" aria-label="Search" onKeyDown={onKeyDown}>
        <div className="spot-in">
          <Search size={18} className="muted" />
          <input ref={input} autoFocus className="spot-input" role="combobox" aria-expanded="true" aria-controls="spot-list" aria-autocomplete="list" aria-activedescendant={flat[cur] ? `spot-${cur}` : undefined}
            value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search pages, accounts, loans, actions…" autoComplete="off" spellCheck={false} aria-label="Search" />
          <button className="btn ghost sm spot-esc" onClick={onClose} aria-label="Close search">esc</button>
        </div>
        <div className="spot-list" id="spot-list" role="listbox" ref={list}>
          {results.map((g) => { const I = ICON[g.group]; return (
            <div key={g.group} role="group" aria-label={g.group}>
              <div className="spot-h"><I size={13} /> {g.group}{g.more > 0 && <span className="muted"> · +{g.more} more, keep typing</span>}</div>
              {g.items.map((it) => { const i = ++n; const on = i === cur; return (
                <button key={`${g.group}:${it.id}`} id={`spot-${i}`} role="option" aria-selected={on} data-active={on} className={`spot-row ${on ? 'on' : ''}`} tabIndex={-1}
                  onMouseMove={() => cur !== i && setCur(i)} onClick={() => onPick(it)}>
                  <span className="spot-t"><b>{it.title}</b>{it.sub && <span className="small muted">{it.sub}</span>}</span>
                  {it.right && <span className="spot-r small">{it.right}</span>}
                </button>); })}
            </div>); })}
          {!flat.length && <div className="empty small">{q.trim() ? <>Nothing found for “{q.trim()}”. Try an account name, a symbol or a page.</> : 'Start typing to search.'}</div>}
        </div>
        <div className="spot-foot small muted hide-m">↑ ↓ move · ↵ open · esc close · {SHORTCUT()} or / to search</div>
      </div>
    </div>
  );
}
