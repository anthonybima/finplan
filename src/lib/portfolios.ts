import type { Account, AppData, Settings } from './types';
import { balances } from './analytics';
import { connId } from './holdings';

export const MAIN = 'main';
export type Portfolio = NonNullable<Settings['portfolios']>[number];

/** All portfolios: the built-in "Personal" (renamable, stored only once renamed) first, then your own. */
export function portfolioList(s: Settings): Portfolio[] {
  const own = s.portfolios || [];
  return [own.find((p) => p.id === MAIN) || { id: MAIN, name: 'Personal' }, ...own.filter((p) => p.id !== MAIN)];
}
export const portfolioOf = (a: Account) => a.portfolio || MAIN;
/** Accounts of one portfolio, or all of them. */
export const accountsIn = (d: AppData, pid: string) => (pid === 'all' ? d.accounts : d.accounts.filter((a) => portfolioOf(a) === pid));

/** Same data seen through one portfolio: its accounts, and the holdings of the app accounts in it. Feed it to any view. */
export function portfolioData(d: AppData, pid: string): AppData {
  return pid === 'all' ? d : withAccounts(d, accountsIn(d, pid));
}
const withAccounts = (d: AppData, accounts: Account[]): AppData => {
  const ids = new Set(accounts.map((a) => a.id));
  return { ...d, accounts, holdings: d.holdings.filter((h) => ids.has(connId(h))) };
};

/** The main taxpayer's name (Settings → taxpayer, else "Your name"): owner of every account with no owner set. */
export const mainOwner = (s: Settings) => s.taxpayer?.name?.trim() || s.name?.trim() || 'Saya';
// "Saya" (me) is what the owner was pre-filled with before a name was set: it stays the main taxpayer
export const ownerOf = (a: Account, s: Settings) => { const o = a.owner?.trim(); return o && o !== 'Saya' ? o : mainOwner(s); };
const sameOwner = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** Owners in use (main taxpayer first, then the names set on accounts). */
export function ownerList(d: AppData): string[] {
  const main = mainOwner(d.settings), seen = [main];
  for (const a of d.accounts) { const o = ownerOf(a, d.settings); if (!seen.some((x) => sameOwner(x, o))) seen.push(o); }
  return seen.sort((a, z) => (a === main ? -1 : z === main ? 1 : a.localeCompare(z)));
}
/** Accounts of one owner (or all when `owner` is empty / 'all'). */
export const accountsOfOwner = (d: AppData, owner?: string) => (!owner || owner === 'all' ? d.accounts : d.accounts.filter((a) => sameOwner(ownerOf(a, d.settings), owner)));
/** Same data seen through one owner (like portfolioData). */
export const ownerData = (d: AppData, owner?: string): AppData => (!owner || owner === 'all' ? d : withAccounts(d, accountsOfOwner(d, owner)));

/** Assets, debt, net worth and share of total net worth per portfolio (insurance is never counted). */
export function portfolioTotals(d: AppData) {
  const total = balances(d.accounts).netWorth;
  return portfolioList(d.settings).map((p) => {
    const list = accountsIn(d, p.id), b = balances(list);
    return { ...p, count: list.length, assets: b.assets, debt: b.liabilities, net: b.netWorth, share: total ? b.netWorth / total : 0 };
  });
}

/** Put the accounts `ids` in portfolio `pid` (main is stored as no value). */
export const assignPortfolio = (accounts: Account[], ids: Set<string>, pid: string): Account[] =>
  accounts.map((a) => (ids.has(a.id) ? withPortfolio(a, pid) : a));
export function withPortfolio(a: Account, pid: string): Account {
  const { portfolio: _, ...rest } = a;
  return pid === MAIN ? rest : { ...rest, portfolio: pid };
}

/** Create or update a portfolio (rename / colour). */
export function savePortfolio(d: AppData, p: Portfolio): AppData {
  const own = d.settings.portfolios || [];
  return { ...d, settings: { ...d.settings, portfolios: own.some((x) => x.id === p.id) ? own.map((x) => (x.id === p.id ? p : x)) : [...own, p] } };
}
/** Delete a portfolio: its accounts move to Personal. Personal itself cannot be deleted. */
export function deletePortfolio(d: AppData, id: string): AppData {
  if (id === MAIN) return d;
  const ids = new Set(accountsIn(d, id).map((a) => a.id));
  return { ...d, accounts: assignPortfolio(d.accounts, ids, MAIN), settings: { ...d.settings, portfolios: (d.settings.portfolios || []).filter((p) => p.id !== id) } };
}

const KEY = 'finplan.wealthPortfolio';
/** The portfolio chosen on the Portfolio page ('all' when none, or when it no longer exists). */
export function selectedPortfolio(s: Settings): string {
  try { const v = localStorage.getItem(KEY) || 'all'; return v === 'all' || portfolioList(s).some((p) => p.id === v) ? v : 'all'; } catch { return 'all'; }
}
export const rememberPortfolio = (v: string) => { try { localStorage.setItem(KEY, v); } catch { /* */ } };
