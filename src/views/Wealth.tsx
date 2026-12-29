import { AcctNo, useRevealNumbers } from '../components/AcctNo';
import { CountUp, Empty, PageHeader, ScrollRow, Table, useSwipe } from '../components/layout';
import { setCrumb } from '../lib/layout';
import { AllocationCard } from '../components/Allocation';
import { SptCard, SptCodeSelect } from '../components/Spt';
import { useEffect, useMemo, useState } from 'react';
import { HandCoins, Plus, Trash2, Copy, Upload, FolderTree, Pencil, Search, Eye, EyeOff, Landmark, Smartphone, Banknote, TrendingUp, Home, CreditCard, CalendarDays, ChevronRight, FileText, Link2, List, LayoutGrid, Rows3 } from 'lucide-react';
import type { ViewProps } from '../App';
import type { Account, AccountKind, AssetClass, Holding } from '../lib/types';
import { balances, isLiquid } from '../lib/analytics';
import { ASSUMPTIONS, INVESTABLE, classOf, netOfTax } from '../lib/risk';
import { LoansCard } from '../components/Loans';
import { directionOf, isLoan, loanDraft, loanName, syncLoan, type Direction } from '../lib/loans';
import { useIntent } from '../lib/intent';
import { KIND_LABEL } from '../lib/accountKinds';
import { WEALTH_TABS } from '../lib/pages';
import { AcctDelta, GrowthBadges, GrowthCard } from '../components/Growth';
import { Versions } from '../components/Versions';
import { accountChange, deltaText, deltaTone } from '../lib/growth';
import { duplicateOf } from '../lib/history';

/** " (net 3.2% after 20% tax)" for time deposits: Indonesian final tax on deposit interest. */
const netNote = (a: Account) => classOf(a) === 'deposit' && a.interestRate ? ` (net ${+netOfTax(a.interestRate).toFixed(2)}% after 20% tax)` : '';
import { fmtDate, money, today } from '../lib/format';
import { uid } from '../lib/store';
import { Card, Field, Modal, MoneyInput, Seg, Stat, toast } from '../components/ui';
import { ageLabel, normYear, wealthByYear } from '../lib/wealthYears';
import { costIDR, editSynced, KEEP_ON_SYNC, SOURCE_LABEL, syncAccounts, valueIDR } from '../lib/holdings';
import { detectInstitution, groupOf, knownGroups } from '../lib/institutions';
import { cleanNo, fmtNo, refOf, showNo } from '../lib/accountNo';
import BulkEditAccounts from '../components/BulkEditAccounts';
import { Dot, PortfolioBar, usePortfolio } from '../components/PortfolioBar';
import { IncomeSplit } from '../components/IncomeSplit';
import { ProjectionCard } from '../components/Projection';
import { DemoBanner } from '../components/DemoBanner';
import { InsuranceSection } from '../components/Insurance';
import { bondInfo, maturityLabel } from '../lib/bonds';
import { fmtTenor, parseTenor } from '../lib/tenor';
import { fxGain, idrValue, valuationRate, ccyInfo, CURRENCIES, exposure, fetchRates, fmtFx, fmtRate, isFx, parseFxAmount, rateInfo, rateOf, usdOf, usedCurrencies, withRate } from '../lib/fx';
import { fxSummary, withFxCost, historyRate, needsCostRate } from '../lib/fxCost';
import { FxLots } from '../components/FxLots';
import { FxValuationToggle } from '../components/FxValuation';
/** Small tag with the account holder's name (only when set). */
const OwnerTag = ({ a }: { a: Account }) => (a.owner ? <> <span className="ccy-tag" title="Pemilik rekening">{a.owner}</span></> : null);
const Ccy = ({ a }: { a: Account }) => <span className={`ccy-tag ${isFx(a) ? 'fx' : ''}`}>{a.currency || 'IDR'}</span>;

/** "+Rp 525.000" (FX gain / loss). */
const gainText = (n: number) => `${n < 0 ? '−' : '+'}${money(Math.abs(n))}`;
const gainTone = (n: number) => (n > 0 ? 'pos' : n < 0 ? 'neg' : '');
/** Under a foreign-currency amount: "avg Rp 16.250 (manual) · live Rp 16.500 · +Rp 525.000 (+1.5%)". */
function FxLine({ a, s }: { a: Account; s: ViewProps['data']['settings'] }) {
  if (!isFx(a) || a.needsBalance) return null;
  const g = fxGain(a, s);
  return <span className="small muted" data-testid="fx-line" style={{ display: 'block', whiteSpace: 'normal' }}>{a.avgRate ? `avg Rp ${fmtRate(a.avgRate)}${a.fxLots?.length ? ' (from transactions)' : a.avgRateAuto === false ? ' (manual)' : ''} · ` : ''}live Rp {fmtRate(rateOf(s, a.currency))}{g && <span className={gainTone(g.abs)}> · {gainText(g.abs)} ({g.pct < 0 ? '−' : '+'}{Math.abs(g.pct * 100).toFixed(1)}%)</span>}</span>;
}

/** Balance as the bank shows it: "US$ 12,500.00 ≈ Rp 206 jt" for foreign-currency accounts. */
function Bal({ a, s, block }: { a: Account; s: ViewProps['data']['settings']; block?: boolean }) {
  if (a.needsBalance) return <NoBal />;
  const sign = a.kind === 'debt' ? '−' : '';
  if (!isFx(a)) return <>{sign}{money(a.balance)}</>;
  return <span title={`${a.currency}/IDR rate used for net worth`}>{sign}{fmtFx(a.fxBalance ?? 0, a.currency)}{block ? <br /> : ' '}<span className="small muted">≈ {sign}{money(a.balance)}</span><FxLine a={a} s={s} /></span>;
}

/** Wealth by currency, with the total in rupiah and US dollars. */
function CurrencyCard({ data, update }: { data: ViewProps['data']; update: ViewProps['update'] }) {
  const rows = useMemo(() => exposure(data, valueIDR), [data]);
  if (!rows.length) return null;
  const net = rows.reduce((s, r) => s + r.netIdr, 0), fx = fxSummary(data);
  return (
    <Card title="Portfolio by currency" className="mt" action={<span className="row" style={{ gap: 10, alignItems: 'center' }}><span className="small"><b>{money(net)}</b> · ≈ <b>{usdOf(data.settings, net)}</b></span><ExportMenu build={() => currencySpec(data)} /></span>}>
      <div className="scroll-x"><Table primary={2}>
        <thead><tr><th>Currency</th><th className="r">Amount</th><th className="r">In rupiah</th><th className="r">In US$</th><th className="r hide-m">Share of assets</th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.code}>
            <td><span className={`ccy-tag ${r.code !== 'IDR' ? 'fx' : ''}`}>{r.code}</span> <span className="small muted">{ccyInfo(r.code)?.label || ''} · {r.count}</span></td>
            <td className="r" style={{ whiteSpace: 'nowrap' }}>{r.code === 'IDR' ? '—' : fmtFx(r.native, r.code)}</td>
            <td className={`r ${r.netIdr < 0 ? 'neg' : ''}`} style={{ whiteSpace: 'nowrap' }}>{money(r.netIdr)}</td>
            <td className="r" style={{ whiteSpace: 'nowrap' }}>{usdOf(data.settings, r.netIdr)}</td>
            <td className="r small hide-m">{Math.round(r.share * 100)}%</td>
          </tr>))}</tbody>
      </Table></div>
      {fx.length > 0 && <div className="mt">
        <FxValuationToggle data={data} update={update} />
        <div className="scroll-x mt-s"><Table primary={2} data-testid="fx-summary">
          <thead><tr><th>Currency</th><th className="r">Units</th><th className="r">Average rate</th><th className="r">Live rate</th><th className="r">Rp at average</th><th className="r">Rp at live</th><th className="r">Unrealised FX gain</th></tr></thead>
          <tbody>{fx.map((r) => (
            <tr key={r.code}>
              <td><span className="ccy-tag fx">{r.code}</span></td>
              <td className="r" style={{ whiteSpace: 'nowrap' }}>{fmtFx(r.units, r.code)}</td>
              <td className="r" style={{ whiteSpace: 'nowrap' }}>{r.avgRate ? `Rp ${fmtRate(r.avgRate)}` : '—'}</td>
              <td className="r" style={{ whiteSpace: 'nowrap' }}>Rp {fmtRate(r.liveRate)}</td>
              <td className="r" style={{ whiteSpace: 'nowrap' }}>{money(r.atAvg)}</td>
              <td className="r" style={{ whiteSpace: 'nowrap' }}>{money(r.atLive)}</td>
              <td className={`r ${gainTone(r.gain)}`} style={{ whiteSpace: 'nowrap' }}>{gainText(r.gain)}</td>
            </tr>))}</tbody>
        </Table></div>
      </div>}
      <div className="small muted mt-s">Includes app positions in their own currency (US stocks in USD). US$ at USD/IDR {fmtRate(rateOf(data.settings, 'USD'))}.</div>
    </Card>
  );
}

