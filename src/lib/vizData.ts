/**
 * The "Visualize" catalog: everything FinPlan's data can show, one entry per view (pure functions, no React, so they can be unit tested).
 * Every build returns one shape: categories × series (most charts) or points (scatter). Percentages are fractions (0.05 = 5%).
 * Account numbers never appear: every label goes through maskNumbers.
 */
import type { AppData } from './types';
import type { ExportSpec } from './tableExport';
import { addDays, addMonths, fmtDate, monthKey, monthLabel, today } from './format';
import { balances, budgetStatus, byCategory, monthly } from './analytics';
import { dataAsOf, scopeData } from './growth';
import { MAIN, ownerOf, portfolioList, portfolioOf, portfolioTotals } from './portfolios';
import { allocation, ASSUMPTIONS, classOf, portfolioStats, quantile, simulate } from './risk';
import { portfolioContribution } from './projection';
import { exposure } from './fx';
import { costIDR, valueIDR } from './holdings';
import { groupOf } from './institutions';
import { loansOf } from './loans';
import { buildSpt, defaultTaxYear } from './spt';
import { maskNumbers } from './spotlight';
import type { Calendar } from './breadth';

export type Group = 'Wealth' | 'Growth' | 'Risk' | 'Cash flow' | 'Markets' | 'Loans' | 'Tax';
export const GROUPS: Group[] = ['Wealth', 'Growth', 'Risk', 'Cash flow', 'Markets', 'Loans', 'Tax'];
export type Kind = 'line' | 'bar' | 'stacked' | 'donut' | 'treemap' | 'heatmap' | 'scatter' | 'waterfall' | '3d-bars' | '3d-surface' | '3d-scatter' | '3d-tower';
export interface VizPoint { name: string; ret: number; value: number; weight: number; vol: number }
export interface VizData {
  unit: 'IDR' | '%';
  cats: string[];
  series: { name: string; values: (number | null)[] }[];
  points?: VizPoint[];
  note?: string;
  empty?: string; // why there is nothing to draw
}
export interface VizOpts { pid?: string; owner?: string; months?: number; breadth?: Calendar | null }
export interface Viz { id: string; title: string; group: Group; kinds: Kind[]; build: (d: AppData, o?: VizOpts) => VizData }

const none = (empty: string, unit: VizData['unit'] = 'IDR'): VizData => ({ unit, cats: [], series: [], empty });
const matrix = (cats: string[], series: VizData['series'], empty: string, unit: VizData['unit'] = 'IDR', note?: string): VizData =>
  cats.length && series.some((s) => s.values.some((v) => v)) ? { unit, cats, series, note } : none(empty, unit);
/** One series from [label, value] pairs, biggest first; zero and negative values are left out. */
const ranked = (pairs: [string, number][], name: string, empty: string): VizData => {
  const p = pairs.filter(([, v]) => v > 0).sort((a, z) => z[1] - a[1]);
  return matrix(p.map(([k]) => k), [{ name, values: p.map(([, v]) => v) }], empty);
};
const sumBy = <T,>(xs: T[], key: (x: T) => string, value: (x: T) => number): [string, number][] => {
  const m = new Map<string, number>();
  for (const x of xs) m.set(key(x), (m.get(key(x)) || 0) + value(x));
  return [...m];
};

const scoped = (d: AppData, o: VizOpts) => scopeData(d, o.pid || 'all', o.owner);
const since = (o: VizOpts) => (o.months ? addMonths(today(), -o.months) : '');
const assetsOf = (d: AppData, o: VizOpts) => scoped(d, o).accounts.filter((a) => a.kind !== 'debt' && a.balance > 0);
/** Transactions of the accounts in scope, inside the date range. */
const txnsOf = (d: AppData, o: VizOpts) => {
  const all = (!o.pid || o.pid === 'all') && (!o.owner || o.owner === 'all'), ids = new Set(scoped(d, o).accounts.map((a) => a.id)), from = since(o);
  return d.txns.filter((t) => t.type !== 'transfer' && t.date >= from && (all || ids.has(t.account)));
};

