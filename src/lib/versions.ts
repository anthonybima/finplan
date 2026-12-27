/**
 * Read-only versions of the portfolio, rebuilt from the account balance histories (nothing extra is stored):
 * one per day a balance was recorded, plus one per finished month (month-end). Totals follow lib/growth.ts.
 * Pure, so it is unit tested without the UI.
 */
import type { Account, AppData, HistorySrc } from './types';
import { addDays, fmtDate, monthKey, today } from './format';
import { pointAsOf, ratio, scopeData, sign } from './growth';
import { ownerOf, portfolioOf } from './portfolios';
import { classOf } from './risk';
import { isFx } from './fx';

export interface VersionFilters { portfolio?: string; owner?: string }
/** `value` is signed (debts negative); `fx` / `rate` only for foreign-currency accounts. */
export interface AccountAt { account: Account; value: number; fx?: number; rate?: number }
export interface Totals { assets: number; debt: number; net: number }
export interface PortfolioAt extends Totals {
  date: string; accounts: AccountAt[];
  byPortfolio: Record<string, number>; byOwner: Record<string, number>; byClass: Record<string, number>; // net rupiah
}
export interface Version extends Totals {
  id: string; date: string; kind: 'change' | 'month'; label: string;
  sources: HistorySrc[]; syncOnly: boolean; changedIds: string[];
  /** the version of the same kind before this one (day before / month-end before), and the net change since it */
  prevId: string | null; pctVsPrev: number | null; absVsPrev: number | null;
}

/** Last day of the month before the month of `date`. */
export const prevMonthEnd = (date: string) => addDays(`${monthKey(date)}-01`, -1);
const monthEnd = (month: string) => prevMonthEnd(addDays(`${month}-28`, 8));

/** The accounts as they stood on `date`: each at its last reading then; accounts not yet recorded are left out. */
export function portfolioAt(d: AppData, date: string, f: VersionFilters = {}): PortfolioAt {
  const out: PortfolioAt = { date, accounts: [], assets: 0, debt: 0, net: 0, byPortfolio: {}, byOwner: {}, byClass: {} };
  const add = (m: Record<string, number>, k: string, v: number) => { m[k] = (m[k] || 0) + v; };
  for (const a of scopeData(d, f.portfolio, f.owner).accounts) {
    const p = pointAsOf(a, date);
    if (!p) continue;
    const value = p.v * sign(a);
    out.accounts.push({ account: a, value, ...(isFx(a) && p.fx != null ? { fx: p.fx, rate: p.r ?? (p.fx ? p.v / p.fx : undefined) } : {}) });
    if (a.kind === 'debt') out.debt += p.v; else out.assets += p.v;
    out.net += value;
    add(out.byPortfolio, portfolioOf(a), value); add(out.byOwner, ownerOf(a, d.settings), value); add(out.byClass, classOf(a) ?? 'debt', value);
  }
  return out;
}

const differs = (a: AccountAt | undefined, b: AccountAt | undefined) => !a || !b || a.value !== b.value || a.fx !== b.fx;

/** Newest first. `sync`: also the days on which only connected apps refreshed. */
export function listVersions(d: AppData, o: VersionFilters & { sync?: boolean; asOf?: string } = {}): Version[] {
  const days = new Map<string, { ids: Set<string>; src: Set<HistorySrc> }>();
  for (const a of scopeData(d, o.portfolio, o.owner).accounts) for (const p of a.history || []) {
    if (p.ro) continue; // only the exchange rate moved: not an update
    const day = days.get(p.d) || { ids: new Set<string>(), src: new Set<HistorySrc>() };
    day.ids.add(a.id); if (p.src) day.src.add(p.src);
    days.set(p.d, day);
  }
  const dates = [...days.keys()].sort();
  if (!dates.length) return [];
  const out: Version[] = [];
  let prev: Version | null = null;
  const push = (v: Pick<Version, 'id' | 'date' | 'kind' | 'label' | 'sources' | 'syncOnly' | 'changedIds'>, at: PortfolioAt) => {
    const abs = prev ? at.net - prev.net : null;
    prev = { ...v, assets: at.assets, debt: at.debt, net: at.net, prevId: prev?.id ?? null, absVsPrev: abs, pctVsPrev: prev ? ratio(abs!, prev.net) : null };
    out.push(prev);
  };
  for (const date of dates) {
    const { ids, src } = days.get(date)!, syncOnly = src.size === 1 && src.has('sync');
    if (syncOnly && !o.sync) continue;
    push({ id: `d:${date}`, date, kind: 'change', label: fmtDate(date), sources: [...src], syncOnly, changedIds: [...ids] }, portfolioAt(d, date, o));
  }
  prev = null;
  let before = new Map<string, AccountAt>();
  for (let m = monthKey(dates[0]); m < monthKey(o.asOf ?? today()); m = monthKey(addDays(`${m}-28`, 8))) {
    const date = monthEnd(m), at = portfolioAt(d, date, o);
    const changedIds = at.accounts.filter((x) => differs(before.get(x.account.id), x)).map((x) => x.account.id);
    before = new Map(at.accounts.map((x) => [x.account.id, x]));
    push({ id: `m:${m}`, date, kind: 'month', label: `${fmtDate(date).replace(/^\d+\s/, '')} (month-end)`, sources: [], syncOnly: false, changedIds }, at);
  }
  // newest first; on the same date the month-end comes before the day
  return out.sort((a, z) => z.date.localeCompare(a.date) || (a.kind === 'month' ? -1 : 1));
}

export type Status = 'added' | 'removed' | 'changed' | 'same';
export interface CompareRow { account: Account; before: number | null; after: number | null; abs: number; pct: number | null; status: Status }
export interface Comparison { rows: CompareRow[]; before: number; after: number; abs: number; pct: number | null }

/** What changed from `a` to `b` (signed rupiah, so a growing debt is negative), biggest change first. */
export function compareVersions(a: PortfolioAt, b: PortfolioAt): Comparison {
  const old = new Map(a.accounts.map((x) => [x.account.id, x])), now = new Map(b.accounts.map((x) => [x.account.id, x]));
  const rows = [...new Map([...old, ...now]).keys()].map((id): CompareRow => {
    const x = old.get(id), y = now.get(id), abs = (y?.value ?? 0) - (x?.value ?? 0);
    return { account: (y ?? x)!.account, before: x?.value ?? null, after: y?.value ?? null, abs, pct: x && y ? ratio(abs, x.value) : null, status: !x ? 'added' : !y ? 'removed' : differs(x, y) ? 'changed' : 'same' };
  }).sort((p, q) => Math.abs(q.abs) - Math.abs(p.abs));
  return { rows, before: a.net, after: b.net, abs: b.net - a.net, pct: ratio(b.net - a.net, a.net) };
}