/** Exchange rates used for foreign-currency accounts: live where reachable, or typed in. */
function RatesCard({ data, update }: { data: ViewProps['data']; update: ViewProps['update'] }) {
  const used = usedCurrencies(data);
  const [busy, setBusy] = useState(false);
  if (!used.length) return null;
  const refresh = async () => {
    setBusy(true);
    const r = await fetchRates(used);
    const got = Object.keys(r);
    if (got.length) update((d) => { let st = d.settings; for (const c of got) st = withRate(st, c, r[c], 'live'); return { ...d, settings: st }; });
    toast(got.length ? `Rates updated: ${got.map((c) => `${c} ${fmtRate(r[c])}`).join(' · ')}` : 'Live rates are not reachable here (e.g. inside Claude). Type the rate from your bank app.');
    setBusy(false);
  };
  return (
    <Card title="Exchange rates" className="mt" action={<span className="row" style={{ gap: 6 }}><ExportMenu build={() => ratesSpec(data)} /><button className="btn sm" disabled={busy} onClick={refresh}>{busy ? 'Updating…' : 'Update rates'}</button></span>}>
      <div className="small muted" style={{ marginTop: -6, marginBottom: 8 }}>Foreign-currency accounts are counted in rupiah at these rates. Type your bank's rate to override.</div>
      <div className="rates-row">
        {used.map((c) => { const ri = rateInfo(data.settings, c); const n = data.accounts.filter((a) => a.currency === c);
          return (
            <label key={c} className="rate-box">
              <span className="small"><b>{c}/IDR</b> · {n.length} account{n.length === 1 ? '' : 's'}</span>
              <input className="input" inputMode="decimal" aria-label={`${c}/IDR rate`} key={ri.rate} defaultValue={String(ri.rate)} onBlur={(e) => { const v = Number(e.target.value.replace(/\./g, '').replace(',', '.')); if (v > 0 && v !== ri.rate) { update((d) => ({ ...d, settings: withRate(d.settings, c, v, 'manual') })); toast(`${c}/IDR set to ${fmtRate(v)}`); } }} />
              <span className={`small ${ri.src === 'default' ? 'warn-text' : 'muted'}`}>{ri.src === 'default' ? 'approximate: update or type it' : `${ri.src === 'live' ? 'live' : 'typed'}${ri.at ? ' · ' + fmtDate(ri.at.slice(0, 10)) : ''}`}</span>
            </label>); })}
      </div>
    </Card>
  );
}
import { Table2 } from 'lucide-react';
import { useSelection } from '../lib/useSelection';
import { inSpt, withSptInclude } from '../lib/sptCodes';
import { exportActions, ExportMenu, PickModal, SelBox, SelectionBar, SelHead, SelScope, TableTools, type BarAction } from '../components/SelectionBar';
import { accountsSpec, currencySpec, holdingsSpec, ratesSpec, yearSpec } from '../lib/tableSpecs';
import StatementImport from '../components/StatementImport';
import { MAIN, ownerData, mainOwner, ownerList, portfolioData, portfolioList, portfolioOf, portfolioTotals, withPortfolio, assignPortfolio, savePortfolio, deletePortfolio, type Portfolio } from '../lib/portfolios';
export { groupOf };
const signed = (a: Account) => (a.kind === 'debt' ? -a.balance : a.balance);
export function groupAccounts(accts: Account[]) {
  const m = new Map<string, Account[]>();
  for (const a of accts) { const g = groupOf(a); m.set(g, [...(m.get(g) || []), a]); }
  return [...m.entries()].map(([name, list]) => ({ name, list: list.sort((a, z) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(z.kind) || z.balance - a.balance), total: list.reduce((s, a) => s + signed(a), 0) }))
    .sort((a, z) => (a.name === 'Other' ? 1 : z.name === 'Other' ? -1 : z.total - a.total || a.name.localeCompare(z.name)));
}
type GroupBy = 'type' | 'bank' | 'currency';
type Section = { name: string; list: Account[]; total: number; code?: string; native?: number };
/** Accounts grouped by type, bank / app or currency, each group with its net rupiah total. */
function sectionsOf(by: GroupBy, accts: Account[]): Section[] {
  if (by === 'bank') return groupAccounts(accts);
  if (by === 'currency') return groupByCurrency(accts);
  return KIND_ORDER.map((k) => { const list = accts.filter((a) => a.kind === k).sort((a, z) => z.balance - a.balance); return { name: KIND_LABEL[k], list, total: list.reduce((s, a) => s + signed(a), 0) }; }).filter((g) => g.list.length);
}
const isEmptyAcct = (a: Account) => !!a.needsBalance || (!a.balance && !(a.fxBalance ?? 0));

/** Compact list: one line per group (tap to open), one line per account. Fits a phone screen. */
function CompactList({ data, by, reveal, onOpen, missing, onEnter }: { data: ViewProps['data']; by: GroupBy; reveal: boolean; onOpen: (a: Account) => void; missing: number; onEnter: () => void }) {
  const [hideEmpty, setHideEmpty] = useState(true);
  const filled = hideEmpty ? data.accounts.filter((a) => !isEmptyAcct(a)) : data.accounts;
  const empty = hideEmpty ? data.accounts.filter(isEmptyAcct) : [];
  const secs = useMemo(() => sectionsOf(by, filled), [by, filled]);
  const [openSet, setOpen] = useState<Set<string>>(() => new Set());
  const all = [...secs.map((g) => g.name), ...(empty.length ? ['__empty'] : [])];
  const toggle = (n: string) => setOpen((o) => { const x = new Set(o); if (x.has(n)) x.delete(n); else x.add(n); return x; });
  const Row = ({ a }: { a: Account }) => (
    <button className="cl-acct" onClick={() => onOpen(a)}>
      <span className="cl-name">{a.name}{isFx(a) && <> <span className="ccy-tag fx">{a.currency}</span></>}<OwnerTag a={a} /><span className="cl-sub">{[by !== 'bank' && groupOf(a) !== 'Other' && groupOf(a) !== a.name ? groupOf(a) : '', by !== 'type' ? KIND_LABEL[a.kind] : '', showNo(a, reveal), a.interestRate ? `${a.interestRate}%` : '', a.tenorMonths ? fmtTenor(a.tenorMonths) : '', a.maturity ? maturityLabel(a.maturity).split(' · ')[0] : ''].filter(Boolean).join(' · ')}</span><FxLine a={a} s={data.settings} /></span>
      <span className={`cl-amt ${a.kind === 'debt' ? 'neg' : ''}`}>{a.needsBalance ? <span className="muted small">not entered</span> : isFx(a) ? <>{a.kind === 'debt' ? '−' : ''}{fmtFx(a.fxBalance ?? 0, a.currency)}<span className="cl-sub r">≈ {money(a.balance, true)}</span></> : <>{a.kind === 'debt' ? '−' : ''}{money(a.balance, true)}</>}<AcctDelta a={a} /></span>
    </button>
  );
  return (
    <div className="card mt cl">
      <div className="cl-tools">
        <label className="small row" style={{ gap: 6, alignItems: 'center', whiteSpace: 'nowrap' }}><input type="checkbox" checked={hideEmpty} onChange={(e) => setHideEmpty(e.target.checked)} /> Hide empty</label>
        <span className="grow" />
        {missing > 0 && <button className="btn sm warn-btn" onClick={onEnter} title="Accounts without a balance">Enter {missing} balance{missing === 1 ? '' : 's'}</button>}
        <button className="btn ghost sm" onClick={() => setOpen(openSet.size ? new Set() : new Set(all))}>{openSet.size ? 'Collapse' : 'Expand'} all</button>
      </div>
      {secs.map((g) => (
        <div key={g.name} className={`cl-group ${openSet.has(g.name) ? 'open' : ''}`}>
          <button className="cl-head" onClick={() => toggle(g.name)} aria-expanded={openSet.has(g.name)}>
            <ChevronRight size={16} className="cl-chev" />
            <span className="cl-name"><b>{g.name}</b> <span className="muted small">{g.list.length}</span>{g.native != null && g.code !== 'IDR' ? <span className="cl-sub">{fmtFx(g.native, g.code)}</span> : null}</span>
            <span className={`cl-amt ${g.total < 0 ? 'neg' : ''}`}><b>{money(g.total, true)}</b>{g.code !== 'USD' && <span className="cl-sub r">≈ {usdOf(data.settings, g.total)}</span>}</span>
          </button>
          {openSet.has(g.name) && <div className="cl-body">{g.list.map((a) => <Row key={a.id} a={a} />)}</div>}
        </div>
      ))}
      {empty.length > 0 && (
        <div className={`cl-group ${openSet.has('__empty') ? 'open' : ''}`}>
          <button className="cl-head" onClick={() => toggle('__empty')} aria-expanded={openSet.has('__empty')}>
            <ChevronRight size={16} className="cl-chev" /><span className="cl-name"><b>Empty or not entered</b> <span className="muted small">{empty.length}</span></span><span className="cl-amt muted small">Rp 0</span>
          </button>
          {openSet.has('__empty') && <div className="cl-body">{empty.map((a) => <Row key={a.id} a={a} />)}</div>}
        </div>
      )}
      {!data.accounts.length && <div className="empty small">No accounts yet. Tap + to add one, or Import data.</div>}
    </div>
  );
}

/** How net worth is made: every amount added, every debt subtracted, and what is NOT counted (and why). */
function NetWorthBreakdown({ data, onClose, onOpen }: { data: ViewProps['data']; onClose: () => void; onOpen: (a: Account) => void }) {
  const b = balances(data.accounts);
  const [openRow, setOpenRow] = useState<string | null>(null);
  const counted = data.accounts.filter((a) => !a.needsBalance && a.balance);
  const rows = ([
    { key: 'cash', label: 'Cash & bank', list: counted.filter((a) => !a.synced && isLiquid(a)), sign: 1, note: 'bank, e-wallet, cash, RDN, deposito' },
    { key: 'inv', label: 'Investments', note: 'funds, bonds, gold, crypto you track by hand', list: counted.filter((a) => !a.synced && a.kind === 'investment' && !isLiquid(a)), sign: 1 },
    { key: 'apps', label: 'Connected apps', list: counted.filter((a) => a.synced), sign: 1, note: 'positions + their cash (e.g. Pluang USD Cash, USDT)' },
    { key: 'other', label: 'Other assets', list: counted.filter((a) => !a.synced && a.kind === 'asset'), sign: 1 },
    { key: 'recv', label: 'Loans given (piutang)', note: 'money others owe you', list: counted.filter((a) => a.kind === 'receivable'), sign: 1 },
    { key: 'debt', label: 'Debts', list: counted.filter((a) => a.kind === 'debt'), sign: -1 },
  ] as { key: string; label: string; list: Account[]; sign: 1 | -1; note?: string }[]).filter((r) => r.list.length);
  const notEntered = data.accounts.filter((a) => a.needsBalance);
  const zero = data.accounts.filter((a) => !a.needsBalance && !a.balance && !a.synced);
  const excluded = data.holdings.filter((h) => h.excluded);
  const sum = (l: Account[]) => l.reduce((s, a) => s + a.balance, 0);
  const AcctLine = ({ a }: { a: Account }) => (
    <button className="cl-acct" onClick={() => { onClose(); onOpen(a); }}>
      <span className="cl-name">{a.name}{isFx(a) && <> <span className="ccy-tag fx">{a.currency}</span></>}<OwnerTag a={a} /><span className="cl-sub">{KIND_LABEL[a.kind]}{a.assetClass && a.kind !== 'debt' ? ` · ${ASSUMPTIONS[a.assetClass].label.split(' (')[0]}` : ''}{a.synced ? ' · synced' : ''}</span></span>
      <span className="cl-amt">{isFx(a) ? <>{fmtFx(a.fxBalance ?? 0, a.currency)}<span className="cl-sub r">≈ {money(a.balance)}</span></> : money(a.balance)}</span>
    </button>
  );
  return (
    <Modal title="How your net worth is calculated" onClose={onClose} wide>
      <div className="nw-calc">
        {rows.map((r) => (
          <div key={r.key} className="cl-group">
            <button className="cl-head" onClick={() => setOpenRow(openRow === r.key ? null : r.key)} aria-expanded={openRow === r.key}>
              <ChevronRight size={16} className="cl-chev" style={openRow === r.key ? { transform: 'rotate(90deg)' } : undefined} />
              <span className="cl-name"><b>{r.sign > 0 ? '+' : '−'} {r.label}</b> <span className="muted small">{r.list.length}</span>{r.note && <span className="cl-sub">{r.note}</span>}</span>
              <span className={`cl-amt ${r.sign < 0 ? 'neg' : ''}`}><b>{r.sign < 0 ? '−' : ''}{money(sum(r.list))}</b></span>
            </button>
            {openRow === r.key && <div className="cl-body">{r.list.sort((x, y) => y.balance - x.balance).map((a) => <AcctLine key={a.id} a={a} />)}</div>}
          </div>
        ))}
        <div className="nw-total"><span>= <b>Net worth</b></span><span><b>{money(b.netWorth)}</b><span className="cl-sub r">≈ {usdOf(data.settings, b.netWorth)}</span></span></div>
      </div>
      {(notEntered.length > 0 || zero.length > 0 || excluded.length > 0 || (data.policies || []).length > 0) && <>
        <h4 style={{ margin: '14px 0 4px' }}>Not counted</h4>
        {[{ key: 'ne', label: 'Balance not entered yet', list: notEntered, why: 'Imported without an amount: enter it (tap an account) and it counts.' },
          { key: 'zero', label: 'Balance is Rp 0', list: zero, why: 'Set to 0 (e.g. closed or emptied). Enter the amount if there is money in it.' }].filter((r) => r.list.length).map((r) => (
          <div key={r.key} className="cl-group">
            <button className="cl-head" onClick={() => setOpenRow(openRow === r.key ? null : r.key)}><ChevronRight size={16} className="cl-chev" style={openRow === r.key ? { transform: 'rotate(90deg)' } : undefined} />
              <span className="cl-name"><b>{r.label}</b> <span className="muted small">{r.list.length}</span><span className="cl-sub">{r.why}</span></span><span className="cl-amt muted">Rp 0</span></button>
            {openRow === r.key && <div className="cl-body">{r.list.map((a) => <AcctLine key={a.id} a={a} />)}</div>}
          </div>))}
        {(data.policies || []).length > 0 && <div className="small muted mt-s">{(data.policies || []).length} insurance polic{(data.policies || []).length === 1 ? 'y' : 'ies'}: protection, not wealth (Insurance section).</div>}
        {excluded.length > 0 && <div className="small muted mt-s">{excluded.length} position{excluded.length === 1 ? '' : 's'} excluded on purpose (e.g. Alpaca paper trading).</div>}
      </>}
      <p className="small muted" style={{ marginBottom: 0 }}>Net worth = everything you own − everything you owe. Cash is one part of what you own, so it is counted once. Tap any account to edit it.</p>
    </Modal>
  );
}

