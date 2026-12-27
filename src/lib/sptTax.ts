/**
 * Tax arithmetic of the SPT Tahunan PPh Orang Pribadi draft: PTKP, PPh Pasal 17, final tax estimates and the year-end projection.
 * Pure functions, unit tested in test/unit/spt_tax.ts. Estimates for a draft, not tax advice.
 */
import type { Account, AppData, PtkpStatus, SptBukti } from './types';
import { valueAsOf } from './growth';
import { accountsOfOwner, mainOwner } from './portfolios';
import { accountReturn, classOf, DEPOSIT_TAX } from './risk';
import { bondInfo } from './bonds';
import { inSpt } from './sptCodes';
import { monthKey, today } from './format';

/** PMK 101/PMK.010/2016 (kept by UU 7/2021 HPP, Pasal 7 UU PPh): wajib pajak, +kawin, +each tanggungan (max 3), +istri digabung. */
export const PTKP = { self: 54_000_000, married: 4_500_000, dependent: 4_500_000, maxDependents: 3, spouseIncome: 54_000_000 };
/**
 * PTKP for a year, by the status on 1 January (Pasal 7(2) UU PPh). HB (hidup berpisah) counts as not married.
 * PH / MT are really taxed on both spouses' combined income and then split: here they are only estimated as K.
 */
export function ptkp(status: PtkpStatus = 'TK', dependents = 0): number {
  const n = Math.max(0, Math.min(PTKP.maxDependents, Math.floor(dependents) || 0));
  const married = status === 'K' || status === 'KI' || status === 'PH' || status === 'MT';
  return PTKP.self + (married ? PTKP.married : 0) + (status === 'KI' ? PTKP.spouseIncome : 0) + n * PTKP.dependent;
}
export const ptkpLabel = (status: PtkpStatus = 'TK', dependents = 0) => `${status === 'KI' ? 'K/I' : status}/${Math.max(0, Math.min(PTKP.maxDependents, Math.floor(dependents) || 0))}`;

/** Pasal 17 ayat (1) huruf a UU PPh as amended by UU 7/2021 (HPP): [upper limit of the layer, rate]. */
export const BRACKETS: [number, number][] = [[60_000_000, 0.05], [250_000_000, 0.15], [500_000_000, 0.25], [5_000_000_000, 0.3], [Infinity, 0.35]];
/** Pasal 17 ayat (4): PKP is rounded down to whole thousands. */
export const roundPkp = (x: number) => Math.max(0, Math.floor(x / 1000) * 1000);
export function pph17(pkp: number): number {
  const base = roundPkp(pkp);
  let tax = 0, low = 0;
  for (const [top, rate] of BRACKETS) { if (base <= low) break; tax += (Math.min(base, top) - low) * rate; low = top; }
  return Math.round(tax);
}

/** Biaya jabatan: 5% of gross, at most Rp 6.000.000 a year (PMK 250/PMK.03/2008, PMK 168/2023). */
export const biayaJabatan = (bruto: number) => Math.min(Math.round(bruto * 0.05), 6_000_000);

export interface TaxInput { status?: PtkpStatus; dependents?: number; bruto?: number; neto?: number; netoLain?: number; salaryTxns?: number; bukti?: SptBukti[] }
export interface TaxResult {
  status: PtkpStatus; dependents: number; ptkp: number;
  neto: number; netoSource: 'diisi' | 'bruto' | 'transaksi' | 'kosong'; pkp: number; terutang: number;
  kredit: number; kurangLebih: number; // > 0 kurang bayar, < 0 lebih bayar
}
/** Induk: penghasilan neto → PTKP → PKP → PPh terutang (Pasal 17) → kredit pajak (non-final bukti potong) → kurang / lebih bayar. */
export function computeSpt(i: TaxInput): TaxResult {
  const status = i.status || 'TK', dependents = Math.max(0, i.dependents || 0);
  const [job, netoSource]: [number, TaxResult['netoSource']] = i.neto ? [i.neto, 'diisi'] : i.bruto ? [i.bruto - biayaJabatan(i.bruto), 'bruto'] : i.salaryTxns ? [i.salaryTxns - biayaJabatan(i.salaryTxns), 'transaksi'] /* salary income txns treated as bruto */ : [0, 'kosong'];
  const neto = Math.round(job + (i.netoLain || 0)), relief = ptkp(status, dependents);
  const pkp = roundPkp(neto - relief), terutang = pph17(pkp);
  const kredit = Math.round((i.bukti || []).filter((b) => !b.final).reduce((s, b) => s + (b.pph || 0), 0));
  return { status, dependents, ptkp: relief, neto, netoSource, pkp, terutang, kredit, kurangLebih: terutang - kredit };
}

/* ---------------------------------------------------------------- final tax (PPh Pasal 4 ayat 2) */

/** Bond coupon for an individual: 10% final (PP 91/2021), government and corporate alike. Deposit / savings interest: 20% (PP 131/2000, PP 123/2015). */
export const BOND_TAX = 0.1;
/** Deposit / savings interest is not withheld when the person's balances total at most Rp 7.500.000 (PP 131/2000, Pasal 3). */
export const INTEREST_FREE_LIMIT = 7_500_000;

export interface FinalRow { jenis: string; sumber: string; dasar: number; tarif: number; pph: number; accountId: string }
const isDeposit = (a: Account) => a.kind === 'bank' || (a.kind !== 'debt' && a.assetClass === 'deposit');

