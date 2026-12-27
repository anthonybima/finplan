/** Portfolio → Versions: a read-only history of the portfolio per update and per month-end (lib/versions.ts). */
import { useMemo, useState } from 'react';
import type { AppData } from '../lib/types';
import { compareVersions, listVersions, portfolioAt, prevMonthEnd, type Status, type Version } from '../lib/versions';
import { deltaText, deltaTone, ratio } from '../lib/growth';
import { fmtDate, money, monthKey } from '../lib/format';
import { fmtFx, fmtRate } from '../lib/fx';
import { groupOf } from '../lib/institutions';
import { ownerOf } from '../lib/portfolios';
import { ASSUMPTIONS } from '../lib/risk';
import { comparisonSpec, pfNameOf, versionSpec } from '../lib/tableSpecs';
import { AcctNo, useRevealNumbers } from './AcctNo';
import { signedMoney } from './Growth';
import { Table } from './layout';
import { ExportMenu } from './SelectionBar';
import { Card, Seg, Stat } from './ui';

const BADGE: Record<Exclude<Status, 'same'>, string> = { added: 'pill good', removed: 'pill bad', changed: 'pill info' };
const tone = (n: number) => (n > 0 ? 'pos' : n < 0 ? 'neg' : '');
const pctText = (p: number | null) => (p == null ? '' : deltaText(p));