/** Extra sections as tabs, so the page stays one screen. */
function MoreTabs({ data, full, cur, owner, update, onEditLoan, onNewLoan }: { data: ViewProps['data']; full: ViewProps['data']; cur: string; owner: string; update: ViewProps['update']; onEditLoan: (a: Account) => void; onNewLoan: (d: Direction) => void }) {
  const fx = usedCurrencies(data).length > 0, drafts = (full.allocations || []).filter((a) => a.status === 'draft').length;
  const T = (v: string, extra = '') => ({ v, l: WEALTH_TABS[v].label + extra });
  const tabs = [T('alloc'), T('growth'), T('versions'), ...(cur === 'all' ? [T('split', drafts ? ` (${drafts})` : '')] : []), T('currency'), ...(fx ? [T('rates')] : []), T('year'), T('loans'), T('spt')];
  const [tab, setTab] = useState(() => { try { return localStorage.getItem('finplan.wealthTab') || 'alloc'; } catch { return 'alloc'; } });
  const pick = (v: string) => { const n = tab === v ? 'none' : v; setTab(n); try { localStorage.setItem('finplan.wealthTab', n); } catch { /* */ } };
  const [loanFocus, setLoanFocus] = useState<string>();
  const show = (v: string) => { setTab(v); try { localStorage.setItem('finplan.wealthTab', v); } catch { /* */ } };
  useIntent(['wealthTab', 'loan', 'newAccount'], (i) => { if (i.t === 'wealthTab') show(i.tab); else if (i.t === 'loan') { show('loans'); setLoanFocus(i.id); } else if (i.t === 'newAccount' && i.loan) show('loans'); });
  const label = tabs.some((t) => t.v === tab) ? WEALTH_TABS[tab].label : '';
  useEffect(() => { setCrumb(label); return () => setCrumb(''); }, [label]);
  const swipe = useSwipe((step) => { const i = tabs.findIndex((t) => t.v === tab), t = tabs[i + step]; if (i >= 0 && t) show(t.v); });
  return (
    <div className="mt" id="wealth-tabs" {...swipe}>
      <ScrollRow className="tabs-row">{tabs.map((t) => <button key={t.v} className={`chip ${tab === t.v ? 'on' : ''}`} aria-pressed={tab === t.v} onClick={() => pick(t.v)}>{t.l}</button>)}</ScrollRow>
      <div className="tab-body" key={tab}>
      {tab === 'split' && cur === 'all' && <IncomeSplit data={full} update={update} />}
      {tab === 'alloc' && <AllocationCard data={data} update={update} />}
      {tab === 'growth' && <GrowthCard data={data} />}
      {tab === 'versions' && <Versions data={full} pid={cur} owner={owner} />}
      {tab === 'currency' && <CurrencyCard data={data} update={update} />}
      {tab === 'rates' && fx && <RatesCard data={data} update={update} />}
      {tab === 'year' && data.accounts.length > 0 && <ByYear data={data} />}
      {tab === 'loans' && <LoansCard data={data} update={update} focusId={loanFocus} onEdit={onEditLoan} onNew={onNewLoan} />}
      {tab === 'spt' && <SptCard data={full} update={update} />}
      </div>
    </div>
  );
}
/** One section per currency: "USD · US dollar", net total in rupiah, plus the amount in that currency. */
export function groupByCurrency(accts: Account[]) {
  const m = new Map<string, Account[]>();
  for (const a of accts) { const c = (a.currency || 'IDR').toUpperCase(); m.set(c, [...(m.get(c) || []), a]); }
  return [...m.entries()].map(([c, list]) => ({ name: `${c} · ${ccyInfo(c)?.label || c}`, code: c, list: list.sort((a, z) => z.balance - a.balance), total: list.reduce((s, a) => s + signed(a), 0), native: c === 'IDR' ? undefined : list.reduce((s, a) => s + (a.kind === 'debt' ? -1 : 1) * (a.fxBalance ?? 0), 0) }))
    .sort((a, z) => (a.code === 'IDR' ? -1 : z.code === 'IDR' ? 1 : z.total - a.total));
}
const KIND_ORDER: AccountKind[] = ['bank', 'ewallet', 'cash', 'investment', 'asset', 'receivable', 'debt'];
const NoBal = () => <span className="pill warn">balance not entered</span>;
export { KIND_LABEL };
const KIND_ICON = { bank: Landmark, ewallet: Smartphone, cash: Banknote, investment: TrendingUp, asset: Home, receivable: HandCoins, debt: CreditCard };