/** Assets / debt on every date known: today's balances, each account reading, and the saved snapshots (not split by owner). */
function netPoints(d: AppData, o: VizOpts) {
  const s = scoped(d, o), m = new Map<string, { assets: number; debt: number }>();
  const at = (accounts: AppData['accounts']) => { const b = balances(accounts); return { assets: b.assets, debt: b.liabilities }; };
  for (const date of new Set(s.accounts.flatMap((a) => a.history?.map((p) => p.d) || []))) m.set(date, at(dataAsOf(s, date).accounts));
  if (!o.owner || o.owner === 'all') for (const x of d.snapshots) {
    const p = !o.pid || o.pid === 'all' ? { assets: x.assets, debt: x.liabilities } : x.byPortfolio?.[o.pid];
    if (p) m.set(x.date, { assets: p.assets, debt: p.debt });
  }
  if (s.accounts.length) m.set(today(), at(s.accounts));
  const from = since(o);
  return [...m].filter(([date]) => date >= from).sort(([a], [z]) => a.localeCompare(z)).map(([date, v]) => ({ date, ...v, net: v.assets - v.debt }));
}
/** The last point of each month. */
const byMonth = <T extends { date: string }>(pts: T[]) => [...new Map(pts.map((p) => [monthKey(p.date), p]))];

const NO_ACCOUNTS = 'Add an account in Portfolio first.';
const NO_TXNS = 'No income or expense transactions in this range yet.';
const NO_HOLDINGS = 'No investment positions yet: connect an app or import holdings in Connections.';

/** Top `n` categories per month (the rest folded into "Other"). */
function categoryMonths(d: AppData, o: VizOpts, n = 7): VizData {
  const ex = txnsOf(d, o).filter((t) => t.type === 'expense');
  const months = [...new Set(ex.map((t) => monthKey(t.date)))].sort();
  const top = sumBy(ex, (t) => t.category, (t) => t.amount).sort((a, z) => z[1] - a[1]).map(([k]) => k);
  const names = top.length > n + 1 ? top.slice(0, n) : top;
  const row = (name: string, has: (c: string) => boolean) => ({ name, values: months.map((m) => ex.filter((t) => monthKey(t.date) === m && has(t.category)).reduce((s, t) => s + t.amount, 0)) });
  const series = names.map((c) => row(c, (x) => x === c));
  if (top.length > names.length) series.push(row('Everything else', (x) => !names.includes(x)));
  return matrix(months.map(monthLabel), series, NO_TXNS);
}

function points(d: AppData, o: VizOpts): VizPoint[] {
  const list = scoped(d, o).holdings.filter((h) => !h.excluded && h.qty > 0), rate = d.settings.usdIdr;
  const total = list.reduce((s, h) => s + valueIDR(h, rate), 0);
  return list.map((h) => {
    const value = valueIDR(h, rate), cost = costIDR(h, rate);
    return { name: h.symbol, value, ret: cost ? (value - cost) / cost : 0, weight: total ? value / total : 0, vol: ASSUMPTIONS[h.assetClass].vol };
  });
}

const PCTS = [0.1, 0.25, 0.5, 0.75, 0.9], YEARS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
function monteCarlo(d: AppData, o: VizOpts): VizData {
  const st = portfolioStats(scoped(d, o).accounts);
  if (!st.total) return none('Add assets in Portfolio to project them.');
  const allOwners = !o.owner || o.owner === 'all';
  const ids = !o.pid || o.pid === 'all' ? portfolioList(d.settings).map((p) => p.id) : [o.pid];
  const monthlyAdd = allOwners ? ids.reduce((s, id) => s + portfolioContribution(d, id).monthly, 0) : 0;
  const runs = simulate({ start: st.total, monthly: monthlyAdd, ret: st.mu, vol: st.sigma, checkpoints: YEARS.map((y) => y * 12), sims: 1000 });
  return matrix(['Now', ...YEARS.map((y) => `${y}y`)], PCTS.map((p) => ({ name: `P${p * 100}`, values: [st.total, ...runs.map((r) => quantile(r, p))] })), 'Nothing to project.', 'IDR',
    `1.000 simulated paths from your allocation (expected ${(st.mu * 100).toFixed(1)}% a year, volatility ${(st.sigma * 100).toFixed(1)}%)${monthlyAdd ? ' plus planned monthly contributions' : ''}. Not a forecast.`);
}

