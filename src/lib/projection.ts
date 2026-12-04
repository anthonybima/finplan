import type { AppData, Goal, Settings } from './types';
import { averages } from './analytics';
import { MAIN, accountsIn } from './portfolios';
import { expectedValue, goalMonteCarlo, portfolioStats, quantile, simulate } from './risk';
import { ruleOk } from './incomeSplit';

export const HORIZONS = [1, 3, 5, 10]; // years

/** Share of income (%) the split rule gives a portfolio; 0 when there is no valid rule. */
export const incomePct = (s: Settings, pid: string) => (ruleOk(s.incomeSplit) ? s.incomeSplit!.find((r) => r.portfolio === pid)?.pct || 0 : 0);
const goalsOf = (d: AppData, pid: string) => d.goals.filter((g) => (g.portfolio || MAIN) === pid);

/** What a portfolio receives each month: average income of the last 6 months × its split %; without a rule, the sum of its goals' monthly contributions. */
export function portfolioContribution(d: AppData, pid: string) {
  const pct = incomePct(d.settings, pid);
  return pct > 0
    ? { monthly: (averages(d.txns, 6).income * pct) / 100, pct, from: 'split' as const }
    : { monthly: goalsOf(d, pid).reduce((s, g) => s + g.monthlyContribution, 0), pct: 0, from: 'goals' as const };
}

export interface Projection { years: number; expected: number; p10: number; p90: number; contributed: number }
/** Value after 1 / 3 / 5 / 10 years: expected (steady return) plus the 10th–90th percentile band from a Monte Carlo. */
export function projectValue(i: { value: number; monthly: number; ret: number; vol: number }, sims = 1500, years = HORIZONS): Projection[] {
  const runs = simulate({ start: i.value, monthly: i.monthly, ret: i.ret, vol: i.vol, checkpoints: years.map((y) => y * 12), sims });
  return years.map((y, k) => ({ years: y, expected: expectedValue(i.value, i.monthly, i.ret, y * 12), p10: quantile(runs[k], 0.1), p90: quantile(runs[k], 0.9), contributed: i.value + i.monthly * y * 12 }));
}

/** A portfolio's own projection: its assets, expected return and volatility from its allocation, and its monthly contribution. */
export function portfolioProjection(d: AppData, pid: string, sims?: number) {
  const st = portfolioStats(accountsIn(d, pid)), c = portfolioContribution(d, pid);
  const all = portfolioStats(d.accounts).total;
  const input = { value: st.total, monthly: c.monthly, ret: st.mu, vol: st.sigma };
  return { ...input, ...c, share: all ? st.total / all : 0, rows: projectValue(input, sims) };
}

/**
 * Goal odds. A goal in a portfolio that has an income-split rule uses that portfolio's return / volatility and its share of the
 * portfolio's monthly contribution (by the goals' planned contributions, equally when none is set); otherwise the goal's own asset class.
 */
export function goalOdds(d: AppData, g: Goal, sims = 2000) {
  const pid = g.portfolio || MAIN, st = portfolioStats(accountsIn(d, pid));
  if (!incomePct(d.settings, pid) || !st.total) return { ...goalMonteCarlo(g, sims), viaPortfolio: false };
  const mates = [...goalsOf(d, pid).filter((x) => x.id !== g.id), g], planned = mates.reduce((s, x) => s + x.monthlyContribution, 0);
  const pool = portfolioContribution(d, pid).monthly, share = planned > 0 ? g.monthlyContribution / planned : 1 / mates.length;
  return { ...goalMonteCarlo({ ...g, monthlyContribution: pool > 0 ? pool * share : g.monthlyContribution }, sims, { ret: st.mu, vol: st.sigma }), viaPortfolio: true };
}