export default function Wealth({ data: full, update, go, openImport, enterBalances }: ViewProps) {
  // one portfolio selected: every list, total and tab below gets that portfolio's slice of the data (insurance and groups stay global)
  const [cur, pick] = usePortfolio(full);
  const pfs = portfolioList(full.settings);
  const owners = useMemo(() => ownerList(full), [full]); // account holders; the filter shows once there is more than one
  const [ownerPick, setOwnerPick] = useState('all');
  const owner = owners.includes(ownerPick) && owners.length > 1 ? ownerPick : 'all';
  const data = useMemo(() => ownerData(portfolioData(full, cur), owner), [full, cur, owner]);
  const [pfEdit, setPfEdit] = useState<string | null>(null); // '' = new portfolio
  const b = balances(data.accounts);
  const [edit, setEdit] = useState<Account | 'new' | { draft: Account; preset?: boolean } | null>(null);
  const groups = KIND_ORDER;
  type View = 'compact' | 'cards' | 'table';
  const [view, setView] = useState<View>(() => { try { return (localStorage.getItem('finplan.wealthView2') as View) || 'compact'; } catch { return 'compact'; } });
  const pickView = (v: View) => { setView(v); try { localStorage.setItem('finplan.wealthView2', v); } catch { /* */ } };
  const [stmt, setStmt] = useState(false);
  const [showCalc, setShowCalc] = useState(false);
  const [by, setBy] = useState<GroupBy>(() => { try { return (localStorage.getItem('finplan.wealthGroup') as GroupBy) || 'type'; } catch { return 'type'; } });
  const pickBy = (v: GroupBy) => { setBy(v); try { localStorage.setItem('finplan.wealthGroup', v); } catch { /* */ } };
  const missing = data.accounts.filter((a) => a.needsBalance && !a.synced);
  // mandatory fields older data does not have: nothing is filled in until you save it in Bulk edit
  const noOwner = data.accounts.filter((a) => !a.owner?.trim()), noRate = data.accounts.filter((a) => needsCostRate(a, data.settings));
  const banks = useMemo(() => groupAccounts(data.accounts), [data.accounts]);
  const cards = useMemo(() => (by === 'currency' ? groupByCurrency(data.accounts) : banks), [by, banks, data.accounts]);
  const [groupEdit, setGroupEdit] = useState<string | null>(null);
  // account numbers are shown in full (the app is protected at sign-in); "Hide numbers" masks them, e.g. when sharing your screen
  const [reveal, setReveal] = useRevealNumbers();
  const [bulkEdit, setBulkEdit] = useState(false);
  const [bulkIds, setBulkIds] = useState<string[]>(); // Bulk edit opened from the table selection: only those accounts
  const open = (a: Account) => setEdit(a);
  const newLoan = (d: Direction) => setEdit({ draft: loanDraft(d, cur === 'all' ? undefined : cur === MAIN ? undefined : cur), preset: true });
  // from the spotlight search: open an account / the loan form, or show a tab (a view that hides the account first shows everything)
  useIntent(['account', 'newAccount', 'loan', 'wealthDo', 'wealthTab'], (i) => {
    if (i.t === 'wealthTab') { if (i.tab === 'split') pick('all'); return; }
    if (i.t === 'wealthDo') { if (i.what === 'estatement') setStmt(true); else setPfEdit(''); return; }
    if (i.t === 'newAccount') { if (i.loan) { newLoan(i.loan); } else setEdit('new'); return; }
    if (i.t !== 'account' && i.t !== 'loan') return;
    const a = full.accounts.find((x) => x.id === i.id);
    if (!a) return;
    pick('all'); setOwnerPick('all');
    if (i.t === 'account') open(a);
  });
  const setAccountYear = (id: string, y?: string) => update((d) => (d.accounts.find((a) => a.id === id)?.synced ? editSynced(d, id, { opened: y }) : { ...d, accounts: d.accounts.map((a) => (a.id === id ? { ...a, opened: y } : a)) }));
  const setHoldingYear = (id: string, y?: string) => update((d) => syncAccounts({ ...d, holdings: d.holdings.map((h) => (h.id === id ? { ...h, opened: y } : h)) }));
  return (
    <>
      <PageHeader title="Portfolio" sub="Accounts, investments and debts — update balances weekly"
        actions={[{ label: 'Add account', icon: <Plus size={18} />, primary: true, fab: 'main', onClick: () => setEdit('new') }]}
        menu={<>
          <button onClick={() => openImport?.('auto')}><Upload size={15} /> Import data</button>
          <button onClick={() => setStmt(true)}><FileText size={15} /> Import e-statement</button>
          <button onClick={() => { setBulkIds(undefined); setBulkEdit(true); }}><Table2 size={15} /> Bulk edit</button>
          <button onClick={() => setGroupEdit('')}><FolderTree size={15} /> Groups</button>
          <button onClick={() => setReveal((v) => !v)}>{reveal ? <EyeOff size={15} /> : <Eye size={15} />} {reveal ? 'Hide account numbers' : 'Show account numbers'}</button>
          <button onClick={() => go('connections')}><Link2 size={15} /> Connect apps</button>
        </>} />
      {stmt && <StatementImport data={full} update={update} portfolio={cur} onClose={() => setStmt(false)} />}
      <PortfolioBar data={full} cur={cur} onPick={pick} onEdit={setPfEdit} />
      {owners.length > 1 && <ScrollRow className="pf-bar" role="group" aria-label="Pemilik"><span className="small muted pf-label">Pemilik:</span>
        {['all', ...owners].map((o) => <span key={o} className={`chip pf-chip ${owner === o ? 'on' : ''}`}><button className="pf-pick" onClick={() => setOwnerPick(o)} aria-pressed={owner === o}>{o === 'all' ? 'Semua' : o}</button></span>)}</ScrollRow>}
      <DemoBanner data={full} update={update} />
      {view === 'compact' ? (
        <div className="card w-sum clickable" role="button" tabIndex={0} title="Tap to see how net worth is calculated" onClick={() => setShowCalc(true)} onKeyDown={(e) => { if (e.key === 'Enter') setShowCalc(true); }}>
          <div className="w-nw"><span className="small muted">Net worth{cur !== 'all' && <> · {pfs.find((p) => p.id === cur)?.name}</>}</span><b><CountUp value={b.netWorth} format={(n) => money(n, true)} /></b><span className="small muted">≈ {usdOf(data.settings, b.netWorth)}</span></div>
          <GrowthBadges data={data} />
          <div className="w-mini"><span className="small muted">Assets</span><b>{money(b.assets, true)}</b></div>
          <div className="w-mini"><span className="small muted">− Debt</span><b className="neg">{money(b.liabilities, true)}</b></div>
          <div className="w-mini"><span className="small muted">Cash <span className="hide-m">(in assets)</span></span><b>{money(b.liquid, true)}</b></div>
          <div className="w-eq small muted">Net worth = assets − debt (cash is part of assets). <span className="linklike">Tap to see the calculation{data.accounts.some((a) => a.needsBalance || (!a.balance && !a.synced)) ? ' and what is not counted' : ''} ›</span></div>
        </div>
      ) : <div className="grid g4 keep">
        <div onClick={() => setShowCalc(true)} className="clickable" title="Tap to see how net worth is calculated"><Stat label="Net worth" value={<CountUp value={b.netWorth} format={(n) => money(n, true)} />} full={money(b.netWorth)} delta={<>{`≈ ${usdOf(data.settings, b.netWorth)} · how? ›`} <GrowthBadges data={data} /></>} /></div>
        <Stat label="Total assets" value={<CountUp value={b.assets} format={(n) => money(n, true)} />} full={money(b.assets)} delta={`≈ ${usdOf(data.settings, b.assets)}`} />
        <Stat label="Liquid cash" value={<CountUp value={b.liquid} format={(n) => money(n, true)} />} full={money(b.liquid)} delta={`≈ ${usdOf(data.settings, b.liquid)}`} />
        <Stat label="Debt" value={<CountUp value={b.liabilities} format={(n) => money(n, true)} />} full={money(b.liabilities)} delta={b.debtPayments ? `${money(b.debtPayments)}/mo payments` : undefined} />
      </div>}
      <div className="w-tools mt-s">
        <Seg value={by} onChange={pickBy} options={[{ v: 'type', l: 'Type' }, { v: 'bank', l: 'Bank' }, { v: 'currency', l: 'Currency' }]} />
        <div className="seg seg-icons" role="group" aria-label="View">
          {([['compact', List, 'Compact'], ['cards', LayoutGrid, 'Cards'], ['table', Rows3, 'Table']] as const).map(([v, I, l]) => (
            <button key={v} className={view === v ? 'on' : ''} onClick={() => pickView(v)} aria-label={l} title={l}><I size={16} /><span className="hide-m"> {l}</span></button>))}
        </div>
      </div>
      {missing.length > 0 && view !== 'compact' && (
        <div className="w-missing mt-s"><span className="small"><b>{missing.length}</b> without a balance</span>
          <button className="btn sm primary" onClick={() => enterBalances?.(missing.map((a) => a.id))}>Enter balances</button></div>
      )}
      {!bulkEdit && (noOwner.length > 0 || noRate.length > 0) && (
        <div className="w-missing mt-s" data-testid="required-banner"><span className="small">{[noOwner.length && `${noOwner.length} akun belum punya pemilik`, noRate.length && `${noRate.length} akun valas belum punya kurs perolehan`].filter(Boolean).join(' / ')}</span>
          <button className="btn sm primary" onClick={() => { setBulkIds([...new Set([...noOwner, ...noRate].map((a) => a.id))]); setBulkEdit(true); }}>Lengkapi di Bulk edit</button></div>
      )}
      {bulkEdit ? <BulkEditAccounts data={data} update={update} only={bulkIds} onClose={() => { setBulkEdit(false); setBulkIds(undefined); }} defaultPortfolio={cur === 'all' ? MAIN : cur} /> : view === 'compact' ? <CompactList data={data} by={by} reveal={reveal} onOpen={open} missing={missing.length} onEnter={() => enterBalances?.(missing.map((a) => a.id))} /> : view === 'table' ? <WealthTable data={data} by={by} reveal={reveal} cur={cur} update={update} onBulk={(ids) => { setBulkIds(ids); setBulkEdit(true); }} onEdit={open} setAccountYear={setAccountYear} setHoldingYear={setHoldingYear} /> : by !== 'type' ? (
      <div className="grid g2 mt">
        {cards.map((g) => (
          <Card key={g.name} title={<span className="row" style={{ gap: 6, alignItems: 'center' }}>{g.name}{by === 'bank' && <button className="btn ghost sm icon-only" title={`Edit group ${g.name}`} aria-label={`Edit group ${g.name}`} onClick={() => setGroupEdit(g.name)}><Pencil size={13} /></button>}</span>} action={<b className={g.total < 0 ? 'neg' : ''}>{money(g.total)}</b>}>
            <div className="small muted" style={{ marginTop: -6, marginBottom: 6 }}>{(g as any).native != null ? <><b>{fmtFx((g as any).native, (g as any).code)}</b> · </> : ''}{(g as any).code !== 'USD' ? <>≈ {usdOf(data.settings, g.total)} · </> : ''}{g.list.length} account{g.list.length === 1 ? '' : 's'}{(() => { const n = g.list.filter((a) => a.needsBalance).length; return n ? ` · ${n} without balance` : ''; })()}</div>
            {g.list.map((a) => { const I = KIND_ICON[a.kind]; return (
              <div key={a.id} className="item" style={{ cursor: 'pointer' }} onClick={() => open(a)}>
                <div className="ico"><I size={18} /></div>
                <div className="grow"><div className="title">{a.name} <Ccy a={a} /><OwnerTag a={a} /></div>
                  <div className="small muted">{a.assetClass && a.kind !== 'debt' ? ASSUMPTIONS[a.assetClass].label.split(' (')[0] : KIND_LABEL[a.kind]}{showNo(a, reveal) ? <> · <AcctNo a={a} reveal={reveal} /></> : ''}{a.interestRate ? ` · ${a.interestRate}%/yr${netNote(a)}` : ''}{a.tenorMonths ? ` · ${fmtTenor(a.tenorMonths)}` : ''}{a.maturity ? ` · ${maturityLabel(a.maturity)}` : ''}{a.opened ? ` · since ${a.opened.slice(0, 4)}` : ''}{a.synced ? ' · auto-synced' : ''}</div></div>
                <div className={`amt ${a.kind === 'debt' ? 'neg' : ''}`}><Bal a={a} s={data.settings} block /><AcctDelta a={a} /></div>
              </div>); })}
          </Card>
        ))}
      </div>
      ) : (
      <div className="grid g2 mt">
        {groups.map((k) => {
          const list = data.accounts.filter((a) => a.kind === k);
          if (!list.length) return null;
          const I = KIND_ICON[k];
          return (
            <Card key={k} title={KIND_LABEL[k]} action={<b>{money(list.reduce((s, a) => s + a.balance, 0))}</b>}>
              {list.map((a) => (
                <div key={a.id} className="item" style={{ cursor: 'pointer' }} onClick={() => open(a)}>
                  <div className="ico"><I size={18} /></div>
                  <div className="grow"><div className="title">{a.name} <Ccy a={a} /><OwnerTag a={a} /></div>
                    <div className="small muted">
                      {a.assetClass && k !== 'debt' ? ASSUMPTIONS[a.assetClass].label + ' · ' : ''}
                      {groupOf(a) !== 'Other' && groupOf(a) !== a.name ? `${groupOf(a)} · ` : ''}{showNo(a, reveal) ? <><AcctNo a={a} reveal={reveal} /> · </> : ''}{a.synced ? 'auto-synced · ' : ''}{a.interestRate ? `${a.interestRate}%/yr${netNote(a)} · ` : ''}{a.tenorMonths ? `${fmtTenor(a.tenorMonths)} · ` : ''}{a.maturity ? `${maturityLabel(a.maturity)} · ` : ''}{a.monthlyPayment ? `${money(a.monthlyPayment)}/mo · ` : ''}{a.updatedAt ? `updated ${fmtDate(a.updatedAt)}` : 'not updated yet'}{a.opened ? ` · since ${a.opened.slice(0, 4)}` : ''}
                    </div></div>
                  <div className={`amt ${k === 'debt' ? 'neg' : ''}`}><Bal a={a} s={data.settings} block /><AcctDelta a={a} /></div>
                </div>
              ))}
            </Card>
          );
        })}
      </div>
      )}
      {!bulkEdit && <InsuranceSection data={full} update={update} />}
      {cur === 'all' && pfs.length > 1 && <PortfoliosCard data={full} onPick={pick} />}
      {cur !== 'all' && <ProjectionCard data={full} pid={cur} name={pfs.find((p) => p.id === cur)?.name || ''} />}
      <MoreTabs data={data} full={full} cur={cur} owner={owner} update={update} onEditLoan={open} onNewLoan={newLoan} />
      {!data.accounts.length && <Card className="mt"><Empty action={{ label: 'Add your first account', onClick: () => setEdit('new') }}>Add your bank accounts, e-wallets (GoPay, OVO, DANA…), investments (stocks, mutual funds, SBN, gold, crypto) and debts (KPR, car loan, credit cards, paylater).</Empty></Card>}
      {pfEdit !== null && <PortfolioModal data={full} start={pfEdit} onSaved={(id) => pick(id)} onDeleted={() => pick('all')} update={update} onClose={() => setPfEdit(null)} />}
      {showCalc && <NetWorthBreakdown data={data} onClose={() => setShowCalc(false)} onOpen={open} />}
      {groupEdit !== null && <GroupsModal data={full} update={update} start={groupEdit} onClose={() => setGroupEdit(null)} />}
      {edit && <AccountModal key={edit === 'new' ? 'new' : 'draft' in edit ? edit.draft.id : edit.id} settings={data.settings} pfs={pfs} defaultPortfolio={cur === 'all' ? MAIN : cur} a={edit === 'new' || 'draft' in edit ? undefined : edit} draft={edit !== 'new' && 'draft' in edit ? edit.draft : undefined} preset={edit !== 'new' && 'draft' in edit && !!edit.preset} onDuplicate={(draft) => setEdit({ draft })} onConnections={() => go('connections')} onClose={() => setEdit(null)} update={update} groups={knownGroups([...banks.map((g) => g.name).filter((n) => n !== 'Other')])} owners={owners} />}
    </>
  );
}

