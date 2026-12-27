/**
 * Accounts read from an e-statement → FinPlan accounts: match to an existing account, map the statement kind to an AccountKind,
 * and one upsert used by every part of the statement importer (single account, consolidated list, time deposits).
 */
import type { Account, AccountKind, AppData, AssetClass } from './types';
import { last4, type AccKind, type StAccount } from './estatement';
import { cleanNo, refOf } from './accountNo';
import { groupOf } from './institutions';
import { idrValue, isFx } from './fx';
import { fmtTenor } from './tenor';
import { uid } from './store';

export const ACC_KINDS: Record<AccKind, { label: string; kind: AccountKind; assetClass?: AssetClass }> = {
  savings: { label: 'Savings', kind: 'bank' }, current: { label: 'Current (giro)', kind: 'bank' }, time_deposit: { label: 'Time deposit', kind: 'investment', assetClass: 'deposit' },
  credit_card: { label: 'Credit card', kind: 'debt' }, loan: { label: 'Loan', kind: 'debt' }, investment: { label: 'Investment', kind: 'investment' }, unknown: { label: 'Bank account', kind: 'bank' },
};

/** Existing (manual) account for a statement account: by the full number, else by last 4 + currency + bank. '' = none or ambiguous. */
export function matchStAccount(a: Pick<StAccount, 'accountNo' | 'currency'>, bank: string, accounts: Account[]): string {
  const manual = accounts.filter((x) => !x.synced), full = cleanNo(a.accountNo), l4 = last4(a.accountNo);
  if (full.length > 4) { const hit = manual.find((x) => x.accountNo && cleanNo(x.accountNo) === full); if (hit) return hit.id; }
  if (!l4) return '';
  const b = bank.toLowerCase().split(' ')[0];
  const c = manual.filter((x) => (last4(x.accountNo || '') === l4 || (x.ref || '').endsWith(l4)) && (x.currency || 'IDR') === a.currency
    && (bank === 'Unknown' || groupOf(x) === 'Other' || groupOf(x).toLowerCase().includes(b)));
  return c.length === 1 ? c[0].id : '';
}

export const defaultAccountName = (a: StAccount, bank: string) => [bank !== 'Unknown' ? bank : '', a.kind === 'time_deposit' ? 'Deposito' : a.product || ACC_KINDS[a.kind].label, a.currency !== 'IDR' ? a.currency : '', a.kind === 'time_deposit' ? fmtTenor(a.tenorMonths) : '', refOf(a.accountNo) || '']
  .filter(Boolean).join(' ');

export interface AccountSpec {
  id?: string; name: string; kind: AccountKind; assetClass?: AssetClass; retype?: boolean; // retype: also change the kind of an existing account
  currency: string; amount?: number; asOf: string; // amount in `currency` (debts positive); undefined = leave / flag the balance
  avgRate?: number; // optional rupiah per unit (kurs rata-rata) for foreign currencies
  accountNo?: string; group?: string; owner?: string; portfolio?: string; interestRate?: number; tenorMonths?: number; maturity?: string; opened?: string;
}
const defined = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== '')) as Partial<T>;

/** Create the account, or update `id`: balance (+ fx amount), deposit terms, group, owner; fills a missing account number. */
export function upsertAccount(d: AppData, s: AccountSpec): { d: AppData; id: string } {
  const ccy = (s.currency || 'IDR').toUpperCase(), fx = ccy !== 'IDR', has = s.amount != null;
  const valued = (a: Account): Account => (has && isFx(a) ? { ...a, balance: idrValue(a, d.settings) } : a);
  const no = cleanNo(s.accountNo || ''), numbers = /^\d{6,}$/.test(no) ? { accountNo: no, ref: refOf(no) } : last4(no) ? { ref: `···${last4(no)}` } : {};
  const terms = defined({ interestRate: s.interestRate, tenorMonths: s.tenorMonths, maturity: s.maturity, opened: s.opened, group: s.group, owner: s.owner });
  const money = { ...(has ? { balance: s.amount!, updatedAt: s.asOf, needsBalance: undefined, ...(fx ? { currency: ccy, fxBalance: s.amount } : {}) } : {}), ...(fx && s.avgRate! > 0 ? { avgRate: s.avgRate, avgRateAuto: false } : {}) };
  if (s.id && d.accounts.some((a) => a.id === s.id)) {
    return { id: s.id, d: { ...d, accounts: d.accounts.map((a) => (a.id !== s.id ? a : valued({ ...a, ...terms, ...money, ...(s.retype ? { kind: s.kind, assetClass: s.assetClass } : {}), ...(a.accountNo ? {} : numbers) }))) } };
  }
  const id = uid();
  const acc: Account = { id, name: s.name, kind: s.kind, balance: 0, updatedAt: '', ...(s.assetClass ? { assetClass: s.assetClass } : {}), ...terms, ...numbers, ...money,
    ...(s.portfolio ? { portfolio: s.portfolio } : {}), ...(fx ? { currency: ccy, fxBalance: s.amount ?? 0 } : {}), ...(has ? {} : { needsBalance: true }) };
  return { id, d: { ...d, accounts: [...d.accounts, valued(acc)] } };
}