export function Versions({ data, pid, owner }: { data: AppData; pid: string; owner: string }) {
  const [mode, setMode] = useState<'all' | 'month'>('all');
  const [sync, setSync] = useState(false);
  const [picked, setPicked] = useState<string>();
  const [against, setAgainst] = useState('');
  const [reveal] = useRevealNumbers();
  const filters = useMemo(() => ({ portfolio: pid, owner: owner === 'all' ? undefined : owner }), [pid, owner]);
  const all = useMemo(() => listVersions(data, { ...filters, sync }), [data, filters, sync]);
  const list = mode === 'month' ? all.filter((v) => v.kind === 'month') : all;
  const sel = list.find((v) => v.id === picked) ?? list[0];
  const prev = all.find((v) => v.id === sel?.prevId);
  const other = all.find((v) => v.id === against && v.id !== sel?.id) ?? prev;
  const at = (date: string) => portfolioAt(data, date, filters);
  const cur = sel && at(sel.date);
  const sincePrev = cur && prev ? compareVersions(at(prev.date), cur) : null;
  const diff = cur && other ? compareVersions(at(other.date), cur) : null;
  const month = sel && at(prevMonthEnd(sel.date));
  const scope = `${pfNameOf(data, pid)}${owner === 'all' ? '' : ` · ${owner}`}`;
  const hasFx = !!cur?.accounts.some((x) => x.fx != null);
  const months = [...new Set(list.map((v) => monthKey(v.date)))];
  const names = (v: Version) => {
    const n = v.changedIds.map((id) => data.accounts.find((a) => a.id === id)?.name);
    return n.slice(0, 3).join(', ') + (n.length > 3 ? ` +${n.length - 3}` : '');
  };
  const breakdown: [string, Record<string, number>, (k: string) => string][] = cur ? [
    ['By portfolio', cur.byPortfolio, (k) => pfNameOf(data, k)],
    ['By owner', cur.byOwner, (k) => k],
    ['By asset class', cur.byClass, (k) => (k === 'debt' ? 'Debts' : ASSUMPTIONS[k as keyof typeof ASSUMPTIONS].label.split(' (')[0])],
  ] : [];
  const change = (label: string, from: number | undefined) => {
    const abs = from == null || !cur ? null : cur.net - from;
    return <Stat label={label} value={abs == null ? '—' : signedMoney(abs)} delta={abs == null ? 'nothing earlier' : pctText(ratio(abs, from!))} tone={abs ? (abs > 0 ? 'pos' : 'neg') : undefined} />;
  };

  return (
    <div data-testid="versions">
      <div className="small muted">Versions are rebuilt from each account's saved balances; non-balance edits (names, owners) aren't versioned; history starts from when an account was first recorded.</div>
      <div className="row mt-s" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <Seg value={mode} onChange={setMode} options={[{ v: 'all', l: 'All changes' }, { v: 'month', l: 'Month-ends only' }]} />
        <label className="small row" style={{ gap: 6, alignItems: 'center' }}><input type="checkbox" checked={sync} onChange={(e) => setSync(e.target.checked)} /> Include auto-sync days</label>
      </div>
      {!sel || !cur ? <Card className="mt-s"><div className="empty small">{mode === 'month' ? 'No finished month yet. Month-end versions appear once a month is over.' : 'No versions yet. Every balance you save is recorded.'}</div></Card> : (
        <div className="ver mt-s">
          <Card><div className="ver-list" data-testid="version-list">
            {months.map((m) => <div key={m}>
              <div className="ver-month">{fmtDate(`${m}-01`).replace(/^\d+\s/, '')}</div>
              {list.filter((v) => monthKey(v.date) === m).map((v) => (
                <button key={v.id} data-id={v.id} className={`ver-item ${v.id === sel.id ? 'on' : ''}`} aria-pressed={v.id === sel.id} onClick={() => setPicked(v.id)}>
                  <b>{v.label}</b><b className="r">{money(v.net, true)}</b>
                  <span>{v.kind === 'month' ? <span className="pill">month-end</span> : v.sources.map((s) => <span key={s} className="pill">{s}</span>)}</span>
                  <span className={`r small ${deltaTone(v.pctVsPrev)}`}>{pctText(v.pctVsPrev)}</span>
                  {v.kind === 'change' && <span className="small muted">{names(v)}</span>}
                </button>))}
            </div>)}
          </div></Card>
          <div style={{ minWidth: 0 }}>
            <div className="card-head"><h2 data-testid="version-title">As of {sel.label}</h2><ExportMenu build={() => versionSpec(data, cur, sel.label, scope)} /></div>
            <div className="grid g3" data-testid="version-tiles">
              <Stat label="Net worth" value={money(cur.net, true)} full={money(cur.net)} />
              <Stat label="Assets" value={money(cur.assets, true)} full={money(cur.assets)} />
              <Stat label="Debt" value={money(cur.debt, true)} full={money(cur.debt)} />
              {change('vs previous version', prev?.net)}
              {change('vs previous month-end', month?.accounts.length ? month.net : undefined)}
            </div>
            <Card title="Accounts" className="mt-s">
              <div className="scroll-x"><Table primary={hasFx ? 4 : 3} data-testid="version-accounts">
                <thead><tr><th>Account</th><th>Group / bank</th><th>Owner</th>{hasFx && <th className="r">Currency units</th>}<th className="r">Value</th><th className="r">Change</th></tr></thead>
                <tbody>{cur.accounts.map(({ account: a, value, fx, rate }) => {
                  const r = sincePrev?.rows.find((x) => x.account.id === a.id);
                  return (
                    <tr key={a.id}>
                      <td>{a.name} <AcctNo a={a} reveal={reveal} /></td><td>{groupOf(a) === 'Other' ? '—' : groupOf(a)}</td><td>{ownerOf(a, data.settings)}</td>
                      {hasFx && <td className="r">{fx == null ? '—' : <>{fmtFx(fx, a.currency)}{rate ? <span className="small muted"> @ {fmtRate(rate)}</span> : null}</>}</td>}
                      <td className={`r ${value < 0 ? 'neg' : ''}`}>{money(value)}</td>
                      <td className={`r ${tone(r?.abs ?? 0)}`}>{!r ? '—' : r.status === 'added' ? <span className={BADGE.added}>added</span> : r.abs ? `${signedMoney(r.abs)} ${pctText(r.pct)}` : '—'}</td>
                    </tr>);
                })}</tbody>
              </Table></div>
            </Card>
            <Card title="Totals" className="mt-s">
              <div className="ver-totals">{breakdown.map(([title, m, name]) => (
                <div key={title}><div className="small muted">{title}</div>
                  {Object.entries(m).map(([k, v]) => <div key={k} className="row between small" style={{ gap: 8 }}><span>{name(k)}</span><b className={v < 0 ? 'neg' : ''}>{money(v)}</b></div>)}
                </div>))}</div>
            </Card>
            <Card title="Compare" className="mt-s" action={diff && other && <ExportMenu label="Export comparison" build={() => comparisonSpec(diff, other.label, sel.label, scope)} />}>
              <label className="small row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>Compare with…
                <select className="input" style={{ width: 'auto', maxWidth: '100%' }} aria-label="Compare with" value={against} onChange={(e) => setAgainst(e.target.value)}>
                  <option value="">Previous version{prev ? ` (${prev.label})` : ''}</option>
                  {all.filter((v) => v.id !== sel.id).map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
                </select>
              </label>
              {!diff || !other ? <div className="empty small">This is the first version: nothing to compare with.</div> : <div className="scroll-x mt-s"><Table primary={3} data-testid="version-diff">
                <thead><tr><th>Account</th><th className="r">{other.label}</th><th className="r">{sel.label}</th><th className="r">Change Rp</th><th className="r">Change %</th></tr></thead>
                <tbody>
                  {diff.rows.map((r) => (
                    <tr key={r.account.id}>
                      <td>{r.account.name}{r.status !== 'same' && <> <span className={BADGE[r.status]}>{r.status}</span></>}</td>
                      <td className="r">{r.before == null ? '—' : money(r.before)}</td><td className="r">{r.after == null ? '—' : money(r.after)}</td>
                      <td className={`r ${tone(r.abs)}`}>{r.abs ? signedMoney(r.abs) : '—'}</td><td className={`r ${deltaTone(r.pct)}`}>{pctText(r.pct) || '—'}</td>
                    </tr>))}
                  <tr><td><b>Total</b></td><td className="r"><b>{money(diff.before)}</b></td><td className="r"><b>{money(diff.after)}</b></td>
                    <td className={`r ${tone(diff.abs)}`}><b>{signedMoney(diff.abs)}</b></td><td className={`r ${deltaTone(diff.pct)}`}>{pctText(diff.pct) || '—'}</td></tr>
                </tbody>
              </Table></div>}
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