/** Create a group (e.g. "Mandiri") and choose which accounts are in it; rename or merge groups. */
function GroupsModal({ data, update, start, onClose }: { data: ViewProps['data']; update: ViewProps['update']; start: string; onClose: () => void }) {
  const all = useMemo(() => groupAccounts(data.accounts), [data.accounts]);
  const [orig, setOrig] = useState(start);
  const [name, setName] = useState(start);
  const [q, setQ] = useState('');
  const memberIds = (g: string) => new Set(data.accounts.filter((a) => g && groupOf(a) === g).map((a) => a.id));
  const [sel, setSel] = useState<Set<string>>(() => memberIds(start));
  const load = (g: string) => { setOrig(g); setName(g); setSel(memberIds(g)); };
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const clean = name.trim();
  const merging = clean && clean !== orig && all.some((g) => g.name.toLowerCase() === clean.toLowerCase());
  const ql = q.toLowerCase();
  const save = () => {
    if (!clean) { toast('Type a group name, e.g. Mandiri'); return; }
    const before = memberIds(orig);
    update((d) => ({ ...d, accounts: d.accounts.map((a) => (sel.has(a.id) ? { ...a, group: clean } : before.has(a.id) ? { ...a, group: 'Other' } : a)) }));
    toast(`Group “${clean}”: ${sel.size} account${sel.size === 1 ? '' : 's'} ✓`);
    load(clean);
  };
  return (
    <Modal title="Manage groups" onClose={onClose} wide>
      <p className="small muted" style={{ marginTop: 0 }}>Pick a group or type a new name, tick the accounts that belong to it, then save. Rename a group by changing its name; type an existing name to merge two groups. Groups are your own labels, so “Mandiri” can hold the RDN, USD and SGD accounts together.</p>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <button className={`pill ${orig === '' ? 'good' : ''}`} onClick={() => load('')}>＋ New group</button>
        {all.map((g) => <button key={g.name} className={`pill ${orig === g.name ? 'good' : ''}`} onClick={() => load(g.name)}>{g.name} · {g.list.length}</button>)}
      </div>
      <div className="row mt" style={{ gap: 8, alignItems: 'flex-end' }}>
        <Field label={orig ? `Group name (was “${orig}”)` : 'New group name'}><input className="input" value={name} placeholder="e.g. Mandiri" onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Find account"><div className="row" style={{ gap: 4, alignItems: 'center' }}><Search size={14} className="muted" /><input className="input" value={q} placeholder="name or ···1234" onChange={(e) => setQ(e.target.value)} /></div></Field>
      </div>
      {merging && <div className="small warn-text mt-s">“{clean}” already exists: saving merges the ticked accounts into it.</div>}
      <div className="mt" style={{ maxHeight: '48vh', overflow: 'auto' }}>
        {all.map((g) => {
          const list = g.list.filter((a) => !ql || a.name.toLowerCase().includes(ql) || (a.ref ?? '').includes(ql) || (!!q && cleanNo(a.accountNo ?? '').includes(cleanNo(q)) && cleanNo(q).length >= 3) || g.name.toLowerCase().includes(ql));
          if (!list.length) return null;
          return (
            <div key={g.name} className="mu-group">
              <div className="small" style={{ fontWeight: 700, margin: '10px 0 4px' }}>{g.name}</div>
              {list.map((a) => (
                <label key={a.id} className="mu-row" style={{ cursor: 'pointer' }}>
                  <input type="checkbox" checked={sel.has(a.id)} onChange={() => toggle(a.id)} />
                  <div className="grow" style={{ minWidth: 0 }}><div style={{ fontWeight: 600 }}>{a.name}</div>
                    <div className="small muted">{KIND_LABEL[a.kind]}{showNo(a, true) ? ` · ${showNo(a, true)}` : ''}{a.synced ? ' · synced' : ''}</div></div>
                  <div className="small">{a.needsBalance ? <NoBal /> : money(signed(a))}</div>
                </label>))}
            </div>
          );
        })}
      </div>
      <div className="row between mt" style={{ alignItems: 'center' }}>
        <span className="small muted">{sel.size} ticked{sel.size ? ` · ${money(data.accounts.filter((a) => sel.has(a.id)).reduce((s, a) => s + signed(a), 0))}` : ''}</span>
        <div className="row" style={{ gap: 8 }}><button className="btn" onClick={onClose}>Close</button><button className="btn primary" disabled={!clean || !sel.size} onClick={save}>Save group</button></div>
      </div>
    </Modal>
  );
}

