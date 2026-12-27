/**
 * Growth of a portfolio: how its balance changed between uploads and between month-ends (lib/history.ts holds the readings).
 * These are BALANCE changes (deposits and withdrawals included), so the UI calls them "change", never "return".
 */
import type { Account, AppData, BalancePoint, Snapshot } from './types';
import { addDays, monthKey, pct as fmtPct, today } from './format';
import { balances, isLiquid } from './analytics';
import { ownerData, portfolioData, portfolioList, portfolioTotals } from './portfolios';

export interface Change { abs: number; pct: number | null; from: string; to: string }
export interface MonthRow { month: string; value: number; abs: number | null; pct: number | null }
export interface UploadRow { date: string; source: string; value: number; abs: number | null; pct: number | null }
export interface SeriesPoint { date: string; total: number }

export const sign = (a: Account): 1 | -1 => (a.kind === 'debt' ? -1 : 1); // a debt lowers the total
export const ratio = (abs: number, base: number) => (base ? abs / Math.abs(base) : null);
const endOfMonth = (m: string) => `${m}-31`; // sorts after every real day of that month
const prevMonth = (m: string) => monthKey(addDays(`${m}-01`, -1));

/** Accounts in scope: one portfolio (or 'all') and one owner (or all). */
export const scopeData = (d: AppData, pid = 'all', owner?: string): AppData => ownerData(portfolioData(d, pid), owner);

/** Signed rupiah value of an account on a date (last reading on or before it), or null before its first reading. */
export function valueAsOf(a: Account, date: string): number | null {
  const p = pointAsOf(a, date);
  return p ? p.v * sign(a) : null;
}
/** The last reading of an account on or before a date (histories are sorted), if it had one by then. */
export function pointAsOf(a: Account, date: string): BalancePoint | undefined {
  let last: BalancePoint | undefined;
  for (const p of a.history || []) { if (p.d > date) break; last = p; }
  return last;
}

/** Totals on every date where any account in scope was read; each account carries its last known value forward. */
export function portfolioSeries(d: AppData, pid = 'all', owner?: string): SeriesPoint[] {
  const list = scopeData(d, pid, owner).accounts.filter((a) => a.history?.length);
  const dates = [...new Set(list.flatMap((a) => a.history!.filter((p) => !p.ro).map((p) => p.d)))].sort();
  const idx = list.map(() => -1), val = list.map(() => 0);
  return dates.map((date) => {
    let total = 0;
    list.forEach((a, i) => { const h = a.history!; while (idx[i] + 1 < h.length && h[idx[i] + 1].d <= date) { idx[i]++; val[i] = h[idx[i]].v * sign(a); } total += idx[i] >= 0 ? val[i] : 0; });
    return { date, total };
  });
}

const diff = (a: SeriesPoint, z: SeriesPoint): Change => ({ abs: z.total - a.total, pct: ratio(z.total - a.total, a.total), from: a.date, to: z.date });

/** Latest total against the total on the previous distinct upload date. */
export function changeSinceLastUpload(d: AppData, pid = 'all', owner?: string): Change | null {
  const s = portfolioSeries(d, pid, owner);
  return s.length < 2 ? null : diff(s[s.length - 2], s[s.length - 1]);
}

/** Month-end totals (the current month: latest value) with the change against the previous month-end, last `n` months. */
export function monthOverMonth(d: AppData, pid = 'all', owner?: string, n = 12, asOf = today()): MonthRow[] {
  return monthRows(portfolioSeries(d, pid, owner), asOf).slice(-n);
}
function monthRows(s: SeriesPoint[], asOf: string): MonthRow[] {
  if (!s.length) return [];
  const last = monthKey(asOf) > monthKey(s[s.length - 1].date) ? monthKey(asOf) : monthKey(s[s.length - 1].date);
  const rows: MonthRow[] = []; let m = monthKey(s[0].date), prev: number | null = null;
  for (let guard = 0; m <= last && guard < 1200; guard++, m = monthKey(addDays(`${m}-28`, 8))) {
    const upTo = s.filter((p) => p.date <= endOfMonth(m)); if (!upTo.length) continue;
    const value = upTo[upTo.length - 1].total;
    rows.push({ month: m, value, abs: prev == null ? null : value - prev, pct: prev == null ? null : ratio(value - prev, prev) });
    prev = value;
  }
  return rows;
}
/** The current month against the previous month-end (null when there is no earlier month). */
export const thisMonth = (d: AppData, pid = 'all', owner?: string, asOf = today()): MonthRow | null => {
  const r = monthOverMonth(d, pid, owner, 2, asOf).pop();
  return r && r.month === monthKey(asOf) && r.abs != null ? r : null;
};

