import type { Account, Allocation, AppData, IncomeShare, Settings, Txn } from './types';
import { monthKey, today } from './format';
import { uid } from './store';
import { isFx } from './fx';
import { portfolioList } from './portfolios';

export type Split = Allocation['splits'][number];

/** The rule is usable when its percentages add up to 100. */
export const ruleOk = (rule?: IncomeShare[]) => !!rule?.length && Math.abs(rule.reduce((s, r) => s + r.pct, 0) - 100) < 1e-6;
/** Does this income get a draft under the current rule (income, dated on/after the day the rule was set)? */
export const wantsDraft = (s: Settings, t: Txn) => t.type === 'income' && ruleOk(s.incomeSplit) && !!s.incomeSplitSince && t.date >= s.incomeSplitSince;

/** Split an amount by percentages, in whole rupiah; the rounding remainder goes to the largest share. */
export function splitIncome(t: Pick<Txn, 'amount'>, rule: IncomeShare[]): Split[] {
  const out = rule.map((r) => ({ ...r, amount: Math.round((t.amount * r.pct) / 100) }));
  if (!out.length) return out;
  const big = out.reduce((m, x, i) => (x.pct > out[m].pct ? i : m), 0);
  out[big].amount += Math.round(t.amount) - out.reduce((s, x) => s + x.amount, 0);
  return out;
}

/** Accounts money can be moved into / out of automatically: rupiah, not a debt, not managed by a connection. */
export const movable = (a: Account) => a.kind !== 'debt' && a.kind !== 'receivable' && !a.synced && !isFx(a);

const draftOf = (t: Txn, rule: IncomeShare[]): Allocation => ({ id: uid(), txn: t.id, date: t.date, amount: t.amount, source: t.account || undefined, splits: splitIncome(t, rule), status: 'draft' });

/**
 * Keep drafts in step with the income transactions: every income since the rule was set gets one; a draft follows its
 * transaction (date, amount) or goes when the transaction is deleted. Dispersed allocations are never touched.
 * Returns the same object when nothing changed.
 */
export function syncDrafts(d: AppData): AppData {
  const all = d.allocations || [], byTxn = new Map(d.txns.map((t) => [t.id, t]));
  let changed = false;
  const next: Allocation[] = [];
  for (const a of all) {
    const t = byTxn.get(a.txn);
    if (a.status === 'dispersed') { next.push(a); continue; }
    if (!t || t.type !== 'income') { changed = true; continue; } // transaction deleted (or no longer income)
    if (t.amount !== a.amount || t.date !== a.date || (t.account || undefined) !== a.source) {
      changed = true; next.push({ ...a, date: t.date, amount: t.amount, source: t.account || undefined, splits: splitIncome(t, a.splits) });
    } else next.push(a);
  }
  const has = new Set(next.map((a) => a.txn));
  for (const t of d.txns) if (!has.has(t.id) && wantsDraft(d.settings, t)) { next.push(draftOf(t, d.settings.incomeSplit!)); changed = true; }
  return changed ? { ...d, allocations: next } : d;
}

const patch = (d: AppData, id: string, f: (a: Allocation) => Allocation): AppData => ({ ...d, allocations: (d.allocations || []).map((a) => (a.id === id ? f(a) : a)) });
const shift = (accts: Account[], id: string, by: number) => accts.map((a) => (a.id === id ? { ...a, balance: a.balance + by, updatedAt: today() } : a));

/** Mark a draft dispersed. With `moveBalances`, each split with a different destination account becomes a transfer (source → destination) and the balances follow. */
export function disperse(d: AppData, id: string, opt: { moveBalances: boolean }): AppData {
  const al = (d.allocations || []).find((a) => a.id === id);
  if (!al || al.status !== 'draft') return d;
  const names = new Map(portfolioList(d.settings).map((p) => [p.id, p.name]));
  const ok = (x?: string) => !!x && d.accounts.some((a) => a.id === x && movable(a));
  const moves: NonNullable<Allocation['moves']> = [], txns: Txn[] = [];
  let accounts = d.accounts;
  if (opt.moveBalances && ok(al.source))
    for (const s of al.splits) {
      if (!s.account || s.account === al.source || !s.amount || !ok(s.account)) continue;
      const t: Txn = { id: uid(), date: today(), amount: s.amount, type: 'transfer', category: 'Other', account: al.source!, note: `Income split → ${names.get(s.portfolio) || s.portfolio}`, source: 'manual' };
      txns.push(t); moves.push({ txn: t.id, from: al.source!, to: s.account, amount: s.amount });
      accounts = shift(shift(accounts, al.source!, -s.amount), s.account, s.amount);
    }
  return patch({ ...d, accounts, txns: [...txns, ...d.txns] }, id, (a) => ({ ...a, status: 'dispersed', dispersedAt: today(), ...(moves.length ? { moves } : {}) }));
}

/** Back to a draft: removes the transfers that were created and restores the balances. */
export function undoDisperse(d: AppData, id: string): AppData {
  const al = (d.allocations || []).find((a) => a.id === id);
  if (!al || al.status !== 'dispersed') return d;
  const gone = new Set((al.moves || []).map((m) => m.txn));
  let accounts = d.accounts;
  for (const m of al.moves || []) accounts = shift(shift(accounts, m.to, -m.amount), m.from, m.amount);
  return patch({ ...d, accounts, txns: d.txns.filter((t) => !gone.has(t.id)) }, id, ({ moves: _m, dispersedAt: _t, ...a }) => ({ ...a, status: 'draft' }));
}

/** Edit a draft's percentages (amounts follow) or one amount (its percentage follows). */
export function editDraft(d: AppData, id: string, i: number, v: { pct?: number; amount?: number }): AppData {
  return patch(d, id, (a) => {
    if (v.pct !== undefined) return { ...a, splits: splitIncome(a, a.splits.map((s, j) => (j === i ? { ...s, pct: v.pct! } : s))) };
    return { ...a, splits: a.splits.map((s, j) => (j === i ? { ...s, amount: v.amount!, pct: a.amount ? Math.round((v.amount! / a.amount) * 1e6) / 1e4 : 0 } : s)) };
  });
}
/** A draft can be dispersed when its amounts add up to the income and its percentages to 100. */
export const draftOk = (a: Allocation) => a.splits.reduce((s, x) => s + x.amount, 0) === a.amount && Math.abs(a.splits.reduce((s, x) => s + x.pct, 0) - 100) < 0.01;

/** Drafted and dispersed amounts per portfolio for one month ('YYYY-MM'). */
export function allocationTotals(d: AppData, month = monthKey(today())) {
  const m = new Map<string, { draft: number; dispersed: number }>();
  for (const a of d.allocations || []) if (monthKey(a.date) === month)
    for (const s of a.splits) { const r = m.get(s.portfolio) || { draft: 0, dispersed: 0 }; r[a.status === 'draft' ? 'draft' : 'dispersed'] += s.amount; m.set(s.portfolio, r); }
  return portfolioList(d.settings).map((p) => ({ ...p, ...(m.get(p.id) || { draft: 0, dispersed: 0 }) }));
}