function AccountModal({ a, draft, preset, onDuplicate, onConnections, onClose, update, groups, owners, settings, pfs, defaultPortfolio }: { a?: Account; draft?: Account; preset?: boolean; onDuplicate?: (copy: Account) => void; onConnections: () => void; onClose: () => void; update: ViewProps['update']; groups: string[]; owners: string[]; settings: ViewProps['data']['settings']; pfs: Portfolio[]; defaultPortfolio: string }) {
  const [x, setX] = useState<Account>(() => {
    const base: Account = a ?? draft ?? { id: uid(), name: '', kind: 'bank', balance: 0, updatedAt: today(), ...(defaultPortfolio !== MAIN ? { portfolio: defaultPortfolio } : {}) };
    return base.owner?.trim() ? base : { ...base, owner: mainOwner(settings) };
  });
  const set = (p: Partial<Account>) => setX((y) => ({ ...y, ...p }));
  const [balTouched, setBalTouched] = useState(false);
  const guess = detectInstitution(x.name);
  // loans: who, how much, when. Typing the amount borrowed / lent fills the outstanding balance of a new loan; the name follows the counterparty until you type your own.
  const dir = directionOf(x), loanKind = isLoan(x);
  const setLoan = (p: Partial<NonNullable<Account['loan']>>) => setX((y) => ({ ...y, loan: { direction: directionOf(y), counterparty: '', ...y.loan, ...p } }));
  const setCounterparty = (cp: string) => setX((y) => { const auto = loanName(directionOf(y), y.loan?.counterparty ?? ''); return { ...y, ...(!y.name || y.name === auto ? { name: loanName(directionOf(y), cp) } : {}), loan: { direction: directionOf(y), ...y.loan, counterparty: cp } }; });
  const setPrincipal = (principal: number) => setX((y) => ({ ...y, ...(!a && !balTouched ? (isFx(y) ? { fxBalance: principal } : { balance: principal }) : {}), loan: { direction: directionOf(y), counterparty: '', ...y.loan, principal: principal || undefined } }));
    const synced = !!a?.synced; // fed by a connection: name, type, currency and balance are read-only
  const [avgKey, setAvgKey] = useState(0); // remounts the average-rate input when "Auto" is switched
  const [balKey, setBalKey] = useState(0); // remounts the balance input when a transaction changes it
  const valued = withFxCost(a, x, settings); // what saving will give: average rate and rupiah value
  const was = a ? a.currency : x.currency; // history in another currency gives no rate
  const computed = isFx(x) && was === x.currency ? historyRate(x, settings) : undefined;
  const noOwner = !x.owner?.trim(), noRate = needsCostRate(x, settings, was);
  const canSave = !!(x.name || x.loan?.counterparty?.trim()) && !noOwner && !noRate;
  /** only the fields a re-sync keeps, and only those you changed */
  const saveSynced = () => {
    const y: Account = { ...withPortfolio(x, portfolioOf(x)), group: x.group?.trim() || undefined, owner: x.owner?.trim() || undefined, opened: normYear(x.opened) };
    const patch = Object.fromEntries(KEEP_ON_SYNC.filter((k) => y[k] !== (k === 'opened' ? normYear(a!.opened) : a![k])).map((k) => [k, y[k]]));
    update((d) => editSynced(d, a!.id, patch)); onClose();
  };
  return (
    <Modal wide={!!x.fxLots?.length} title={a ? (loanKind ? 'Edit loan' : 'Edit account') : preset ? (dir === 'to' ? 'Add loan to someone' : 'Add loan from someone') : draft ? 'Duplicate account' : 'Add account'} onClose={onClose}>
      {synced && <p className="small muted" style={{ marginTop: 0 }}>Synced from {SOURCE_LABEL[a!.synced!]} — balance updates automatically. <button type="button" className="linklike" onClick={() => { onClose(); onConnections(); }}>Open Connections</button></p>}
      <div className="form">
        <Field label="Name" full><input className="input" autoFocus={!synced} readOnly={synced} value={x.name} onChange={(e) => {
          const name = e.target.value; const bi = bondInfo(name);
          // a government bond series in the name (FR0090, PBS032, ORI025…): it is a bond; fill coupon and maturity when known
          set({ name, ...(bi ? { kind: 'investment' as AccountKind, assetClass: 'bond' as const, ...(bi.coupon && x.interestRate == null ? { interestRate: bi.coupon } : {}), ...(bi.maturity && !x.maturity ? { maturity: bi.maturity } : {}) } : {}) });
        }} placeholder="e.g. BCA, GoPay, Bibit, KPR BTN, FR0090 (DBS)" />{bondInfo(x.name) && <div className="small muted mt-xs">Government bond {bondInfo(x.name)!.code}{bondInfo(x.name)!.coupon ? ` · coupon ${bondInfo(x.name)!.coupon}% · matures ${new Date(bondInfo(x.name)!.maturity + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })} (KSEI)` : ': enter its coupon and maturity'}</div>}</Field>
        <Field label="Type"><select className="input" disabled={synced} value={x.kind} onChange={(e) => { const kind = e.target.value as AccountKind; set({ kind, assetClass: kind === 'investment' ? 'mutualfund' : kind === 'asset' ? 'property' : undefined }); }}>
          {(Object.keys(KIND_LABEL) as AccountKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select></Field>
        <Field label="Currency"><select className="input" disabled={synced} value={x.currency || 'IDR'} onChange={(e) => { const c = e.target.value; const reset = { avgRate: undefined, avgRateAuto: undefined, fxLots: undefined }; setAvgKey((k) => k + 1); if (c === 'IDR') set({ currency: undefined, fxBalance: undefined, ...reset }); else { const r = rateOf(settings, c); set({ ...reset, currency: c, fxBalance: isFx(x) ? x.fxBalance : Math.round((x.balance / r) * 100) / 100 }); } }}>
          {CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.code} · {c.label}</option>)}</select></Field>
        {isFx(x) ? <>
          <Field label={`${loanKind ? 'Outstanding balance' : 'Balance'} in ${x.currency}`}><input className="input" inputMode="decimal" aria-label="Balance in currency" placeholder="e.g. 12500.50" defaultValue={x.fxBalance ?? ''} key={`${x.currency}${balKey}`} onChange={(e) => { setBalTouched(true); set({ fxBalance: parseFxAmount(e.target.value) }); }} />
            <div className="small muted mt-xs">≈ {money(idrValue({ ...valued, fxBalance: x.fxBalance ?? 0 }, settings))} at {fmtRate(valuationRate(valued, settings))}</div>{x.needsBalance && !balTouched && <div className="small muted mt-s"><NoBal /> imported without an amount</div>}</Field>
          <Field label={`Average rate (Rp per ${x.currency})`}>{x.fxLots?.length ? <>
            <input className="input" readOnly aria-label={`Average rate (Rp per ${x.currency})`} value={valued.avgRate ? String(Math.round(valued.avgRate * 100) / 100).replace('.', ',') : ''} />
            <div className="small muted mt-xs">From transactions (the kurs perolehan in the SPT). <button type="button" className="linklike" onClick={() => { if (confirm('Remove all transactions of this account to type a rate?')) { setAvgKey((k) => k + 1); set({ fxLots: undefined, avgRate: valued.avgRate }); } }}>Remove transactions to type a rate</button></div>
          </> : <>
            <input className="input" inputMode="decimal" aria-label={`Average rate (Rp per ${x.currency})`} placeholder={computed ? fmtRate(computed) : `today: ${fmtRate(rateOf(settings, x.currency))}`} aria-invalid={noRate} defaultValue={x.avgRate ? String(Math.round(x.avgRate * 100) / 100).replace('.', ',') : ''} key={'avg' + x.currency + avgKey} onChange={(e) => set({ avgRate: parseFxAmount(e.target.value) || undefined, avgRateAuto: false })} />
            {noRate && <div className="small warn-text mt-xs" role="alert">Isi kurs perolehan (Rp per {x.currency})</div>}
            <label className="small row mt-xs" style={{ gap: 6, alignItems: 'center' }}><input type="checkbox" checked={x.avgRateAuto !== false} onChange={(e) => { setAvgKey((k) => k + 1); set(e.target.checked ? { avgRateAuto: true, avgRate: computed } : { avgRateAuto: false }); }} /> Auto from history</label>
            <div className="small muted mt-xs" data-testid="avg-hint">{computed ? `From history: Rp ${fmtRate(computed)}` : 'Belum ada riwayat: isi kurs yang Anda bayar.'} This is the kurs perolehan in the SPT.</div></>}</Field>
          <Field label="Rupiah value uses"><select className="input" aria-label="Rupiah value uses" value={x.valuation ?? ''} onChange={(e) => set({ valuation: (e.target.value || undefined) as Account['valuation'] })}>
            <option value="">App setting ({settings.fxValuation === 'live' ? 'live rate' : 'my average rate'})</option><option value="average">My average rate</option><option value="live">Live rate</option></select></Field>
        </> : <Field label={loanKind ? 'Outstanding balance' : 'Current balance / value'}>{synced ? <input className="input" readOnly aria-label="Current balance / value" value={money(x.balance)} /> : <MoneyInput value={x.balance} onChange={(balance) => { setBalTouched(true); set({ balance }); }} />}{x.needsBalance && !balTouched && <div className="small muted mt-s"><NoBal /> imported without an amount</div>}</Field>}
        {loanKind && <>
          <Field label={dir === 'to' ? 'Borrower (who owes you)' : 'Lender (who you owe)'}><input className="input" aria-label="Counterparty" autoComplete="off" value={x.loan?.counterparty ?? ''} placeholder={dir === 'to' ? 'e.g. Budi' : 'e.g. Bank BCA, Pak Andi'} onChange={(e) => setCounterparty(e.target.value)} /></Field>
          <Field label={`${dir === 'to' ? 'Amount lent' : 'Amount borrowed'} (principal)${isFx(x) ? ` in ${x.currency}` : ''}`}><MoneyInput value={x.loan?.principal ?? 0} onChange={setPrincipal} /></Field>
          <Field label="Start date"><input className="input" type="date" aria-label="Loan start date" value={x.loan?.start ?? ''} onChange={(e) => setLoan({ start: e.target.value || undefined })} /></Field>
          <Field label="Due date (jatuh tempo)"><input className="input" type="date" aria-label="Loan due date" value={x.loan?.due ?? x.maturity ?? ''} onChange={(e) => { setLoan({ due: e.target.value || undefined }); set({ maturity: e.target.value || undefined }); }} />{(x.loan?.due ?? x.maturity) && <div className="small muted mt-xs">{maturityLabel((x.loan?.due ?? x.maturity)!)}</div>}</Field>
          <Field label="Loan note" full><input className="input" aria-label="Loan note" value={x.loan?.note ?? ''} onChange={(e) => setLoan({ note: e.target.value || undefined })} placeholder="e.g. for his shop, to be repaid monthly" /></Field>
        </>}
        <Field label="Bank / app (group)"><input className="input" list="acct-groups" value={x.group ?? ''} placeholder={guess ? `${guess} (auto)` : 'e.g. Mayapada'} onChange={(e) => set({ group: e.target.value || undefined })} />
          <datalist id="acct-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist></Field>
        <Field label="Pemilik rekening (owner)"><input className="input" list="acct-owners" autoComplete="off" required aria-label="Belongs to (owner)" aria-invalid={noOwner} value={x.owner ?? ''} placeholder="mis. Anthony / Pasangan" onChange={(e) => set({ owner: e.target.value || undefined })} />
          {noOwner && <div className="small warn-text mt-xs" role="alert">Pilih pemilik akun</div>}
          <datalist id="acct-owners">{owners.map((o) => <option key={o} value={o} />)}</datalist></Field>
        <Field label="Kode SPT Tahunan"><SptCodeSelect account={x} onChange={(sptCode) => set({ sptCode })} /></Field>
        <Field label="Lapor di SPT (Report in SPT)"><input type="checkbox" role="switch" aria-label="Lapor di SPT (Report in SPT)" style={{ alignSelf: 'flex-start' }} checked={inSpt(x)} onChange={(e) => setX((y) => withSptInclude(y, e.target.checked))} /></Field>
        {pfs.length > 1 && <Field label="Portfolio"><select className="input" aria-label="Portfolio" value={portfolioOf(x)} onChange={(e) => set({ portfolio: e.target.value })}>{pfs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>}
        <Field label="Account number"><input className="input acct-no" inputMode="text" autoComplete="off" placeholder={x.ref && !x.accountNo ? `ends in ${x.ref.replace(/^···/, '')}: type the full number` : 'e.g. 2582289990'} value={x.accountNo ? fmtNo(x.accountNo) : ''}
          onChange={(e) => { const c = cleanNo(e.target.value); set({ accountNo: c || undefined, ref: c ? refOf(c) : x.accountNo ? undefined : x.ref }); }} />
          <div className="small muted mt-xs">Kept encrypted on your devices; masked in lists; never sent to Claude.</div></Field>
        {(x.kind === 'investment' || x.kind === 'asset') && (
          <Field label="Asset class" full><select className="input" disabled={synced} value={x.assetClass} onChange={(e) => set({ assetClass: e.target.value as AssetClass })}>
            {INVESTABLE.map((c) => <option key={c} value={c}>{ASSUMPTIONS[c].label}</option>)}</select></Field>
        )}
        <Field label={synced ? 'Year bought / started (tahun perolehan)' : loanKind ? 'Year taken' : x.kind === 'investment' || x.kind === 'asset' ? 'Year bought / started' : 'Year opened'}>
          <input className="input" inputMode="numeric" placeholder="e.g. 2019" value={x.opened ?? ''} onChange={(e) => set({ opened: e.target.value.replace(/[^0-9-]/g, '').slice(0, 7) || undefined })} /></Field>
        {!synced && <>
          <Field label="Interest rate (% per year)"><input className="input" inputMode="decimal" placeholder="e.g. 6.5" defaultValue={x.interestRate ?? ''} onChange={(e) => { const v = e.target.value.replace(',', '.').replace(/[^0-9.]/g, ''); set({ interestRate: v === '' ? undefined : (Number(v) as number) }); }} /></Field>
          {(x.assetClass === 'bond' || x.assetClass === 'deposit') && <Field label="Maturity date"><input className="input" type="date" value={x.maturity ?? ''} onChange={(e) => set({ maturity: e.target.value || undefined })} />{x.maturity && <div className="small muted mt-xs">{maturityLabel(x.maturity)}</div>}</Field>}
          <Field label={loanKind ? 'Loan term' : 'Duration / term'}><input className="input" placeholder="e.g. 3 bulan, 12, 1 tahun" defaultValue={x.tenorMonths ? fmtTenor(x.tenorMonths) : ''} onChange={(e) => set({ tenorMonths: parseTenor(e.target.value) })} /></Field>
        </>}
        {x.kind === 'debt' && <>
          <Field label="Monthly installment"><MoneyInput value={x.monthlyPayment || 0} onChange={(monthlyPayment) => set({ monthlyPayment })} /></Field>
        </>}
      </div>
      {isFx(x) && !synced && <FxLots account={{ ...x, avgRate: valued.avgRate }} settings={settings} onChange={(p) => { if ('fxBalance' in p) { setBalTouched(true); setBalKey((k) => k + 1); } setAvgKey((k) => k + 1); set({ ...p, ...(p.fxLots ? {} : { avgRate: valued.avgRate }) }); }} />}
      <div className="row between mt">
        {a && !synced ? <div className="row">
          <button className="btn danger" onClick={() => { update((d) => ({ ...d, accounts: d.accounts.filter((y) => y.id !== a.id) })); onClose(); }}><Trash2 size={16} />Delete</button>
          {onDuplicate && <button className="btn" title="Open a copy as a new account (not saved until you press Save)" onClick={() => onDuplicate(duplicateOf(x, uid()))}><Copy size={16} />Duplicate</button>}
        </div>   : draft && !preset ? <span className="small muted">Copy of “{draft.name.replace(/ \(copy\)$/, '')}” · account number not copied</span> : <span />}
        <button className="btn primary" disabled={!canSave} onClick={() => { if (synced) { saveSynced(); return; } const { needsBalance, ...rest } = x; const fx = isFx(x); const y: Account = syncLoan({ ...withPortfolio(rest as Account, portfolioOf(x)), name: x.name.trim() || loanName(dir, x.loan?.counterparty ?? '') || x.name, ...(fx ? { balance: idrValue({ ...valued, fxBalance: x.fxBalance }, settings) } : { currency: undefined, fxBalance: undefined }), group: x.group?.trim() || undefined, owner: x.owner?.trim() || undefined, opened: normYear(x.opened), updatedAt: today(), ...(needsBalance && !balTouched && !(fx ? x.fxBalance : x.balance) ? { needsBalance: true } : {}) }); update((d) => ({ ...d, accounts: a ? d.accounts.map((z) => (z.id === y.id ? y : z)) : [...d.accounts, y] })); onClose(); }}>Save</button>
      </div>
    </Modal>
  );
}

/** Editable year cell: type a year (blank clears). */
function YearCell({ value, onSave }: { value?: string; onSave?: (y?: string) => void }) {
  const [v, setV] = useState(value?.slice(0, 4) ?? '');
  const [focus, setFocus] = useState(false);
  const commit = () => {
    setFocus(false);
    const old = value?.slice(0, 4) ?? '';
    if (v.trim() === '') { if (old) onSave?.(undefined); return; }          // empty box clears
    const y = normYear(v);
    if (!y || v.length !== 4) { setV(old); toast(`Use a 4-digit year between 1950 and ${new Date().getFullYear()}`); return; } // invalid: keep the old year
    if (y !== old) onSave?.(y);
  };
  return <input className={`input year-in ${!v && !focus ? 'empty' : ''}`} inputMode="numeric" maxLength={4} placeholder="add" value={focus ? v : value?.slice(0, 4) ?? ''}
    onFocus={() => { setFocus(true); setV(value?.slice(0, 4) ?? ''); }} onChange={(e) => setV(e.target.value.replace(/\D/g, ''))} onBlur={commit}
    onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { setV(value?.slice(0, 4) ?? ''); (e.target as HTMLInputElement).blur(); } }} aria-label="Year opened" title="Year opened / first bought" />;
}

