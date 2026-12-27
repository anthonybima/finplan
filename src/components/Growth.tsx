import { Table } from './layout';
import { useMemo } from 'react';
import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { Account, AppData } from '../lib/types';
import { accountChange, changeSinceLastUpload, deltaText, deltaTone, monthOverMonth, thisMonth, uploadList } from '../lib/growth';
import { fmtDate, money, monthLabel } from '../lib/format';
import { Card } from './ui';

export const signedMoney = (n: number) => `${n >= 0 ? '+' : '−'}${money(Math.abs(n))}`;

/** "▲ +2.4% since last update (12 Dec)" and "This month ▲ +1.1%": balance change of what `data` holds (already narrowed to a portfolio / owner). Rp amounts in the tooltips. */
export function GrowthBadges({ data }: { data: AppData }) {
  const last = useMemo(() => changeSinceLastUpload(data), [data]), mo = useMemo(() => thisMonth(data), [data]);
  if (!last && !mo) return null;
  return (
    <span className="w-growth" onClick={(e) => e.stopPropagation()}>
      {last && <span className={`growth-badge ${deltaTone(last.pct)}`} title={`${signedMoney(last.abs)} from ${fmtDate(last.from)} to ${fmtDate(last.to)} (balance change, deposits and withdrawals included)`}>{last.pct == null ? signedMoney(last.abs) : deltaText(last.pct)} since last update ({fmtDate(last.from)})</span>}
      {mo && <span className={`growth-badge ${deltaTone(mo.pct)}`} title={`${signedMoney(mo.abs!)} against the end of the previous month`}>This month {mo.pct == null ? signedMoney(mo.abs!) : deltaText(mo.pct)}</span>}
    </span>
  );
}

/** Small ▲/▼ % since this account's previous update (debts: more owed shows red). */
export function AcctDelta({ a }: { a: Account }) {
  const c = useMemo(() => accountChange(a).last, [a.history]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!c || c.pct == null || a.needsBalance) return null;
  return <span className={`gd ${deltaTone(c.pct, a.kind === 'debt')}`} title={`${signedMoney(c.abs)} since ${fmtDate(c.from)}`}>{deltaText(c.pct)}</span>;
}

/** Growth tab: month-end totals of the last 12 months with change %, and every upload. */
export function GrowthCard({ data }: { data: AppData }) {
  const rows = useMemo(() => monthOverMonth(data, 'all', undefined, 12), [data]);
  const ups = useMemo(() => uploadList(data).slice(0, 24), [data]);
  if (!rows.length) return <Card title="Growth"><div className="empty small">No history yet. Every balance you save is recorded; the first changes show up after your next update.</div></Card>;
  const chart = rows.map((r) => ({ m: monthLabel(r.month), value: r.value, label: r.pct == null ? '' : deltaText(r.pct) }));
  return (
    <>
      <Card title="Growth by month" action={<span className="small muted">month-end total · balance change, not return</span>}>
        <div style={{ height: 240 }} data-testid="growth-chart">
          <ResponsiveContainer>
            <BarChart data={chart} margin={{ top: 18 }}>
              <CartesianGrid vertical={false} stroke="var(--line)" />
              <XAxis dataKey="m" tickLine={false} axisLine={false} fontSize={12} />
              <YAxis tickFormatter={(v) => money(v, true)} width={70} tickLine={false} axisLine={false} fontSize={11} />
              <Tooltip formatter={(v) => money(Number(v))} />
              <Bar dataKey="value" name="Total" fill="var(--brand)" radius={[4, 4, 0, 0]}><LabelList dataKey="label" position="top" fontSize={10} /></Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
        <div className="scroll-x mt-s"><Table data-testid="growth-months">
          <thead><tr><th>Month</th><th className="r">Value</th><th className="r">Change Rp</th><th className="r">Change %</th></tr></thead>
          <tbody>{[...rows].reverse().map((r) => (
            <tr key={r.month}><td>{monthLabel(r.month)}</td><td className="r">{money(r.value)}</td>
              <td className={`r ${r.abs == null ? '' : r.abs >= 0 ? 'pos' : 'neg'}`}>{r.abs == null ? '—' : signedMoney(r.abs)}</td>
              <td className={`r ${deltaTone(r.pct)}`}>{r.pct == null ? '—' : deltaText(r.pct)}</td></tr>))}</tbody>
        </Table></div>
      </Card>
      <Card title="Every update" className="mt" action={<span className="small muted">change since the update before</span>}>
        <div className="scroll-x"><Table data-testid="growth-uploads">
          <thead><tr><th>Date</th><th>Source</th><th className="r">Value</th><th className="r">Change Rp</th><th className="r">Change %</th></tr></thead>
          <tbody>{ups.map((u) => (
            <tr key={u.date}><td>{fmtDate(u.date)}</td><td className="small muted">{u.source || '—'}</td><td className="r">{money(u.value)}</td>
              <td className={`r ${u.abs == null ? '' : u.abs >= 0 ? 'pos' : 'neg'}`}>{u.abs == null ? '—' : signedMoney(u.abs)}</td>
              <td className={`r ${deltaTone(u.pct)}`}>{u.pct == null ? '—' : deltaText(u.pct)}</td></tr>))}</tbody>
        </Table></div>
        <div className="small muted mt-s">Changes include deposits and withdrawals, so they are not investment returns. Foreign-currency accounts move with the exchange rate.</div>
      </Card>
    </>
  );
}
