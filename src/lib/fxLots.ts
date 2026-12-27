/**
 * Transactions inside a foreign-currency account (DCA): when an account has lots, its kurs perolehan comes from them only.
 *   opening / buy / interest  amt at rate r:  avg = (avg × units + amt × r) / (units + amt)
 *   sell amt at rate r:       avg unchanged, units − amt, realised gain = amt × (r − avg)
 *   units reach 0:            reset (the next buy starts a new average)
 * Interest is income received in the currency: its cost basis is the market rate of that day (the form's default).
 * Lots are applied by date; lots of the same day in the order they were entered. Pure.
 */
import type { Account, FxLot, Settings } from './types';
import { rateOf } from './fx';
import { today } from './format';

/** 4 decimals: rates and units are kept without floating-point tails. */
export const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
export const LOT_LABEL: Record<FxLot['type'], string> = { opening: 'Opening balance', buy: 'Buy', sell: 'Sell', interest: 'Interest' };
/** Name of the Excel sheet listing the lots (not read back by the import). */
export const FX_SHEET = 'FX transactions';
export const byDate = (lots: FxLot[]) => [...lots].sort((a, z) => a.date.localeCompare(z.date)); // stable: same day keeps entry order
/** What a lot adds to (or takes from) the balance. */
export const lotDelta = (l: Pick<FxLot, 'type' | 'amount'>) => (l.type === 'sell' ? -l.amount : l.amount);

/** Moving-average step: `delta` units at `rate` on top of `units` held at `avg`. */
export function stepAvg(avg: number | undefined, units: number, delta: number, rate: number): number | undefined {
  if (units + delta <= 1e-9) return undefined;
  if (delta <= 0) return avg;
  return !(units > 0) || !avg ? rate : (avg * units + delta * rate) / (units + delta);
}

export interface LotsSummary { units: number; avgRate?: number; costIdr: number; realizedIdr: number }
export function lotsSummary(lots: FxLot[]): LotsSummary {
  let units = 0, avg: number | undefined, realized = 0;
  for (const l of byDate(lots)) {
    if (l.type === 'sell' && avg) realized += Math.min(l.amount, units) * (l.rate - avg); // only units actually held
    avg = stepAvg(avg, units, lotDelta(l), l.rate);
    units = Math.max(0, r4(units + lotDelta(l)));
  }
  return { units, avgRate: avg && r4(avg), costIdr: Math.round(units * (avg ?? 0)), realizedIdr: Math.round(realized) };
}

/** Lots that count on `date` (e.g. 31 Dec). The opening balance always counts: it is what was held before the first record. */
export const lotsAsOf = (lots: FxLot[], date: string) => lots.filter((l) => l.date <= date || l.type === 'opening');
/** Year the holding started: the earliest opening or buy. */
export const lotsYear = (lots: FxLot[]) => byDate(lots).find((l) => l.type === 'opening' || l.type === 'buy')?.date.slice(0, 4);

/** `a` with the average rate of its lots (the balance is not touched). */
export function applyLots(a: Account): Account {
  const { avgRate, avgRateAuto, ...rest } = a, avg = lotsSummary(a.fxLots || []).avgRate;
  return avg ? { ...rest, avgRate: avg } : rest;
}

/** Balance − units of the lots; 0 without lots or within half a cent. */
export function mismatch(a: Account): number {
  if (!a.fxLots?.length) return 0;
  const d = r4((a.fxBalance ?? 0) - lotsSummary(a.fxLots).units);
  return Math.abs(d) > 0.005 ? d : 0;
}

/** The balance held before the first recorded transaction, so it keeps its cost. */
export const openingLot = (a: Account, s: Settings, id: string): FxLot => ({
  id, type: 'opening', date: a.opened ? `${a.opened.slice(0, 4)}-01-01` : a.updatedAt?.slice(0, 10) || today(), amount: a.fxBalance ?? 0, rate: a.avgRate || rateOf(s, a.currency),
});