function WealthTable({ data, by, reveal, cur, update, onBulk, onEdit, setAccountYear, setHoldingYear }: { data: ViewProps['data']; by: GroupBy; reveal: boolean; cur: string; update: ViewProps['update']; onBulk: (ids: string[]) => void; onEdit: (a: Account) => void; setAccountYear: (id: string, y?: string) => void; setHoldingYear: (id: string, y?: string) => void }) {
  const [sortBy, setSortBy] = useState<null | 'last' | 'mom'>(null); // biggest rise first, inside each group
  const chg = useMemo(() => { const m = new Map<string, ReturnType<typeof accountChange>>(); return (a: Account) => { let c = m.get(a.id); if (!c) m.set(a.id, c = accountChange(a)); return c; }; }, [data.accounts]);
  const sections = sectionsOf(by, data.accounts).map((g) => (sortBy ? { ...g, list: [...g.list].sort((x, z) => (chg(z)[sortBy]?.pct ?? -Infinity) - (chg(x)[sortBy]?.pct ?? -Infinity)) } : g));
  const sel = useSelection(useMemo(() => sections.flatMap((g) => g.list.map((a) => a.id)), [sections.map((g) => g.list.map((a) => a.id).join()).join('|')])); // eslint-disable-line react-hooks/exhaustive-deps
  const [ask, setAsk] = useState<null | 'portfolio' | 'owner' | 'group'>(null);
  const pfs = portfolioList(data.settings);
  const build = (ids: Set<string> | null) => accountsSpec(data, ids, cur);
  const patch = (fn: (a: Account) => Account, msg: string) => { const ids = new Set(sel.selected); update((d) => ({ ...d, accounts: d.accounts.map((a) => (ids.has(a.id) ? fn(a) : a)) })); toast(`${msg}: ${ids.size} account${ids.size === 1 ? '' : 's'} ✓`); };
  const del = () => {
    const mine = data.accounts.filter((a) => sel.isSel(a.id) && !a.synced), skipped = sel.count - mine.length;
    if (!mine.length) { toast('Synced app accounts cannot be deleted here: remove the connection in Connections'); return; }
    if (!confirm(`Delete ${mine.length} account${mine.length === 1 ? '' : 's'}?${skipped ? ` ${skipped} synced app account${skipped === 1 ? ' is' : 's are'} not deleted (manage them in Connections).` : ''} This cannot be undone.`)) return;
    const ids = new Set(mine.map((a) => a.id));
    update((d) => ({ ...d, accounts: d.accounts.filter((a) => !ids.has(a.id)) })); sel.clear(); toast(`Deleted ${ids.size} account${ids.size === 1 ? '' : 's'}`);
  };
  const actions: BarAction[] = [
    { key: 'pf', label: 'Move to portfolio…', onClick: () => setAsk('portfolio') },
    { key: 'owner', label: 'Set owner…', onClick: () => setAsk('owner') },
    { key: 'group', label: 'Set group / bank…', onClick: () => setAsk('group') },
    { key: 'spt-yes', label: 'Lapor di SPT: Ya', onClick: () => patch((a) => withSptInclude(a, true), 'Lapor di SPT: Ya') },
    { key: 'spt-no', label: 'Lapor di SPT: Tidak', onClick: () => patch((a) => withSptInclude(a, false), 'Lapor di SPT: Tidak') },
    { key: 'bulk', label: 'Bulk edit', icon: <Table2 size={14} />, onClick: () => onBulk(data.accounts.filter((a) => sel.isSel(a.id)).map((a) => a.id)), disabled: !sel.count },
    ...exportActions(sel, build),
    { key: 'del', label: 'Delete', icon: <Trash2 size={14} />, danger: true, onClick: del },
  ];
  const rate = data.settings.usdIdr;
  const hs: { h: Holding; v: number; pl: number | null }[] = data.holdings.map((h) => { const v = valueIDR(h, rate), c = costIDR(h, rate); return { h, v, pl: c > 0 ? (v - c) / c : null }; }).sort((a, z) => z.v - a.v);
  return (
    <>
      <Card title="Accounts" className="mt" action={<TableTools sel={sel} build={build} />}>
        <SelScope sel={sel}>
        <SelectionBar sel={sel} noun="Accounts" actions={actions} />
        <div className="scroll-x"><Table className="table wealth-table" primary={9}>
          <thead><tr><th className="sel-col"><SelHead sel={sel} label="Select all accounts" /></th><th>Account</th><th className="hide-m">{by === 'bank' ? 'Type' : 'Bank / app'}</th><th className="hide-m">Account no.</th><th>Currency</th><th>Since</th><th className="hide-m">Age</th><th className="r">Interest</th><th className="hide-m">Duration</th><th className="r">Balance</th><th className="r sortable" aria-sort={sortBy === 'last' ? 'descending' : 'none'}><button className="linklike" onClick={() => setSortBy(sortBy === 'last' ? null : 'last')} title="Change since the previous update (click to sort)">Δ last{sortBy === 'last' ? ' ↓' : ''}</button></th><th className="r hide-m sortable" aria-sort={sortBy === 'mom' ? 'descending' : 'none'}><button className="linklike" onClick={() => setSortBy(sortBy === 'mom' ? null : 'mom')} title="Change since the end of last month (click to sort)">Δ MoM{sortBy === 'mom' ? ' ↓' : ''}</button></th><th className="hide-m">Updated</th></tr></thead>
          <tbody>{sections.map((g) => [
            <tr key={'g-' + g.name} className="group-row"><td className="sel-col"><input type="checkbox" className="sel-box" aria-label={`Select group ${g.name}`} checked={g.list.every((a) => sel.isSel(a.id))} onChange={() => sel.toggleGroup(g.list.map((a) => a.id))} /></td><td colSpan={8}><b>{g.name}</b> <span className="small muted">· {g.list.length}{(g as any).native != null ? ` · ${fmtFx((g as any).native, (g as any).code)}` : ''}{(g as any).code !== 'USD' ? ` · ≈ ${usdOf(data.settings, g.total)}` : ''}</span></td><td className={`r ${g.total < 0 ? 'neg' : ''}`} style={{ whiteSpace: 'nowrap' }}><b>{money(g.total)}</b></td><td /><td className="hide-m" /><td className="hide-m" /></tr>,
            ...g.list.map((a) => (
            <tr key={a.id} className={sel.isSel(a.id) ? 'picked' : ''} {...sel.press(a.id)}>
              <td className="sel-col"><SelBox sel={sel} id={a.id} label={a.name} /></td>
              <td><button className="linklike" onClick={() => onEdit(a)}>{a.name}</button><OwnerTag a={a} />{a.synced && <span className="small muted"> · synced</span>}</td>
              <td className="small hide-m">{by === 'bank' ? <>{KIND_LABEL[a.kind]}{a.assetClass && a.kind !== 'debt' ? ` · ${ASSUMPTIONS[a.assetClass].label.split(' (')[0]}` : ''}</> : groupOf(a)}</td>
              <td className="small muted hide-m" style={{ whiteSpace: 'nowrap' }}><AcctNo a={a} reveal={reveal} /></td>
              <td><Ccy a={a} /></td>
              <td><YearCell value={a.opened} onSave={(y) => setAccountYear(a.id, y)} /></td>
              <td className="small muted hide-m">{ageLabel(a.opened)}</td>
              <td className="r small" style={{ whiteSpace: 'nowrap' }}>{a.interestRate != null ? `${a.interestRate}%` : <span className="muted">—</span>}</td>
              <td className="small hide-m" style={{ whiteSpace: 'nowrap' }}>{a.tenorMonths || a.maturity ? <>{a.tenorMonths ? fmtTenor(a.tenorMonths) : ''}{a.maturity && <span className="muted"> {a.tenorMonths ? '· ' : ''}{maturityLabel(a.maturity).split(' · ')[0]}</span>}</> : <span className="muted">—</span>}</td>
              <td className={`r ${a.kind === 'debt' ? 'neg' : ''}`} style={{ whiteSpace: 'nowrap' }}><Bal a={a} s={data.settings} block /></td>
              <td className={`r small ${deltaTone(chg(a).last?.pct, a.kind === 'debt')}`} data-col="dlast" style={{ whiteSpace: 'nowrap' }} title={chg(a).last ? `${money(chg(a).last!.abs)} since ${fmtDate(chg(a).last!.from)}` : undefined}>{deltaText(chg(a).last?.pct) || <span className="muted">—</span>}</td>
              <td className={`r small hide-m ${deltaTone(chg(a).mom?.pct, a.kind === 'debt')}`} data-col="dmom" style={{ whiteSpace: 'nowrap' }} title={chg(a).mom ? `${money(chg(a).mom!.abs)} since ${fmtDate(chg(a).mom!.from)}` : undefined}>{deltaText(chg(a).mom?.pct) || <span className="muted">—</span>}</td>
              <td className="small muted hide-m" style={{ whiteSpace: 'nowrap' }}>{a.updatedAt ? fmtDate(a.updatedAt) : '—'}</td>
            </tr>))])}</tbody>
        </Table></div>
        </SelScope>
        {ask === 'portfolio' && <PickModal title="Move to portfolio" label="Portfolio" options={pfs.map((p) => [p.id, p.name])} initial={cur === 'all' ? MAIN : cur} confirm="Move" note="Synced app accounts move too." onClose={() => setAsk(null)} onApply={(pid) => { patch((a) => withPortfolio(a, pid), `Moved to “${pfs.find((p) => p.id === pid)?.name}”`); sel.clear(); }} />}
        {ask === 'owner' && <PickModal title="Set owner" label="Owner (pemilik)" suggestions={ownerList(data)} confirm="Set owner" onClose={() => setAsk(null)} onApply={(v) => patch((a) => ({ ...a, owner: v || undefined }), v ? `Owner “${v}”` : 'Owner cleared')} />}
        {ask === 'group' && <PickModal title="Set group / bank" label="Bank / app" suggestions={knownGroups(data.accounts.map((a) => groupOf(a)).filter((g) => g && g !== 'Other'))} allowEmpty confirm="Set group" note="Leave empty to clear the group." onClose={() => setAsk(null)} onApply={(v) => patch((a) => ({ ...a, group: v || undefined }), v ? `Group “${v}”` : 'Group cleared')} />}
      </Card>
      {hs.length > 0 && <HoldingsTable hs={hs} data={data} update={update} setHoldingYear={setHoldingYear} />}
    </>
  );
}

