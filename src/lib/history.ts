/**
 * Balance history per account. ONE choke point: store.ts runs `withBalanceHistory(prev, next)` on every data update (edit modal, monthly update,
 * bulk edit, imports, e-statements, connector sync, FX revaluation…), so no caller has to remember to record anything.
 * The same pass keeps the average rate and rupiah value of foreign-currency accounts (lib/fxCost.ts).
 * Pure, so it is unit tested without the UI.
 */
import type { Account, AppData, BalancePoint, HistorySrc } from './types';
import { today } from './format';
import { isFx } from './fx';
import { knownRate, withFxCost } from './fxCost';

export const MAX_POINTS = 60;
const DAY = /^\d{4}-\d{2}-\d{2}/;
const dayOf = (s?: string) => (s && DAY.test(s) ? s.slice(0, 10) : undefined);

/** At most `max` points: the newest half stay as they are, older ones are thinned to one per month (the month-end reading). */
export function capHistory(h: BalancePoint[], max = MAX_POINTS): BalancePoint[] {
  if (h.length <= max) return h;
  const keep = Math.floor(max / 2), recent = h.slice(-keep), months = new Map<string, BalancePoint>();
  for (const p of h.slice(0, -keep)) months.set(p.d.slice(0, 7), p); // later points of a month replace earlier ones
  return [...months.values(), ...recent].slice(-max);
}

/** The reading of an account today (the original-currency amount only for foreign-currency accounts). */
export const pointOf = (a: Account, d: string, src?: HistorySrc, r?: number): BalancePoint => ({ d, v: a.balance, ...(isFx(a) && a.fxBalance != null ? { fx: a.fxBalance, ...(r ? { r } : {}) } : {}), ...(src ? { src } : {}) });

/** Add a reading; a second reading on the same day replaces the first (so frequent price refreshes keep one point per day). */
export const addPoint = (h: BalancePoint[], p: BalancePoint): BalancePoint[] => capHistory([...h.filter((x) => x.d !== p.d), p].sort((a, z) => (a.d < z.d ? -1 : a.d > z.d ? 1 : 0)));

const sameReading = (p: BalancePoint, q: BalancePoint) => p.v === q.v && (p.fx ?? null) === (q.fx ?? null);

/**
 * `next` with every changed account balance recorded in its history (compared with its last point, whatever path changed it).
 * Accounts without history are seeded from their current balance (dated by `updatedAt`): nothing older is invented.
 * Accounts that lost their history in a rebuild (re-sync) get it back from `prev`. Deleted accounts take their history with them.
 * Returns `next` itself when nothing changed, so React state stays stable.
 */
export function withBalanceHistory(prev: AppData | null | undefined, next: AppData, day = today(), src?: HistorySrc): AppData {
  const rates = (d: AppData) => JSON.stringify([d.settings?.usdIdr, d.settings?.fxRates, d.settings?.fxValuation]);
  if (prev && prev.accounts === next.accounts && rates(prev) === rates(next)) return next;
  const old = new Map((prev?.accounts || []).map((a) => [a.id, a]));
  let changed = false;
  const accounts = next.accounts.map((raw) => {
    const o = old.get(raw.id), a = next.settings ? withFxCost(o, raw, next.settings) : raw;
    let h = a.history?.length ? a.history : o?.history?.length ? o.history : undefined;
    let out = h;
    if (!a.needsBalance && Number.isFinite(a.balance)) {
      const cur = pointOf(a, day, src ?? (a.synced ? 'sync' : 'manual'), isFx(a) && next.settings ? knownRate(a, next.settings) : undefined);
      if (!h) {
        // first time we see this account's balance: a changed existing account first keeps its previous reading
        const was = o && !o.needsBalance && Number.isFinite(o.balance) && !sameReading(pointOf(o, ''), pointOf(a, '')) ? pointOf(o, dayOf(o.updatedAt) || day, o.synced ? 'sync' : 'manual') : null;
        out = was ? addPoint([was], cur) : [{ ...cur, d: dayOf(a.updatedAt) || day }];
      } else if (!sameReading(h[h.length - 1], cur)) out = addPoint(h, cur);
      else {
        // only the rate moved (average valuation): keep one market-rate reading per month, e.g. for the SPT on 31 Dec
        const last = h[h.length - 1];
        if (cur.r && cur.r !== last.r && last.r) out = last.d === cur.d ? [...h.slice(0, -1), { ...last, r: cur.r }] : addPoint(h.filter((p) => !(p.ro && p.d.slice(0, 7) === day.slice(0, 7))), { ...cur, ro: true });
      }
    }
    if (out === a.history && a === raw) return raw;
    changed = true;
    return out ? { ...a, history: out } : a;
  });
  return changed ? { ...next, accounts } : next;
}

/** First load: give every account without history its first reading. */
export const seedHistory = (d: AppData): AppData => withBalanceHistory(null, d);

/** A copy of an account to save as a new one: new id, " (copy)" name; account number, sync link, transactions and balance history are not copied (the copy starts its own). */
export function duplicateOf(x: Account, id: string, day = today()): Account {
  const { accountNo, ref, synced, needsBalance, history, fxLots, ...rest } = x; void accountNo; void ref; void synced; void needsBalance; void history; void fxLots;
  return { ...rest, id, name: `${x.name} (copy)`, updatedAt: day };
}
