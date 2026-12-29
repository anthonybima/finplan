/**
 * Average acquisition rate (kurs rata-rata) of foreign-currency accounts: moving-average cost, like a stock position.
 *   buy  Δ>0 at rate r:  avg = (avg × units + Δ × r) / (units + Δ)
 *   sell Δ<0:            avg unchanged, units reduce
 *   units reach 0:       reset (the next buy starts a new average)
 * An account with transactions (`fxLots`) takes its average from them instead (lib/fxLots.ts).
 * Pure. history.ts applies `withFxCost` to every account on every data update.
 */
import type { Account, AppData, BalancePoint, Settings } from './types';
import { idrValue, isFx, rateInfo, rateOf, fxGain, liveIdr } from './fx';
import { applyLots, r4, stepAvg } from './fxLots';

/** `points` = foreign units held and the rate on that day, oldest first. */
export function movingAvgRate(points: { fx: number; rate: number }[]): number | undefined {
  let units = 0, avg: number | undefined;
  for (const p of points) { avg = stepAvg(avg, units, p.fx - units, p.rate); units = Math.max(0, p.fx); }
  return avg && r4(avg);
}

/** Rate of a history point: the live rate recorded then; older points: rupiah value ÷ units (they were valued live). */
const pointRate = (p: BalancePoint) => p.r ?? (p.fx ? p.v / p.fx : 0);
/** Today's rate for this account, or undefined while it is only the built-in approximation (never used as an acquisition rate). */
export const knownRate = (a: Pick<Account, 'currency'>, s: Settings) => (rateInfo(s, a.currency || 'IDR').src === 'default' ? undefined : rateOf(s, a.currency));

/** Average rate implied by the balance history, then today's balance at the live rate. */
export function seedAvgRate(a: Account, live?: number): number | undefined {
  const points = (a.history || []).filter((p) => p.fx != null).map((p) => ({ fx: p.fx!, rate: pointRate(p) }));
  if (live && a.fxBalance != null) points.push({ fx: a.fxBalance, rate: live });
  return movingAvgRate(points.filter((p) => p.rate > 0 || p.fx <= 0));
}

/** Kurs perolehan the balance history gives (history, then today's balance); undefined without history: today's rate alone is never one. */
export const historyRate = (a: Account, s: Settings) => (a.history?.some((p) => p.fx != null) ? seedAvgRate(a, knownRate(a, s)) : undefined);
/** A foreign-currency account whose kurs perolehan still has to be typed: none typed, no transactions, none from history.
 *  `was` = its currency when the history was recorded (history in another currency does not count). */
export const needsCostRate = (a: Account, s: Settings, was = a.currency) =>
  isFx(a) && !a.synced && !(a.avgRate! > 0) && !a.fxLots?.length && !(a.avgRateAuto !== false && was === a.currency && historyRate(a, s));

/** Account `a` (was `o`) with its average rate maintained and `balance` = its rupiah value. Same object when nothing changes. */
export function withFxCost(o: Account | undefined, a: Account, s: Settings): Account {
  if (!isFx(a)) {
    if (a.avgRate == null && a.avgRateAuto == null && a.valuation == null && !a.fxLots) return a;
    const { avgRate, avgRateAuto, valuation, fxLots, ...rest } = a; return rest;
  }
  let x: Account = { ...a };
  if (a.synced && o && a.avgRate == null && a.avgRateAuto == null) Object.assign(x, { avgRate: o.avgRate, avgRateAuto: o.avgRateAuto, valuation: a.valuation ?? o.valuation }); // a re-sync rebuilds the account
  const newCcy = !!o && (o.currency || 'IDR') !== a.currency;
  if (newCcy && x.avgRate === o!.avgRate) { x.avgRate = undefined; x.avgRateAuto = undefined; } // the old average was in another currency
  if (newCcy && x.fxLots === o!.fxLots) delete x.fxLots;
  if (x.fxLots?.length) x = applyLots(x); // balance changes never move an average that comes from transactions
  else if (x.avgRateAuto !== false && !x.needsBalance && x.fxBalance != null) {
    const units = x.fxBalance, live = knownRate(x, s);
    if (units <= 0) x.avgRate = undefined;
    else if (o && !newCcy && !o.needsBalance && o.fxBalance != null && units !== o.fxBalance && a.history?.[a.history.length - 1]?.fx !== units) { // (a history already ending at `units` came from elsewhere with its average)
      const before = x.avgRate ?? seedAvgRate(o, live);
      const next = live ? stepAvg(before, o.fxBalance, units - o.fxBalance, live) : before;
      x.avgRate = next && r4(next);
    } else x.avgRate ??= newCcy ? live : seedAvgRate(x, live);
  }
  if (!x.needsBalance) x.balance = idrValue(x, s);
  for (const k of ['avgRate', 'avgRateAuto', 'valuation'] as const) if (x[k] === undefined) delete x[k];
  return (['balance', 'avgRate', 'avgRateAuto', 'valuation'] as const).some((k) => x[k] !== a[k]) ? x : a;
}

/** Account `a` with a newly typed amount in its own currency: what saving it will give (average rate and rupiah value). */
export const withFxAmount = (a: Account, fxBalance: number, s: Settings): Account => withFxCost(a, { ...a, fxBalance, needsBalance: undefined }, s);

/** Per currency (debts negative): units, weighted average rate, market rate, rupiah at average and at live, unrealised gain. */
export interface FxSummaryRow { code: string; units: number; avgRate: number | null; liveRate: number; atAvg: number; atLive: number; gain: number }
export function fxSummary(d: AppData): FxSummaryRow[] {
  const m = new Map<string, FxSummaryRow & { w: number; wu: number }>();
  for (const a of d.accounts) {
    if (!isFx(a) || a.fxBalance == null || a.needsBalance) continue;
    const code = a.currency!.toUpperCase(), sign = a.kind === 'debt' ? -1 : 1;
    const r = m.get(code) || { code, units: 0, avgRate: null, liveRate: rateOf(d.settings, code), atAvg: 0, atLive: 0, gain: 0, w: 0, wu: 0 };
    m.set(code, r);
    const live = liveIdr(a, d.settings), gain = fxGain(a, d.settings)?.abs ?? 0;
    r.units += sign * a.fxBalance; r.atLive += sign * live; r.atAvg += sign * live - gain; r.gain += gain;
    if (a.avgRate! > 0) { r.w += a.fxBalance * a.avgRate!; r.wu += a.fxBalance; } // weighted by units held
  }
  return [...m.values()].map(({ w, wu, ...r }) => ({ ...r, avgRate: wu ? w / wu : null })).sort((a, z) => Math.abs(z.atLive) - Math.abs(a.atLive));
}
