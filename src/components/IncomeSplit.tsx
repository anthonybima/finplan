import { Table } from './layout';
import { useEffect, useMemo, useState } from 'react';
import type { Allocation, AppData, IncomeShare } from '../lib/types';
import type { ViewProps } from '../App';
import { accountsIn, portfolioList } from '../lib/portfolios';
import { allocationTotals, disperse, draftOk, editDraft, movable, ruleOk, undoDisperse } from '../lib/incomeSplit';
import { fmtDate, money, today } from '../lib/format';
import { Card, MoneyInput, toast } from './ui';
import { Dot } from './PortfolioBar';

/** Percentage input that lets you type "7." on the way to 7.5. */
function Pct({ value, onChange, label }: { value: number; onChange: (n: number) => void; label: string }) {
  const [t, setT] = useState(String(value));
  useEffect(() => { if (Number(t) !== value) setT(String(value)); }, [value]);
  return <input className="input is-pct" inputMode="decimal" aria-label={label} value={t} onChange={(e) => { const v = e.target.value.replace(',', '.'); if (/^\d*\.?\d*$/.test(v)) { setT(v); onChange(Number(v) || 0); } }} />;
}

/** Portfolio → Income split: the rule (% per portfolio and destination account), drafts to review, and what has been dispersed. */
export function IncomeSplit({ data, update }: { data: AppData; update: ViewProps['update'] }) {
  const pfs = portfolioList(data.settings), rule = data.settings.incomeSplit, name = (id: string) => pfs.find((p) => p.id === id)?.name || id;
  const acct = (id?: string) => data.accounts.find((a) => a.id === id)?.name;
  const [edits, setEdits] = useState<IncomeShare[]>(rule || []);
  const rows = pfs.map((p, i): IncomeShare => edits.find((r) => r.portfolio === p.id) || { portfolio: p.id, pct: rule || i ? 0 : 100 });
  const set = (id: string, v: Partial<IncomeShare>) => setEdits(rows.map((r) => (r.portfolio === id ? { ...r, ...v } : r)));
  const total = rows.reduce((s, r) => s + r.pct, 0), valid = ruleOk(rows);
  const save = () => {
    update((d) => ({ ...d, settings: { ...d.settings, incomeSplit: rows.filter((r) => r.pct > 0).map(({ account, ...r }) => (account ? { ...r, account } : r)), incomeSplitSince: d.settings.incomeSplitSince || today() } }));
    toast('Income split saved: new income gets a draft');
  };
  const off = () => { update((d) => { const { incomeSplit: _a, incomeSplitSince: _b, ...settings } = d.settings; return { ...d, settings }; }); setEdits([]); toast('Income split turned off'); };

  const all = data.allocations || [], drafts = all.filter((a) => a.status === 'draft').sort((a, b) => b.date.localeCompare(a.date));
  const done = all.filter((a) => a.status === 'dispersed').sort((a, b) => (b.dispersedAt || '').localeCompare(a.dispersedAt || ''));
  const [move, setMove] = useState(false);
  const totals = useMemo(() => allocationTotals(data), [data.allocations, data.settings.portfolios]);
  const ready = drafts.filter(draftOk);
  const run = (list: Allocation[]) => { update((d) => list.reduce((x, a) => disperse(x, a.id, { moveBalances: move }), d)); toast(`${list.length} marked dispersed${move ? ' · balances moved' : ''}`); };

  return (
    <Card title="Income split" action={<span className="small muted">{rule && data.settings.incomeSplitSince ? `applies to income from ${fmtDate(data.settings.incomeSplitSince)}` : 'not set up yet'}</span>}>
      <div className="small muted">Share every income across your portfolios. Each new income gets a <b>draft</b> you can adjust; mark it <b>dispersed</b> once the money is where it belongs.</div>
      <div className="mt-s">
        {rows.map((r) => (
          <div key={r.portfolio} className="is-row">
            <span className="row" style={{ gap: 6 }}><Dot c={pfs.find((p) => p.id === r.portfolio)?.color} /><b>{name(r.portfolio)}</b></span>
            <span className="row" style={{ gap: 4 }}><Pct value={r.pct} label={`Share of ${name(r.portfolio)} (%)`} onChange={(pct) => set(r.portfolio, { pct })} /><span className="small muted">%</span></span>
            <select className="input" aria-label={`Destination account for ${name(r.portfolio)}`} value={r.account || ''} onChange={(e) => set(r.portfolio, { account: e.target.value || undefined })}>
              <option value="">No destination account</option>
              {accountsIn(data, r.portfolio).filter(movable).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </div>))}
        <div className="row between mt-s">
          <span className={`pill ${valid ? 'good' : 'warn'}`} aria-live="polite">Total {+total.toFixed(2)}% {valid ? '' : '· must be 100%'}</span>
          <span className="row" style={{ gap: 6 }}>{rule && <button className="btn sm" onClick={off}>Turn off</button>}<button className="btn sm primary" disabled={!valid} onClick={save}>Save split</button></span>
        </div>
      </div>

      <div className="is-sep" />
      <h3 style={{ margin: '0 0 6px' }}>This month</h3>
      <div className="scroll-x"><Table>
        <thead><tr><th>Portfolio</th><th className="r">Draft</th><th className="r">Dispersed</th></tr></thead>
        <tbody>{totals.map((t) => <tr key={t.id}><td><Dot c={t.color} /> {t.name}</td><td className="r">{money(t.draft)}</td><td className="r">{money(t.dispersed)}</td></tr>)}</tbody>
      </Table></div>

      <div className="is-sep" />
      <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
        <h3 style={{ margin: 0 }}>Drafts ({drafts.length})</h3>
        {drafts.length > 1 && <button className="btn sm" disabled={!ready.length} onClick={() => run(ready)}>Mark all dispersed</button>}
      </div>
      {drafts.length > 0 && <label className="small is-check"><input type="checkbox" checked={move} onChange={(e) => setMove(e.target.checked)} /> Also move the money between accounts (adds transfer transactions and updates balances)</label>}
      {drafts.map((a) => (
        <div key={a.id} className="is-draft">
          <div className="row between"><b>{money(a.amount)}</b><span className="small muted">{fmtDate(a.date)} · {acct(a.source) || 'no account'}</span></div>
          {a.splits.map((s, i) => (
            <div key={s.portfolio} className="is-row">
              <span className="row" style={{ gap: 6 }}><Dot c={pfs.find((p) => p.id === s.portfolio)?.color} />{name(s.portfolio)}</span>
              <span className="row" style={{ gap: 4 }}><Pct value={s.pct} label={`${name(s.portfolio)} share of ${money(a.amount)} (%)`} onChange={(v) => update((d) => editDraft(d, a.id, i, { pct: v }))} /><span className="small muted">%</span></span>
              <div aria-label={`${name(s.portfolio)} amount of ${money(a.amount)}`}><MoneyInput value={s.amount} onChange={(v) => update((d) => editDraft(d, a.id, i, { amount: v }))} /></div>
              {s.account && s.account !== a.source && <span className="small muted is-dest">→ {acct(s.account) || 'account removed'}</span>}
            </div>))}
          <div className="row between mt-s">
            {draftOk(a) ? <span className="small muted">{a.splits.length} portfolios</span> : <span className="pill warn">Amounts must add up to {money(a.amount)} and 100%</span>}
            <button className="btn sm primary" disabled={!draftOk(a)} onClick={() => run([a])}>Mark dispersed</button>
          </div>
        </div>))}
      {!drafts.length && <div className="small muted mt-s">{rule ? 'No drafts. Add an income transaction and its split appears here.' : 'Save a split above to start.'}</div>}

      {done.length > 0 && <>
        <div className="is-sep" />
        <h3 style={{ margin: '0 0 6px' }}>Dispersed ({done.length})</h3>
        {done.slice(0, 20).map((a) => (
          <div key={a.id} className="item">
            <div className="grow"><div className="title">{money(a.amount)} <span className="small muted">income of {fmtDate(a.date)}</span></div>
              <div className="small muted">Dispersed {a.dispersedAt ? fmtDate(a.dispersedAt) : ''} · {a.splits.map((s) => `${name(s.portfolio)} ${money(s.amount, true)}`).join(' · ')}{a.moves?.length ? ` · ${a.moves.length} transfer${a.moves.length === 1 ? '' : 's'}` : ''}</div></div>
            <button className="btn sm" onClick={() => { update((d) => undoDisperse(d, a.id)); toast(a.moves?.length ? 'Undone: transfers removed, balances restored' : 'Undone: back to draft'); }}>Undo</button>
          </div>))}
      </>}
    </Card>
  );
}
