/**
 * Loans: money I borrowed (utang, Account kind 'debt') and money I lent (piutang, kind 'receivable').
 * Pure functions (no React, no I/O), so they can be unit tested. The UI is components/Loans.tsx.
 * A loan is an ordinary account (its `balance` is the amount still outstanding, so net worth, allocation and the SPT already count it)
 * plus an optional `loan` record: counterparty, principal, dates, and the repayments recorded so far.
 */
import type { Account, AccountKind, AppData, LoanInfo, Txn } from './types';
import { today } from './format';
import { idrValue, isFx, nativeAmount, toIdr } from './fx';
import { uid } from './store';

export type Direction = LoanInfo['direction'];
export const isLoanKind = (k: AccountKind) => k === 'debt' || k === 'receivable';
export const isLoan = (a: Pick<Account, 'kind'>) => isLoanKind(a.kind);
export const directionOf = (a: Pick<Account, 'kind' | 'loan'>): Direction => (a.kind === 'receivable' ? 'to' : a.kind === 'debt' ? 'from' : a.loan?.direction ?? 'from');
export const kindOf = (d: Direction): AccountKind => (d === 'to' ? 'receivable' : 'debt');

/** Credit cards and pay-later lines: debts that are not "a loan from someone", listed apart. */
const CARD = /kartu kredit|credit ?card|\bcc\b|paylater|pay later|kredivo|akulaku|spaylater|gopaylater/i;
export const isCard = (a: Account) => a.kind === 'debt' && !a.loan && CARD.test(a.name);

/** Companies and institutions (not a private person): decides between SPT "Piutang" / "Utang bank" and the "lainnya" codes. */
const INSTITUTION = /\b(pt|cv|ud|bank|bpr|koperasi|kopkar|yayasan|persero|tbk|leasing|finance|multifinance|fintech|pegadaian|bca|bni|bri|mandiri|btn|cimb|danamon|permata|ocbc|maybank|panin|adira|bfi|wom|oto|mega)\b/i;
export const isPersonName = (s?: string) => !!s?.trim() && !INSTITUTION.test(s);

/** Who the loan is with (empty for an old debt without a loan record). */
export const counterpartyOf = (a: Account) => a.loan?.counterparty?.trim() || '';
export const loanName = (d: Direction, counterparty: string) => (counterparty.trim() ? `Loan ${d === 'to' ? 'to' : 'from'} ${counterparty.trim()}` : '');

export type DueStatus = 'paid' | 'overdue' | 'soon' | 'ok' | 'none';
export interface Due { status: DueStatus; days?: number }
/** Overdue = due date passed and still outstanding; soon = within 30 days. */
export function dueState(due: string | undefined, outstanding: number, now = today()): Due {
  if (outstanding <= 0) return { status: 'paid' };
  if (!due) return { status: 'none' };
  const days = Math.round((Date.parse(due + 'T00:00:00Z') - Date.parse(now + 'T00:00:00Z')) / 864e5);
  return { status: days < 0 ? 'overdue' : days <= 30 ? 'soon' : 'ok', days };
}

export const paidSoFar = (a: Account) => (a.loan?.payments || []).reduce((s, p) => s + p.amount, 0);

export interface LoanRow {
  account: Account; id: string; direction: Direction; card: boolean;
  counterparty: string;
  principal?: number;  // in the account's currency
  outstanding: number; // in the account's currency (`balance` is the rupiah value)
  repaid?: number;     // 0..1, when the principal is known
  rate?: number; start?: string; due?: string; due$: Due; payments: NonNullable<LoanInfo['payments']>;
}
export function loanRow(a: Account, now = today()): LoanRow {
  const outstanding = nativeAmount(a), paid = paidSoFar(a);
  const principal = a.loan?.principal ?? (paid > 0 ? outstanding + paid : undefined);
  const due = a.loan?.due ?? a.maturity;
  return {
    account: a, id: a.id, direction: directionOf(a), card: isCard(a),
    counterparty: counterpartyOf(a) || a.name, principal, outstanding,
    repaid: principal && principal > 0 ? Math.max(0, Math.min(1, 1 - outstanding / principal)) : undefined,
    rate: a.interestRate, start: a.loan?.start, due, due$: dueState(due, outstanding, now),
    payments: [...(a.loan?.payments || [])].sort((x, z) => z.date.localeCompare(x.date)),
  };
}

