/**
 * Average acquisition rate (kurs rata-rata) of foreign-currency accounts: moving-average cost, like a stock position.
 *   buy  Δ>0 at rate r:  avg = (avg × units + Δ × r) / (units + Δ)
 *   sell Δ<0:            avg unchanged, units reduce
 *   units reach 0:       reset (the next buy starts a new average)
 * Pure. history.ts applies `withFxCost` to every account on every data update.
 */
import type { Account, AppData, BalancePoint, Settings } from './types';
import { idrValue, isFx, rateForInfo, rateOf, fxGain, liveIdr, rateFor } from './fx';

const r4 = (x: number | undefined) => (x == null ? undefined : Math.round(x * 1e4) / 1e4);

export function stepAvg(avg: number | undefined, units: number, delta: number, rate: number): number | undefined {
  if (units + delta <= 1e-9) return undefined;
  if (delta <= 0) return avg;
  return !(units > 0) || !avg ? rate : (avg * units + delta * rate) / (units + delta);
}

/** `points` = foreign units held and the rate on that day, oldest first. */
export function movingAvgRate(points: { fx: number; rate: number }[]): number | undefined {
  let units = 0, avg: number | undefined;
  for (const p of points) { avg = stepAvg(avg, units, p.fx - units, p.rate); units = Math.max(0, p.fx); }
  return r4(avg);
}

/** Rate of a history point: the live rate recorded then; older points: rupiah value ÷ units (they were valued live). */
const pointRate = (p: BalancePoint) => p.r ?? (p.fx ? p.v / p.fx : 0);
/** Today's rate for this account, or undefined while it is only the built-in approximation (never used as an acquisition rate). */
export const knownRate = (a: Pick<Account, 'currency' | 'rate'>, s: Settings) => { const r = rateForInfo(a, s); return r.src === 'default' ? undefined : r.rate; };

/** Average rate implied by the balance history, then today's balance at the live rate. */
export function seedAvgRate(a: Account, live?: number): number | undefined {
  const points = (a.history || []).filter((p) => p.fx != null).map((p) => ({ fx: p.fx!, rate: pointRate(p) }));
  if (live && a.fxBalance != null) points.push({ fx: a.fxBalance, rate: live });
  return movingAvgRate(points.filter((p) => p.rate > 0 || p.fx <= 0));
}

/** Account `a` (was `o`) with its average rate maintained and `balance` = its rupiah value. Same object when nothing changes. */
export function withFxCost(o: Account | undefined, a: Account, s: Settings): Account {
  if (!isFx(a)) {
    if (a.rate == null && a.avgRate == null && a.avgRateAuto == null && a.valuation == null) return a;
    const { rate, avgRate, avgRateAuto, valuation, ...rest } = a; return rest;
  }
  const x: Account = { ...a };
  if (a.synced && o && a.avgRate == null && a.avgRateAuto == null) Object.assign(x, { avgRate: o.avgRate, avgRateAuto: o.avgRateAuto, valuation: a.valuation ?? o.valuation }); // a re-sync rebuilds the account
  const newCcy = !!o && (o.currency || 'IDR') !== a.currency;
  if (newCcy && x.avgRate === o!.avgRate) { x.avgRate = undefined; x.avgRateAuto = undefined; } // the old average was in another currency
  if (newCcy && x.rate === o!.rate) x.rate = undefined; // so was the account's own rate
  if (x.avgRateAuto !== false && !x.needsBalance && x.fxBalance != null) {
    const units = x.fxBalance, live = knownRate(x, s);
    if (units <= 0) x.avgRate = undefined;
    else if (o && !newCcy && !o.needsBalance && o.fxBalance != null && units !== o.fxBalance && a.history?.[a.history.length - 1]?.fx !== units) { // (a history already ending at `units` came from elsewhere with its average)
      const before = x.avgRate ?? seedAvgRate(o, live);
      x.avgRate = r4(live ? stepAvg(before, o.fxBalance, units - o.fxBalance, live) : before);
    } else x.avgRate ??= newCcy ? live : seedAvgRate(x, live);
  }
  if (!x.needsBalance) x.balance = idrValue(x, s);
  for (const k of ['rate', 'avgRate', 'avgRateAuto', 'valuation'] as const) if (x[k] === undefined) delete x[k];
  return (['balance', 'rate', 'avgRate', 'avgRateAuto', 'valuation'] as const).some((k) => x[k] !== a[k]) ? x : a;
}

/** Account `a` with a newly typed amount in its own currency: what saving it will give (average rate and rupiah value). */
export const withFxAmount = (a: Account, fxBalance: number, s: Settings): Account => withFxCost(a, { ...a, fxBalance, needsBalance: undefined }, s);

/** Per currency (debts negative): units, weighted average rate, weighted rate of the accounts (rateFor), rupiah at average and at live, unrealised gain. */
export interface FxSummaryRow { code: string; units: number; avgRate: number | null; liveRate: number; atAvg: number; atLive: number; gain: number }
export function fxSummary(d: AppData): FxSummaryRow[] {
  const m = new Map<string, FxSummaryRow & { w: number; wu: number; l: number; lu: number }>();
  for (const a of d.accounts) {
    if (!isFx(a) || a.fxBalance == null || a.needsBalance) continue;
    const code = a.currency!.toUpperCase(), sign = a.kind === 'debt' ? -1 : 1;
    const r = m.get(code) || { code, units: 0, avgRate: null, liveRate: rateOf(d.settings, code), atAvg: 0, atLive: 0, gain: 0, w: 0, wu: 0, l: 0, lu: 0 };
    m.set(code, r);
    const live = liveIdr(a, d.settings), gain = fxGain(a, d.settings)?.abs ?? 0;
    r.units += sign * a.fxBalance; r.atLive += sign * live; r.atAvg += sign * live - gain; r.gain += gain;
    if (a.avgRate! > 0) { r.w += a.fxBalance * a.avgRate!; r.wu += a.fxBalance; } // weighted by units held
    r.l += a.fxBalance * rateFor(a, d.settings); r.lu += a.fxBalance; // live rate: same weighting (accounts may have their own)
  }
  return [...m.values()].map(({ w, wu, l, lu, ...r }) => ({ ...r, liveRate: lu ? l / lu : r.liveRate, avgRate: wu ? w / wu : null })).sort((a, z) => Math.abs(z.atLive) - Math.abs(a.atLive));
}