const loanRows = (d: AppData, o: VizOpts) => { const l = loansOf(scoped(d, o).accounts); return [...l.to.rows, ...l.from.rows, ...l.cards.rows].filter((r) => r.account.balance > 0); };
/** Lent / borrowed rupiah per label. */
function lentBorrowed(rows: ReturnType<typeof loanRows>, cats: string[], label: (r: ReturnType<typeof loanRows>[number]) => string | undefined, empty: string) {
  const side = (dir: 'to' | 'from') => cats.map((c) => rows.filter((r) => r.direction === dir && label(r) === c).reduce((s, r) => s + r.account.balance, 0));
  return matrix(cats, [{ name: 'Lent (piutang)', values: side('to') }, { name: 'Borrowed (utang)', values: side('from') }], empty);
}

const def = (id: string, group: Group, title: string, kinds: Kind[], build: (d: AppData, o: VizOpts) => VizData): Viz =>
  ({ id, group, title, kinds, build: (d, o = {}) => tidy(build(d, o)) });
/** Mask anything that looks like an account number, and never let NaN / Infinity through. */
const tidy = (v: VizData): VizData => ({
  ...v,
  cats: v.cats.map(maskNumbers),
  series: v.series.map((s) => ({ name: maskNumbers(s.name), values: s.values.map((x) => (x == null || !isFinite(x) ? null : x)) })),
  points: v.points?.map((p) => ({ ...p, name: maskNumbers(p.name) })),
});

const SHARE: Kind[] = ['donut', 'bar', 'treemap'];