export interface LoanSide { rows: LoanRow[]; total: number }
const side = (rows: LoanRow[]): LoanSide => ({ rows, total: rows.reduce((s, r) => s + r.account.balance, 0) });
/** Loans split into money lent (piutang), money borrowed (utang) and cards; totals in rupiah. net = lent − borrowed (cards count as borrowed). */
export function loansOf(accounts: Account[], now = today()) {
  const rows = accounts.filter(isLoan).filter((a) => !a.synced).map((a) => loanRow(a, now));
  const by = (f: (r: LoanRow) => boolean) => side(rows.filter(f).sort((x, z) => (x.due ?? '9').localeCompare(z.due ?? '9') || z.account.balance - x.account.balance));
  const to = by((r) => r.direction === 'to'), from = by((r) => r.direction === 'from' && !r.card), cards = by((r) => r.card);
  return { to, from, cards, borrowed: from.total + cards.total, net: to.total - from.total - cards.total };
}

/** A blank account for "+ Loan to / from someone". */
export const loanDraft = (direction: Direction, portfolio?: string): Account => ({
  id: uid(), name: '', kind: kindOf(direction), balance: 0, updatedAt: today(),
  loan: { direction, counterparty: '', start: today() }, ...(portfolio ? { portfolio } : {}),
});

const emptyLoan = (l?: LoanInfo) => !l || (!l.counterparty?.trim() && !l.principal && !l.start && !l.due && !l.note?.trim() && !l.payments?.length);
/** Keep `loan` consistent with the account: direction follows the kind, an empty record or a non-loan kind drops it, the due date mirrors `maturity`. */
export function syncLoan(a: Account): Account {
  const { loan, ...rest } = a;
  if (!isLoan(a) || emptyLoan(loan)) return rest;
  const l: LoanInfo = { ...loan!, direction: directionOf(a), counterparty: loan!.counterparty?.trim() ?? '' };
  for (const k of ['principal', 'start', 'due', 'note', 'payments'] as const) if (!l[k] || (typeof l[k] === 'string' && !(l[k] as string).trim())) delete l[k];
  return { ...rest, loan: l, ...(l.due ? { maturity: l.due } : {}), ...(l.start && !a.opened ? { opened: l.start.slice(0, 4) } : {}) };
}

export interface PaymentInput { amount: number; date: string; note?: string; txn?: { account: string } }
/**
 * Record a repayment: the outstanding balance goes down (not below 0), the payment is kept in loan.payments (history stays),
 * and optionally a transaction is added: money received on a loan to someone is a transfer (it is not income), a payment on a loan from someone is a "Debt Payment" expense.
 * Amounts are in the loan's currency.
 */
export function recordPayment(d: AppData, id: string, p: PaymentInput): AppData {
  const a = d.accounts.find((x) => x.id === id);
  if (!a || !isLoan(a) || !(p.amount > 0)) return d;
  const dir = directionOf(a), left = Math.max(0, nativeAmount(a) - p.amount);
  const pay = { id: uid(), date: p.date, amount: p.amount, ...(p.note?.trim() ? { note: p.note.trim() } : {}) };
  const loan: LoanInfo = { ...(a.loan ?? { direction: dir, counterparty: '' }), direction: dir, payments: [...(a.loan?.payments || []), pay] };
  const next: Account = { ...a, loan, updatedAt: today(), balance: left, ...(isFx(a) ? { fxBalance: left } : {}) };
  next.balance = isFx(a) ? idrValue(next, d.settings) : left;
  delete next.needsBalance;
  let txns = d.txns;
  if (p.txn?.account) {
    // generic notes: a counterparty's name must not leak into transactions (they can go to Claude without names)
    const t: Txn = { id: uid(), date: p.date, amount: isFx(a) ? toIdr(d.settings, a.currency, p.amount) : p.amount, account: p.txn.account, source: 'manual',
      ...(dir === 'to' ? { type: 'transfer', category: 'Other', note: p.note?.trim() || 'Loan repayment received' } : { type: 'expense', category: 'Debt Payment', note: p.note?.trim() || 'Loan payment' }) };
    txns = [t, ...d.txns];
  }
  return { ...d, txns, accounts: d.accounts.map((x) => (x.id === id ? next : x)) };
}

/** Date helpers for the list ("in 12 days", "3 days overdue"). */
export const dueLabel = (r: Pick<LoanRow, 'due$'>) => {
  const { status, days = 0 } = r.due$;
  return status === 'overdue' ? `${-days} day${days === -1 ? '' : 's'} overdue` : status === 'soon' || status === 'ok' ? (days === 0 ? 'due today' : `in ${days} day${days === 1 ? '' : 's'}`) : status === 'paid' ? 'repaid' : '';
};