/** Average of the month-end balances of the year from the history; without a reading that year, `fallback`. */
export function averageBalance(a: Account, year: number, fallback = a.balance): number {
  const xs: number[] = [];
  for (let m = 1; m <= 12; m++) { const v = valueAsOf(a, `${year}-${String(m).padStart(2, '0')}-31`); if (v != null) xs.push(Math.abs(v)); }
  return xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : fallback;
}
/** Part of the year the account existed (from `opened` "YYYY-MM"). */
const yearShare = (a: Account, year: number) => (!a.opened?.startsWith(`${year}-`) ? 1 : (13 - Number(a.opened.slice(5, 7) || 1)) / 12);

/** Estimated interest and coupons of the year with their final tax: balance × the account's own rate (no rate, no row). */
export function finalInterest(accounts: Account[], year: number, balanceOf: (a: Account) => number = (a) => a.balance): FinalRow[] {
  const deposits = accounts.filter(isDeposit), exempt = deposits.reduce((s, a) => s + balanceOf(a), 0) <= INTEREST_FREE_LIMIT;
  const rows: FinalRow[] = [];
  for (const a of accounts) {
    if (a.kind === 'debt' || (a.opened && Number(a.opened.slice(0, 4)) > year)) continue;
    const bond = a.assetClass === 'bond';
    if (!bond && !isDeposit(a)) continue;
    const rate = a.interestRate ?? (bond ? bondInfo(a.name)?.coupon : undefined);
    if (!rate) continue;
    const dasar = Math.round(averageBalance(a, year, balanceOf(a)) * (rate / 100) * yearShare(a, year));
    if (dasar <= 0) continue;
    const tarif = bond ? BOND_TAX : exempt ? 0 : DEPOSIT_TAX;
    rows.push({ jenis: bond ? 'Bunga / kupon obligasi' : 'Bunga deposito / tabungan', sumber: a.name, dasar, tarif, pph: Math.round(dasar * tarif), accountId: a.id });
  }
  return rows;
}

/* ---------------------------------------------------------------- projection */

export interface ProjectionRow { accountId: string; nama: string; debt: boolean; now: number; projected: number }
export interface SptProjection {
  year: number; shock: number; rows: ProjectionRow[];
  harta: number; utang: number; hartaBersih: number;
  tax: TaxResult; finalRows: FinalRow[]; finalTax: number;
  monthlySalary: number;
}
const INVESTMENT = new Set(['bond', 'stock', 'mutualfund', 'crypto', 'gold', 'property']);

/**
 * Projected 31 December of `year`. One method, on purpose: each account grows at its expected annual return
 * (risk.accountReturn: own rate after tax for deposits and loans given, class assumption for investments), pro-rata
 * for the days left. Balance trends are not used because they mix deposits and withdrawals with returns.
 * Debts fall by the monthly instalment. No new savings are assumed. `shock` (−0.1…+0.1) moves investments only.
 * Salary = average of the last (up to 6) months that have Salary income × 12; else the neto typed for the year.
 */
export function projectSpt(d: AppData, year: number, owner = 'all', o: { shock?: number; asOf?: string; input?: TaxInput } = {}): SptProjection {
  const asOf = o.asOf || today(), shock = o.shock || 0, input = o.input || {};
  const accounts = accountsOfOwner(d, owner).filter(inSpt);
  const days = Math.max(0, (Date.parse(`${year}-12-31`) - Date.parse(asOf)) / 864e5 || 0), years = days / 365;
  const rows = accounts.filter((a) => a.balance > 0).map((a): ProjectionRow => {
    const debt = a.kind === 'debt', c = classOf(a);
    let v = debt ? Math.max(0, a.balance - (a.monthlyPayment || 0) * Math.floor(years * 12)) : a.balance * (1 + (c === 'cash' ? 0 : accountReturn(a, c)) * years);
    if (!debt && c && INVESTMENT.has(c)) v *= 1 + shock;
    return { accountId: a.id, nama: a.name, debt, now: a.balance, projected: Math.round(v) };
  });
  const sum = (debt: boolean) => rows.filter((r) => r.debt === debt).reduce((s, r) => s + r.projected, 0);
  const all = new Set(d.accounts.map((a) => a.id)), ids = new Set(accountsOfOwner(d, owner).map((a) => a.id)); // salary counts from every account, reported in SPT or not
  const orphan = owner === 'all' || owner.toLowerCase() === mainOwner(d.settings).toLowerCase();
  const months = new Map<string, number>();
  for (const t of d.txns) if (t.type === 'income' && /^salary$/i.test(t.category) && t.date <= asOf && (ids.has(t.account) || (orphan && !all.has(t.account)))) months.set(monthKey(t.date), (months.get(monthKey(t.date)) || 0) + t.amount);
  const recent = [...months.entries()].sort(([a], [b]) => b.localeCompare(a)).slice(0, 6);
  const monthlySalary = recent.length ? Math.round(recent.reduce((s, [, v]) => s + v, 0) / recent.length) : 0;
  const tax = computeSpt(monthlySalary ? { status: input.status, dependents: input.dependents, netoLain: input.netoLain, salaryTxns: monthlySalary * 12 } : { ...input, bukti: [] });
  const projected = new Map(rows.map((r) => [r.accountId, r.projected]));
  const finalRows = finalInterest(accounts.map((a) => ({ ...a, history: undefined })), year, (a) => projected.get(a.id) ?? a.balance);
  return { year, shock, rows, harta: sum(false), utang: sum(true), hartaBersih: sum(false) - sum(true), tax, finalRows, finalTax: finalRows.reduce((s, r) => s + r.pph, 0), monthlySalary };
}
