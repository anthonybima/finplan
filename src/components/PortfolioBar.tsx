import { ScrollRow } from './layout';
import { useState } from 'react';
import { Pencil } from 'lucide-react';
import type { AppData } from '../lib/types';
import { portfolioList, rememberPortfolio, selectedPortfolio, type Portfolio } from '../lib/portfolios';

export const Dot = ({ c }: { c?: string }) => (c ? <span className="pf-dot" style={{ background: c }} /> : null);

/** The portfolio chosen on the Portfolio page, shared with Plan & Goals; a deleted portfolio falls back to All. */
export function usePortfolio(data: AppData) {
  const [pf, setPf] = useState(() => selectedPortfolio(data.settings));
  const cur = pf === 'all' || portfolioList(data.settings).some((p) => p.id === pf) ? pf : 'all';
  return [cur, (v: string) => { setPf(v); rememberPortfolio(v); }] as const;
}

/** Portfolios: All · Personal · Family …; with `onEdit` the active one gets a pencil (rename / accounts) and there is a "+ New" chip. */
export function PortfolioBar({ data, cur, onPick, onEdit }: { data: AppData; cur: string; onPick: (v: string) => void; onEdit?: (id: string) => void }) {
  return (
    <ScrollRow className="pf-bar" role="group" aria-label="Portfolios">
      <span className="small muted pf-label">Portfolios:</span>
      {[{ id: 'all', name: 'All' } as Portfolio, ...portfolioList(data.settings)].map((p) => (
        <span key={p.id} className={`chip pf-chip ${cur === p.id ? 'on' : ''}`}>
          <button className="pf-pick" onClick={() => onPick(p.id)} aria-pressed={cur === p.id}><Dot c={p.color} />{p.name}</button>
          {onEdit && cur === p.id && p.id !== 'all' && <button className="pf-edit" aria-label={`Edit portfolio ${p.name}`} title="Rename, colour, choose accounts" onClick={() => onEdit(p.id)}><Pencil size={12} /></button>}
        </span>))}
      {onEdit && <button className="chip pf-new" onClick={() => onEdit('')}>+ New<span className="hide-m"> portfolio</span></button>}
    </ScrollRow>
  );
}
