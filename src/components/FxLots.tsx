/**
 * "Transactions (valas)" of a foreign-currency account, inside the account modal. It edits the modal's draft: nothing is stored until Save.
 * Adding can move the balance with it; editing or deleting a transaction only recomputes the average rate.
 */
import { useState } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import type { Account, FxLot, Settings } from '../lib/types';
import { fmtFx, fmtRate, rateOf } from '../lib/fx';
import { byDate, LOT_LABEL, lotDelta, lotsSummary, mismatch, openingLot, r4 } from '../lib/fxLots';
import { fmtDate, money, parseAmount, today } from '../lib/format';
import { uid } from '../lib/store';
import { Field, MoneyInput } from './ui';
import { Table } from './layout';

type Draft = Omit<FxLot, 'id' | 'rate'> & { id?: string; rate: string; move: boolean };
const signedIdr = (n: number) => `${n < 0 ? '−' : '+'}${money(Math.abs(n), true)}`;
const tone = (n: number) => (n > 0 ? 'pos' : n < 0 ? 'neg' : '');

export function FxLots({ account: a, settings, onChange }: { account: Account; settings: Settings; onChange: (p: { fxLots?: FxLot[]; fxBalance?: number }) => void }) {
  const [f, setF] = useState<Draft | null>(null);
  const lots = a.fxLots || [], sum = lotsSummary(lots), diff = mismatch(a), ccy = a.currency!;
  const market = Math.round(sum.units * rateOf(settings, ccy));
  const rateText = (r: number) => String(r4(r)).replace('.', ',');
  const open = (type: FxLot['type'], p: Partial<Draft> = {}) => setF({ type, date: today(), amount: 0, rate: rateText(rateOf(settings, ccy)), move: true, ...p });
  const rate = f ? parseAmount(f.rate) : 0;
  const ok = !!f && f.amount > 0 && rate > 0 && !!f.date;
  const submit = () => {
    if (!f || !ok) return;
    const { id, move, rate: _r, ...rest } = f;
    const lot: FxLot = { ...rest, id: id || uid(), rate, note: f.note?.trim() || undefined };
    if (id) onChange({ fxLots: lots.map((l) => (l.id === id ? lot : l)) });
    else {
      // the first record: what is already in the account becomes the opening lot
      const first = !lots.length && (a.fxBalance ?? 0) > 0 ? [openingLot(a, settings, uid())] : [];
      onChange({ fxLots: [...lots, ...first, lot], ...(move ? { fxBalance: Math.max(0, r4((a.fxBalance ?? 0) + lotDelta(lot))) } : {}) });
    }
    setF(null);
  };
  return (
    <section className="mt" data-testid="fx-lots">
      <h3 style={{ margin: '0 0 6px' }}>Transactions (valas)</h3>
      {lots.length > 0 && <>
        <div className="small" data-testid="fx-lots-summary">Units <b>{fmtFx(sum.units, ccy)}</b> · Kurs perolehan <b>{sum.avgRate ? `Rp ${fmtRate(sum.avgRate)}` : '—'}</b> (weighted) · Cost {money(sum.costIdr, true)} · Market {money(market, true)} · Unrealised <span className={tone(market - sum.costIdr)}>{signedIdr(market - sum.costIdr)}</span> · Realised <span className={tone(sum.realizedIdr)}>{signedIdr(sum.realizedIdr)}</span></div>
        {diff !== 0 && <div className="small warn-text mt-s" role="alert">The balance is {fmtFx(Math.abs(diff), ccy)} {diff > 0 ? 'more' : 'less'} than the transactions add up to. <button type="button" className="linklike" onClick={() => open(diff > 0 ? 'buy' : 'sell', { amount: Math.abs(diff), move: false })}>Add difference as {diff > 0 ? 'buy' : 'sell'}</button></div>}
        <div className="scroll-x mt-s"><Table primary={4}>
          <thead><tr><th>Date</th><th>Type</th><th className="r">Amount</th><th className="r">Rate (Rp)</th><th className="r">Rupiah</th><th>Note</th><th /></tr></thead>
          <tbody>{byDate(lots).map((l) => (
            <tr key={l.id}>
              <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(l.date)}</td>
              <td>{LOT_LABEL[l.type]}</td>
              <td className="r" style={{ whiteSpace: 'nowrap' }}>{l.type === 'sell' ? '−' : ''}{fmtFx(l.amount, ccy)}</td>
              <td className="r">{fmtRate(l.rate)}</td>
              <td className="r" style={{ whiteSpace: 'nowrap' }}>{money(Math.round(l.amount * l.rate))}</td>
              <td className="small">{l.note}</td>
              <td style={{ whiteSpace: 'nowrap' }}>
                <button type="button" className="btn ghost sm icon-only" aria-label={`Edit ${LOT_LABEL[l.type]} ${l.date}`} onClick={() => open(l.type, { ...l, rate: rateText(l.rate), move: false })}><Pencil size={13} /></button>
                <button type="button" className="btn ghost sm icon-only" aria-label={`Delete ${LOT_LABEL[l.type]} ${l.date}`} onClick={() => { const next = lots.filter((x) => x.id !== l.id); onChange({ fxLots: next.length ? next : undefined }); setF(null); }}><Trash2 size={13} /></button>
              </td>
            </tr>))}</tbody>
        </Table></div>
      </>}
      {f ? <div className="form mt-s">
        <Field label={`${f.id ? 'Edit' : 'New'}: type`}><select className="input" aria-label="Transaction type" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as FxLot['type'] })}>{Object.entries(LOT_LABEL).filter(([k]) => k !== 'opening' || f.type === 'opening').map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Date"><input className="input" type="date" aria-label="Transaction date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label={`Amount (${ccy})`}><MoneyInput currency={ccy} label="Transaction amount" autoFocus value={f.amount} onChange={(amount) => setF((y) => y && { ...y, amount })} />
          {f.type === 'sell' && !f.id && f.amount > sum.units && lots.length > 0 && <div className="small warn-text mt-xs">More than the transactions hold.</div>}</Field>
        <Field label={`Rate (Rp per ${ccy})`}><input className="input" inputMode="decimal" aria-label="Transaction rate" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} />{ok && <div className="small muted mt-xs">= {money(Math.round(f.amount * rate))}</div>}</Field>
        <Field label="Note" full><input className="input" aria-label="Transaction note" value={f.note ?? ''} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        {!f.id && <label className="small row full" style={{ gap: 6, alignItems: 'center' }}><input type="checkbox" checked={f.move} onChange={(e) => setF({ ...f, move: e.target.checked })} /> Also update balance</label>}
        <div className="row full" style={{ gap: 8 }}><button type="button" className="btn primary sm" disabled={!ok} onClick={submit}>{f.id ? 'Update' : 'Add'} transaction</button><button type="button" className="btn sm" onClick={() => setF(null)}>Cancel</button></div>
      </div>
        : <div className="row mt-s" style={{ gap: 6, flexWrap: 'wrap' }}>{(['buy', 'sell', 'interest'] as const).map((t) => <button key={t} type="button" className="btn sm" onClick={() => open(t)}>Add {t}</button>)}</div>}
      <div className="small muted mt-xs">Kurs perolehan is the weighted average of these transactions. Editing or deleting one does not change the balance. Press Save to keep the changes.</div>
    </section>
  );
}