/** Every upload date, newest first: where it came from, the total then, and the change from the upload before. */
export function uploadList(d: AppData, pid = 'all', owner?: string): UploadRow[] {
  const s = portfolioSeries(d, pid, owner), srcs = new Map<string, Set<string>>();
  for (const a of scopeData(d, pid, owner).accounts) for (const p of a.history || []) if (p.src) srcs.set(p.d, (srcs.get(p.d) || new Set()).add(p.src));
  return s.map((p, i) => ({ date: p.date, source: [...(srcs.get(p.date) || [])].join(', '), value: p.total, abs: i ? p.total - s[i - 1].total : null, pct: i ? ratio(p.total - s[i - 1].total, s[i - 1].total) : null })).reverse();
}

/** One account: change since its previous reading, and against the previous month-end. */
export function accountChange(a: Account, asOf = today()): { last: Change | null; mom: Change | null } {
  const h = (a.history || []).filter((p) => !p.ro), z = h[h.length - 1];
  if (!z) return { last: null, mom: null };
  const p = h[h.length - 2], mEnd = h.filter((x) => x.d <= endOfMonth(prevMonth(monthKey(asOf)))).pop();
  const ch = (b: { d: string; v: number }): Change => ({ abs: z.v - b.v, pct: ratio(z.v - b.v, b.v), from: b.d, to: z.d });
  return { last: p ? ch(p) : null, mom: mEnd && mEnd.d < z.d ? ch(mEnd) : null };
}

/** "▲ +2.4%" / "▼ −1.1%" (null → ""); `tone` for the CSS class (debts: more is worse, pass `invert`). */
export function deltaText(p: number | null | undefined): string {
  if (p == null || !isFinite(p)) return '';
  if (Math.abs(p) < 0.00005) return '• 0.0%';
  return `${p > 0 ? '▲ +' : '▼ −'}${fmtPct(Math.abs(p))}`;
}
export const deltaTone = (p: number | null | undefined, invert = false): 'pos' | 'neg' | '' => (p == null || Math.abs(p) < 0.00005 ? '' : (p > 0) !== invert ? 'pos' : 'neg');

/** The data as it stood on `date`: accounts at their last reading then (accounts not yet read are left out). */
export function dataAsOf(d: AppData, date: string): AppData {
  const accounts = d.accounts.flatMap((a) => { const h = pointAsOf(a, date); return h ? [{ ...a, balance: h.v, fxBalance: h.fx ?? a.fxBalance }] : []; });
  return { ...d, accounts };
}
export const portfolioBreakdown = (d: AppData): NonNullable<Snapshot['byPortfolio']> => Object.fromEntries(portfolioTotals(d).map((p) => [p.id, { assets: Math.round(p.assets), debt: Math.round(p.debt), net: Math.round(p.net) }]));

/** First load of a new month: a month-end snapshot of the previous month, rebuilt from the account histories (skipped when that month already has one). */
export function autoMonthSnapshot(d: AppData, now = today()): AppData {
  const end = addDays(`${monthKey(now)}-01`, -1), past = dataAsOf(d, end);
  if (!past.accounts.length || d.snapshots.some((s) => monthKey(s.date) === monthKey(end))) return d;
  const b = balances(past.accounts);
  const snap: Snapshot = { date: end, netWorth: b.netWorth, assets: b.assets, liabilities: b.liabilities, liquid: past.accounts.filter(isLiquid).reduce((s, a) => s + a.balance, 0), weekIncome: 0, weekExpense: 0, note: 'Month-end (automatic)', byPortfolio: portfolioBreakdown(past) };
  return { ...d, snapshots: [...d.snapshots, snap].sort((a, z) => (a.date < z.date ? -1 : 1)) };
}

/** For Ask Claude: monthly % change per portfolio (names only when allowed), never per-account history. */
export function growthContext(d: AppData, names: boolean) {
  return portfolioList(d.settings).map((p, i) => {
    const rows = monthOverMonth(d, p.id, undefined, 6), since = changeSinceLastUpload(d, p.id);
    return { portfolio: names ? p.name : `Portfolio ${i + 1}`, sinceLastUpdatePct: since?.pct == null ? undefined : Math.round(since.pct * 1000) / 10, months: rows.filter((r) => r.pct != null).map((r) => ({ month: r.month, changePct: Math.round(r.pct! * 1000) / 10 })) };
  }).filter((x) => x.months.length || x.sinceLastUpdatePct != null);
}