export const VIZ: Viz[] = [
  def('networth', 'Wealth', 'Net worth over time', ['line', 'bar'], (d, o) => {
    const p = netPoints(d, o);
    return matrix(p.map((x) => fmtDate(x.date)), [{ name: 'Net worth', values: p.map((x) => x.net) }], NO_ACCOUNTS);
  }),
  def('assets-debt-time', 'Wealth', 'Assets vs debt over time', ['line', 'bar', '3d-bars'], (d, o) => {
    const p = byMonth(netPoints(d, o));
    return matrix(p.map(([m]) => monthLabel(m)), [{ name: 'Assets', values: p.map(([, x]) => x.assets) }, { name: 'Debt', values: p.map(([, x]) => x.debt) }], NO_ACCOUNTS);
  }),
  def('assets-debt', 'Wealth', 'Assets vs debt by portfolio', ['3d-tower', 'bar'], (d, o) => {
    const rows = portfolioTotals(scoped(d, o)).filter((p) => p.assets || p.debt);
    return matrix(rows.map((p) => p.name), [{ name: 'Assets', values: rows.map((p) => p.assets) }, { name: 'Debt', values: rows.map((p) => p.debt) }], NO_ACCOUNTS);
  }),
  def('alloc-class', 'Wealth', 'Allocation by asset class', SHARE, (d, o) =>
    ranked(allocation(scoped(d, o).accounts).rows.map((r) => [r.label, r.value]), 'Value', NO_ACCOUNTS)),
  def('alloc-class-time', 'Wealth', 'Allocation by class per month', ['3d-bars', 'stacked', 'heatmap'], (d, o) => {
    const s = scoped(d, o), from = monthKey(since(o) || '0000-00');
    const months = [...new Set([...s.accounts.flatMap((a) => a.history?.map((p) => monthKey(p.d)) || []), monthKey(today())])].filter((m) => m >= from).sort();
    const per = months.map((m) => allocation(m === monthKey(today()) ? s.accounts : dataAsOf(s, addDays(addMonths(`${m}-01`, 1), -1)).accounts).rows);
    const classes = [...new Set(per.flatMap((r) => r.map((x) => x.label)))];
    return matrix(months.map(monthLabel), classes.map((c) => ({ name: c, values: per.map((r) => r.find((x) => x.label === c)?.value || 0) })), NO_ACCOUNTS);
  }),
  def('alloc-currency', 'Wealth', 'Currency exposure', SHARE, (d, o) =>
    ranked(exposure(scoped(d, o), valueIDR).map((r) => [r.code, r.assetsIdr]), 'Assets', NO_ACCOUNTS)),
  def('alloc-bank', 'Wealth', 'Assets by bank / app', SHARE, (d, o) => ranked(sumBy(assetsOf(d, o), groupOf, (a) => a.balance), 'Value', NO_ACCOUNTS)),
  def('alloc-owner', 'Wealth', 'Assets by owner', SHARE, (d, o) => ranked(sumBy(assetsOf(d, o), (a) => ownerOf(a, d.settings), (a) => a.balance), 'Value', NO_ACCOUNTS)),
  def('alloc-portfolio', 'Wealth', 'Assets by portfolio', SHARE, (d, o) => {
    const names = new Map(portfolioList(d.settings).map((p) => [p.id, p.name]));
    return ranked(sumBy(assetsOf(d, o), (a) => names.get(portfolioOf(a)) || names.get(MAIN)!, (a) => a.balance), 'Value', NO_ACCOUNTS);
  }),

  def('mom', 'Growth', 'Month-over-month change', ['waterfall', 'bar'], (d, o) => {
    const p = byMonth(netPoints(d, o));
    if (p.length < 2) return none('Needs balances from at least two months.');
    return matrix(['Start', ...p.slice(1).map(([m]) => monthLabel(m))], [{ name: 'Change', values: p.map(([, x], i) => (i ? x.net - p[i - 1][1].net : x.net)) }], 'No change yet.', 'IDR', 'Balance changes of net worth: deposits and withdrawals included.');
  }),
  def('goals', 'Growth', 'Goals progress', ['stacked', 'bar'], (d, o) => {
    const g = d.goals.filter((x) => !o.pid || o.pid === 'all' || (x.portfolio || MAIN) === o.pid);
    return matrix(g.map((x) => x.name), [{ name: 'Saved', values: g.map((x) => x.current) }, { name: 'Still to go', values: g.map((x) => Math.max(0, x.target - x.current)) }], 'No goals yet: add one in Plan & Goals.');
  }),

  def('mc-fan', 'Risk', 'Monte Carlo projection', ['line', '3d-surface', 'heatmap'], monteCarlo),
  def('holdings', 'Risk', 'Holdings: return, value, volatility', ['scatter', '3d-scatter'], (d, o) => {
    const p = points(d, o);
    return p.length ? { unit: 'IDR', cats: [], series: [], points: p, note: 'Volatility is the long-run assumption for the asset class, not measured from prices.' } : none(NO_HOLDINGS);
  }),
  def('holdings-pl', 'Risk', 'Holdings: profit / loss', ['bar'], (d, o) => {
    const p = points(d, o).map((x) => ({ name: x.name, pl: x.value - x.value / (1 + x.ret) })).sort((a, z) => z.pl - a.pl);
    return matrix(p.map((x) => x.name), [{ name: 'Unrealised profit / loss', values: p.map((x) => x.pl) }], NO_HOLDINGS);
  }),

  def('cashflow', 'Cash flow', 'Income vs expense by month', ['bar', 'line', '3d-bars'], (d, o) => {
    const t = txnsOf(d, o), first = t.reduce((m, x) => (x.date < m ? x.date : m), today());
    const n = o.months || (Number(today().slice(0, 4)) - Number(first.slice(0, 4))) * 12 + Number(today().slice(5, 7)) - Number(first.slice(5, 7)) + 1;
    const rows = monthly(t, Math.max(1, n));
    const lead = rows.findIndex((r) => r.income || r.expense), used = lead < 0 ? [] : rows.slice(lead);
    return matrix(used.map((r) => monthLabel(r.month)), [{ name: 'Income', values: used.map((r) => r.income) }, { name: 'Expense', values: used.map((r) => r.expense) }], NO_TXNS);
  }),
  def('category-month', 'Cash flow', 'Expense by category per month', ['stacked', 'heatmap', '3d-bars'], (d, o) => categoryMonths(d, o)),
  def('category', 'Cash flow', 'Expense by category', SHARE, (d, o) =>
    ranked(byCategory(txnsOf(d, o), '', '9999').map((c) => [c.category, c.value]), 'Spent', NO_TXNS)),
  def('budget', 'Cash flow', 'Budget vs actual (this month)', ['bar'], (d, o) => {
    const b = budgetStatus({ ...d, txns: txnsOf(d, { ...o, months: undefined }) });
    return matrix(b.map((x) => x.category), [{ name: 'Budget', values: b.map((x) => x.limit) }, { name: 'Spent', values: b.map((x) => x.spent) }], 'No budgets yet: set them in Plan & Goals.');
  }),

  def('loans', 'Loans', 'Loans outstanding', ['bar', 'stacked'], (d, o) => {
    const r = loanRows(d, o);
    return lentBorrowed(r, [...new Set(r.map((x) => x.counterparty))], (x) => x.counterparty, 'No outstanding loans or debts.');
  }),
  def('loans-due', 'Loans', 'Loan due timeline', ['bar', 'stacked'], (d, o) => {
    const r = loanRows(d, o).filter((x) => x.due), months = [...new Set(r.map((x) => monthKey(x.due!)))].sort();
    return lentBorrowed(r, months.map(monthLabel), (x) => monthLabel(monthKey(x.due!)), 'No outstanding loan has a due date.');
  }),
  def('maturity', 'Loans', 'Deposit & bond maturity ladder', ['bar'], (d, o) => {
    const list = assetsOf(d, o).filter((a) => a.maturity && a.kind !== 'receivable' && ['deposit', 'bond', 'cash'].includes(classOf(a)!));
    const rows = sumBy(list, (a) => monthKey(a.maturity!), (a) => a.balance).sort(([a], [z]) => a.localeCompare(z));
    return matrix(rows.map(([m]) => monthLabel(m)), [{ name: 'Maturing', values: rows.map(([, v]) => v) }], 'No deposit or bond has a maturity date.');
  }),

  def('breadth', 'Markets', 'Market breadth heat (IDX)', ['heatmap', '3d-bars'], (_d, o) => {
    const c = o.breadth;
    if (!c?.dates.length) return none(c === null ? 'Loading market prices…' : 'Market prices are not loaded (they need a connection).', '%');
    return matrix(c.dates.map((x) => x.slice(5)), c.rows.map((r) => ({ name: r.name, values: r.cells })), 'Market prices are not loaded.', '%', 'Average daily return of each sector group.');
  }),

  def('spt-harta', 'Tax', 'SPT: harta by kode', SHARE, (d, o) => {
    const r = buildSpt(scopeData(d, o.pid || 'all'), defaultTaxYear(), o.owner || 'all');
    const v = ranked(sumBy(r.harta, (h) => `${h.kode} ${h.kategori}`, (h) => h.nilaiSaatIni), 'Harta', 'No assets for this tax year.');
    return v.empty ? v : { ...v, note: `Tax year ${r.year} draft; accounts without a typed 31 December value use today's balance.` };
  }),
];
export const vizById = (id: string) => VIZ.find((v) => v.id === id);

/** The chart's numbers as a table (Excel export). */
export function toSpec(v: Viz, d: VizData): ExportSpec {
  const type = d.unit === '%' ? 'percent' as const : 'money' as const;
  const base = { title: v.title, subtitle: d.note, filename: `FinPlan_${v.id}_${today()}` };
  if (d.points) return {
    ...base,
    columns: [{ key: 'name', label: 'Holding' }, { key: 'ret', label: 'Return', type: 'percent' }, { key: 'value', label: 'Value (IDR)', type: 'money' }, { key: 'weight', label: 'Weight', type: 'percent' }, { key: 'vol', label: 'Volatility (assumed)', type: 'percent' }],
    rows: d.points.map((p) => ({ ...p })),
  };
  return {
    ...base,
    columns: [{ key: 'cat', label: 'Item' }, ...d.series.map((s, i) => ({ key: `s${i}`, label: s.name, type }))],
    rows: d.cats.map((c, k) => ({ cat: c, ...Object.fromEntries(d.series.map((s, i) => [`s${i}`, s.values[k]])) })),
  };
}