/** Portfolio positions with tick boxes: Export, and Delete for the ones you entered by hand (positions from a connected app are managed in Connections). */
function HoldingsTable({ hs, data, update, setHoldingYear }: { hs: { h: Holding; v: number; pl: number | null }[]; data: ViewProps['data']; update: ViewProps['update']; setHoldingYear: (id: string, y?: string) => void }) {
  const sel = useSelection(useMemo(() => hs.map((x) => x.h.id), [hs.map((x) => x.h.id).join()])); // eslint-disable-line react-hooks/exhaustive-deps
  const build = (ids: Set<string> | null) => holdingsSpec({ ...data, holdings: hs.map((x) => x.h) }, ids);
  const del = () => {
    const mine = data.holdings.filter((h) => sel.isSel(h.id) && h.source === 'manual'), skipped = sel.count - mine.length;
    if (!mine.length) { toast('Positions from a connected app are managed in Connections'); return; }
    if (!confirm(`Delete ${mine.length} position${mine.length === 1 ? '' : 's'} you entered by hand?${skipped ? ` ${skipped} synced position${skipped === 1 ? ' is' : 's are'} kept (manage them in Connections).` : ''}`)) return;
    const ids = new Set(mine.map((h) => h.id));
    update((d) => syncAccounts({ ...d, holdings: d.holdings.filter((h) => !ids.has(h.id)) })); sel.clear(); toast(`Deleted ${ids.size} position${ids.size === 1 ? '' : 's'}`);
  };
  return (
    <>
      <Card title="Portfolio positions" className="mt" action={<TableTools sel={sel} build={build} />}>
          <SelScope sel={sel}>
          <SelectionBar sel={sel} noun="Positions" actions={[...exportActions(sel, build), { key: 'del', label: 'Delete manual positions', icon: <Trash2 size={14} />, danger: true, onClick: del }]} />
          <div className="scroll-x"><Table primary={6} className="table wealth-table">
            <thead><tr><th className="sel-col"><SelHead sel={sel} label="Select all positions" /></th><th>Symbol</th><th className="hide-m">Name</th><th className="hide-m">Broker</th><th>Since</th><th className="hide-m">Age</th><th className="r">Value</th><th className="r">P/L</th></tr></thead>
            <tbody>{hs.map(({ h, v, pl }) => (
              <tr key={h.id} className={`${h.excluded ? 'muted' : ''} ${sel.isSel(h.id) ? 'picked' : ''}`} {...sel.press(h.id)}>
                <td className="sel-col"><SelBox sel={sel} id={h.id} label={h.symbol} /></td>
                <td><b>{h.symbol}</b></td>
                <td className="small hide-m" style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{h.name}</td>
                <td className="small hide-m">{SOURCE_LABEL[h.source]}</td>
                <td><YearCell value={h.opened} onSave={(y) => setHoldingYear(h.id, y)} /></td>
                <td className="small muted hide-m">{ageLabel(h.opened)}</td>
                <td className="r" style={{ whiteSpace: 'nowrap' }}>{money(v)}</td>
                <td className={`r ${pl == null ? 'muted' : pl >= 0 ? 'pos' : 'neg'}`}>{pl == null ? '—' : `${pl >= 0 ? '+' : ''}${(pl * 100).toFixed(1)}%`}</td>
              </tr>))}</tbody>
          </Table></div>
          </SelScope>
      </Card>
    </>
  );
}

function ByYear({ data }: { data: ViewProps['data'] }) {
  const rows = useMemo(() => wealthByYear(data), [data]);
  const known = rows.filter((r) => r.year !== 'unknown');
  const unknown = rows.find((r) => r.year === 'unknown');
  const totalAssets = rows.reduce((s, r) => s + r.assets, 0) || 1;
  const max = Math.max(1, ...rows.map((r) => Math.max(r.assets, r.debt)));
  return (
    <Card title={<><CalendarDays size={17} style={{ verticalAlign: -3 }} /> Portfolio by year opened</>} className="mt" action={known.length ? <ExportMenu build={() => yearSpec(data)} /> : undefined}>
      {!known.length ? <div className="small muted">No years yet. Switch to <b>Table</b> and type the year each account was opened or each position first bought (or include a <i>Since</i> column when you import data).</div> : (
        <div className="scroll-x"><Table className="table year-table">
          <thead><tr><th>Year</th><th className="hide-m">Items</th><th style={{ width: '40%' }}></th><th className="r">Assets today</th><th className="r">Share</th><th className="r">Debt</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={String(r.year)} className={r.year === 'unknown' ? 'muted' : ''}>
              <td><b>{r.year === 'unknown' ? 'No year' : r.year}</b></td>
              <td className="small hide-m" title={r.names.join(', ')}>{r.count} <span className="muted">· {r.names.slice(0, 3).join(', ')}{r.count > 3 ? '…' : ''}</span></td>
              <td><div className="ybar"><span style={{ width: `${(r.assets / max) * 100}%` }} />{r.debt > 0 && <span className="debt" style={{ width: `${(r.debt / max) * 100}%` }} />}</div></td>
              <td className="r" style={{ whiteSpace: 'nowrap' }}>{money(r.assets)}</td>
              <td className="r small">{((r.assets / totalAssets) * 100).toFixed(0)}%</td>
              <td className="r neg" style={{ whiteSpace: 'nowrap' }}>{r.debt ? `−${money(r.debt)}` : ''}</td>
            </tr>))}</tbody>
        </Table></div>
      )}
      {known.length > 0 && unknown && <div className="small muted mt-s">{unknown.count} item{unknown.count === 1 ? '' : 's'} without a year. Add them in the table view.</div>}
      <div className="small muted mt-s">Current value of what you opened or bought in each year. Synced app accounts are counted per position.</div>
    </Card>
  );
}

const PF_COLORS = ['#2563eb', '#16a34a', '#d97706', '#dc2626', '#7c3aed', '#0891b2'];
/** All portfolios side by side; tap one to switch to it. */
function PortfoliosCard({ data, onPick }: { data: ViewProps['data']; onPick: (v: string) => void }) {
  const rows = useMemo(() => portfolioTotals(data), [data]);
  const sum = (k: 'assets' | 'debt' | 'net' | 'count') => rows.reduce((s, r) => s + r[k], 0);
  return (
    <Card title="Portfolios" className="mt" action={<span className="small muted">tap one to open it</span>}>
      <div className="scroll-x"><Table primary={3} className="table pf-table">
        <thead><tr><th>Portfolio</th><th className="r hide-m">Assets</th><th className="r hide-m">Debt</th><th className="r">Net worth</th><th className="r">Share</th><th className="r hide-m">Accounts</th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.id} className="clickable" onClick={() => onPick(r.id)}>
            <td><button className="linklike"><Dot c={r.color} />{r.name}</button></td>
            <td className="r hide-m">{money(r.assets)}</td><td className="r hide-m neg">{r.debt ? money(r.debt) : '—'}</td>
            <td className={`r ${r.net < 0 ? 'neg' : ''}`}><b>{money(r.net)}</b></td><td className="r">{Math.round(r.share * 100)}%</td><td className="r hide-m">{r.count}</td>
          </tr>))}
          <tr className="group-row"><td><b>Total</b></td><td className="r hide-m">{money(sum('assets'))}</td><td className="r hide-m neg">{sum('debt') ? money(sum('debt')) : '—'}</td><td className="r"><b>{money(sum('net'))}</b></td><td className="r">100%</td><td className="r hide-m">{sum('count')}</td></tr>
        </tbody>
      </Table></div>
    </Card>
  );
}

/** Create / rename / delete a portfolio and tick which accounts are in it (synced app accounts too). */
function PortfolioModal({ data, start, update, onSaved, onDeleted, onClose }: { data: ViewProps['data']; start: string; update: ViewProps['update']; onSaved: (id: string) => void; onDeleted: () => void; onClose: () => void }) {
  const cur = portfolioList(data.settings).find((p) => p.id === start);
  const [id] = useState(() => cur?.id ?? uid());
  const [name, setName] = useState(cur?.name ?? '');
  const [color, setColor] = useState(cur?.color);
  const [sel, setSel] = useState<Set<string>>(() => new Set(data.accounts.filter((a) => cur && portfolioOf(a) === id).map((a) => a.id)));
  const toggle = (k: string) => setSel((x) => { const n = new Set(x); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const clean = name.trim();
  const taken = portfolioList(data.settings).some((p) => p.id !== id && p.name.toLowerCase() === clean.toLowerCase());
  const save = () => {
    update((d) => {
      const before = new Set(d.accounts.filter((a) => portfolioOf(a) === id).map((a) => a.id));
      const out = savePortfolio(d, { id, name: clean, ...(color ? { color } : {}) });
      // ticked → here; unticked members → back to Personal
      return { ...out, accounts: assignPortfolio(assignPortfolio(out.accounts, new Set([...before].filter((k) => !sel.has(k))), MAIN), sel, id) };
    });
    toast(`Portfolio “${clean}” saved: ${sel.size} account${sel.size === 1 ? '' : 's'} ✓`);
    onSaved(id); onClose();
  };
  const del = () => {
    if (!confirm(`Delete portfolio “${cur!.name}”? Its ${sel.size} account${sel.size === 1 ? '' : 's'} move to Personal.`)) return;
    update((d) => deletePortfolio(d, id)); toast('Portfolio deleted'); onDeleted(); onClose();
  };
  const label = (a: Account) => portfolioList(data.settings).find((p) => p.id === portfolioOf(a))?.name;
  return (
    <Modal title={cur ? `Portfolio · ${cur.name}` : 'New portfolio'} onClose={onClose} wide>
      <div className="form">
        <Field label="Name"><input className="input" autoFocus value={name} placeholder="e.g. Family, Business, Retirement" onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Colour (optional)"><div className="row" style={{ gap: 6, alignItems: 'center', minHeight: 38 }}>
          {PF_COLORS.map((c) => <button key={c} type="button" className={`pf-swatch ${color === c ? 'on' : ''}`} style={{ background: c }} aria-label={`Colour ${c}`} onClick={() => setColor(color === c ? undefined : c)} />)}</div></Field>
      </div>
      {taken && <div className="small warn-text mt-s">A portfolio called “{clean}” already exists.</div>}
      <div className="small muted mt-s">Tick the accounts that belong here{cur ? '' : ' (you can also do this later: Edit an account, or Bulk edit)'}. An account lives in one portfolio; unticking moves it back to Personal.</div>
      <div className="mt-s" style={{ maxHeight: '40vh', overflow: 'auto' }}>
        {data.accounts.map((a) => (
          <label key={a.id} className="mu-row" style={{ cursor: 'pointer' }}>
            <input type="checkbox" checked={sel.has(a.id)} onChange={() => toggle(a.id)} />
            <div className="grow" style={{ minWidth: 0 }}><div style={{ fontWeight: 600 }}>{a.name}</div>
              <div className="small muted">{KIND_LABEL[a.kind]}{a.synced ? ' · synced' : ''}{!sel.has(a.id) && portfolioOf(a) !== id ? ` · in ${label(a)}` : ''}</div></div>
            <div className="small">{a.needsBalance ? <NoBal /> : money(signed(a))}</div>
          </label>))}
        {!data.accounts.length && <div className="small muted">No accounts yet.</div>}
      </div>
      <div className="row between mt" style={{ alignItems: 'center' }}>
        {cur && cur.id !== MAIN ? <button className="btn danger" onClick={del}><Trash2 size={16} />Delete</button> : <span className="small muted">{cur ? 'Personal can be renamed, not deleted' : ''}</span>}
        <div className="row" style={{ gap: 8 }}><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!clean || taken} onClick={save}>Save portfolio</button></div>
      </div>
    </Modal>
  );
}
