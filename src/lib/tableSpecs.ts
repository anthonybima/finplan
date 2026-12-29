/**
 * What each table exports: its visible columns as an ExportSpec (lib/tableExport.ts). Pure functions, so they can be unit tested.
 * `ids` = the selected rows (null / empty = every row given). Rupiah amounts, plus the original currency where a table shows one.
 * Exports carry full account and policy numbers (the user's own files); screens and Ask Claude keep the masked ref.
 */
import type { Account, AppData, Goal, Holding, Txn } from './types';
import type { ExportSpec, Column } from './tableExport';
import { today } from './format';
import { groupOf } from './institutions';
import { KIND_LABEL } from './accountKinds';
import { ASSUMPTIONS } from './risk';
import { SOURCE_LABEL, costIDR, valueIDR } from './holdings';
import { isFx, rateInfo, rateOf, fxGain, usedCurrencies, exposure, ccyInfo } from './fx';
import { fxSummary } from './fxCost';
import { byDate, FX_SHEET, LOT_LABEL } from './fxLots';
import { loansOf } from './loans';
import { FREQ, perYear, typeLabel, type Policy } from './insurance';
import { MAIN, ownerOf, portfolioList, portfolioOf } from './portfolios';
import { wealthByYear } from './wealthYears';
import { accountChange, sign } from './growth';
import type { SptResult } from './spt';
import type { Comparison, PortfolioAt } from './versions';

type Ids = Set<string> | null | undefined;
const pick = <T extends { id: string }>(list: T[], ids: Ids) => (ids && ids.size ? list.filter((x) => ids.has(x.id)) : list);
const sub = (ids: Ids, n: number, all: string) => `${ids && ids.size ? `${n} selected of ${all}` : `${n} rows`}`;
const short = (c: keyof typeof ASSUMPTIONS) => ASSUMPTIONS[c].label.split(' (')[0];
const T = (key: string, label: string, width?: number): Column => ({ key, label, type: 'text', width });
const M = (key: string, label: string, currency?: string): Column => ({ key, label, type: 'money', currency });
const file = (name: string, suffix = '') => `finplan-${name}${suffix ? '-' + suffix.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') : ''}-${today()}`;
export const pfNameOf = (d: AppData, id: string) => (id === 'all' ? 'All portfolios' : portfolioList(d.settings).find((p) => p.id === id)?.name || 'Personal');

/** Second sheet of the accounts Excel: every foreign-currency transaction. */
function fxLotsSpec(list: Account[]): ExportSpec {
  return {
    title: FX_SHEET, filename: '',
    columns: [T('account', 'Account', 28), T('currency', 'Currency'), { key: 'date', label: 'Date', type: 'date' }, T('type', 'Type', 18), { key: 'amount', label: 'Amount (original currency)', type: 'number' }, { key: 'rate', label: 'Rate (Rp)', type: 'number' }, M('idr', 'Rupiah'), T('note', 'Note', 30)],
    rows: list.flatMap((a) => byDate(a.fxLots || []).map((l) => ({ account: a.name, currency: a.currency, date: l.date, type: LOT_LABEL[l.type], amount: l.amount, rate: l.rate, idr: Math.round(l.amount * l.rate), note: l.note }))),
  };
}

/** Portfolio → accounts (Table view): one row per account, debts negative. */
export function accountsSpec(d: AppData, ids: Ids, pf = 'all', all = d.accounts): ExportSpec {
  const list = pick(all, ids), pfs = portfolioList(d.settings), lots = fxLotsSpec(list);
  return {
    ...(lots.rows.length ? { more: [lots] } : {}),
    title: 'Accounts', subtitle: `${pfNameOf(d, pf)} · ${sub(ids, list.length, String(all.length))}`, filename: file('accounts', pfNameOf(d, pf)),
    columns: [T('name', 'Account', 28), T('group', 'Bank / app'), T('kind', 'Type'), T('owner', 'Owner'), T('portfolio', 'Portfolio'), T('ref', 'Account no.'), T('currency', 'Currency'), { key: 'native', label: 'Amount (original currency)', type: 'number' }, M('balance', 'Balance (Rp)'), { key: 'avgRate', label: 'Avg rate', type: 'number' }, { key: 'liveRate', label: 'Live rate', type: 'number' }, M('fxGain', 'FX gain (Rp)'), { key: 'rate', label: 'Interest', type: 'percent' }, { key: 'opened', label: 'Since' }, { key: 'maturity', label: 'Maturity', type: 'date' }, { key: 'dlast', label: 'Δ last update', type: 'percent' }, { key: 'dmom', label: 'Δ MoM', type: 'percent' }, { key: 'updated', label: 'Updated', type: 'date' }],
    rows: list.map((a) => ({ ...(({ last, mom }) => ({ dlast: last?.pct ?? null, dmom: mom?.pct ?? null }))(accountChange(a)),
      name: a.name, group: groupOf(a) === 'Other' ? '' : groupOf(a), kind: KIND_LABEL[a.kind] + (a.assetClass && a.kind !== 'debt' ? ` · ${short(a.assetClass)}` : ''), owner: ownerOf(a, d.settings),
      portfolio: pfs.find((p) => p.id === portfolioOf(a))?.name || 'Personal', ref: a.accountNo || a.ref || '', currency: a.currency || 'IDR',
      native: a.needsBalance ? null : (a.kind === 'debt' ? -1 : 1) * (isFx(a) ? a.fxBalance ?? 0 : a.balance), balance: a.needsBalance ? null : (a.kind === 'debt' ? -1 : 1) * a.balance,
      avgRate: isFx(a) ? a.avgRate ?? null : null, liveRate: isFx(a) ? rateOf(d.settings, a.currency) : null, fxGain: fxGain(a, d.settings)?.abs ?? null,
      rate: a.interestRate != null ? a.interestRate / 100 : null, opened: a.opened?.slice(0, 4) || '', maturity: a.maturity, updated: a.updatedAt,
    })),
    totals: { balance: 'sum', fxGain: 'sum' },
  };
}

/** Portfolio positions (Table view). */
export function holdingsSpec(d: AppData, ids: Ids): ExportSpec {
  const list = pick(d.holdings, ids), r = d.settings.usdIdr;
  return {
    title: 'Portfolio positions', subtitle: sub(ids, list.length, String(d.holdings.length)), filename: file('positions'),
    columns: [T('symbol', 'Symbol'), T('name', 'Name', 28), T('broker', 'Broker'), T('cls', 'Class'), T('currency', 'Currency'), { key: 'qty', label: 'Quantity', type: 'number' }, { key: 'avg', label: 'Avg price (original)', type: 'number' }, { key: 'price', label: 'Price (original)', type: 'number' }, M('value', 'Value (Rp)'), M('cost', 'Cost (Rp)'), { key: 'pl', label: 'P/L', type: 'percent' }, { key: 'opened', label: 'Since' }],
    rows: list.map((h: Holding) => { const v = valueIDR(h, r), c = costIDR(h, r); return { symbol: h.symbol, name: h.name, broker: SOURCE_LABEL[h.source], cls: short(h.assetClass), currency: h.currency, qty: h.qty, avg: h.avgPrice, price: h.price, value: v, cost: c, pl: c > 0 ? (v - c) / c : null, opened: h.opened?.slice(0, 4) || '' }; }),
    totals: { value: 'sum', cost: 'sum' },
  };
}

/** Transactions list: income positive, expenses negative, transfers as they are (positive). */
export function txnsSpec(d: AppData, list: Txn[], ids: Ids, label = ''): ExportSpec {
  const rows = pick(list, ids), acct = (id: string) => d.accounts.find((a) => a.id === id)?.name || '';
  return {
    title: 'Transactions', subtitle: [label, sub(ids, rows.length, String(list.length))].filter(Boolean).join(' · '), filename: file('transactions'),
    columns: [{ key: 'date', label: 'Date', type: 'date' }, T('note', 'Description', 34), T('category', 'Category'), T('type', 'Type'), T('account', 'Account'), M('amount', 'Amount (Rp)'), T('source', 'Source')],
    rows: rows.map((t) => ({ date: t.date, note: t.note || t.category, category: t.category, type: t.type, account: acct(t.account), amount: t.type === 'expense' ? -t.amount : t.amount, source: t.source })),
    totals: { amount: 'sum' },
  };
}

/** Loans tab: money lent and borrowed. */
export function loansSpec(d: AppData, ids: Ids): ExportSpec {
  const L = loansOf(d.accounts), rows = pick([...L.to.rows, ...L.from.rows, ...L.cards.rows], ids);
  return {
    title: 'Loans', subtitle: sub(ids, rows.length, String(L.to.rows.length + L.from.rows.length + L.cards.rows.length)), filename: file('loans'),
    columns: [T('dir', 'Direction'), T('who', 'Counterparty', 26), T('name', 'Account'), T('currency', 'Currency'), { key: 'principal', label: 'Principal (original)', type: 'number' }, { key: 'out', label: 'Outstanding (original)', type: 'number' }, M('outIdr', 'Outstanding (Rp)'), { key: 'rate', label: 'Rate', type: 'percent' }, { key: 'start', label: 'Start', type: 'date' }, { key: 'due', label: 'Due', type: 'date' }, { key: 'repaid', label: 'Repaid', type: 'percent' }],
    rows: rows.map((r) => ({ dir: r.card ? 'Card / paylater' : r.direction === 'to' ? 'Lent (piutang)' : 'Borrowed (utang)', who: r.counterparty, name: r.account.name, currency: r.account.currency || 'IDR', principal: r.principal ?? null, out: r.outstanding, outIdr: (r.direction === 'to' ? 1 : -1) * r.account.balance, rate: r.rate ? r.rate / 100 : null, start: r.start, due: r.due, repaid: r.repaid ?? null })),
    totals: { outIdr: 'sum' },
  };
}

/** Plan → Goals. */
export function goalsSpec(d: AppData, goals: Goal[], ids: Ids): ExportSpec {
  const rows = pick(goals, ids), pfs = portfolioList(d.settings);
  return {
    title: 'Goals', subtitle: sub(ids, rows.length, String(goals.length)), filename: file('goals'),
    columns: [T('name', 'Goal', 28), T('portfolio', 'Portfolio'), M('target', 'Target (Rp)'), M('current', 'Saved so far (Rp)'), { key: 'progress', label: 'Progress', type: 'percent' }, { key: 'date', label: 'Target date', type: 'date' }, M('monthly', 'Monthly saving (Rp)'), T('cls', 'Invested in')],
    rows: rows.map((g) => ({ name: g.name, portfolio: pfs.find((p) => p.id === (g.portfolio || MAIN))?.name || 'Personal', target: g.target, current: g.current, progress: g.target ? g.current / g.target : null, date: g.targetDate, monthly: g.monthlyContribution, cls: short(g.assetClass) })),
    totals: { target: 'sum', current: 'sum', monthly: 'sum' },
  };
}

/** Insurance policies (full policy number, like account numbers). */
export function policiesSpec(d: AppData, ids: Ids): ExportSpec {
  const all = d.policies || [], rows = pick(all, ids);
  return {
    title: 'Insurance policies', subtitle: sub(ids, rows.length, String(all.length)), filename: file('insurance'),
    columns: [T('name', 'Policy', 26), T('insurer', 'Insurer'), T('type', 'Type'), T('no', 'Policy no.'), T('insured', 'Insured'), T('currency', 'Currency'), { key: 'cover', label: 'Coverage (original)', type: 'number' }, { key: 'premium', label: 'Premium (original)', type: 'number' }, T('freq', 'Paid'), M('perYear', 'Premium per year (Rp)'), { key: 'end', label: 'Ends', type: 'date' }, { key: 'due', label: 'Next due', type: 'date' }, T('status', 'Status')],
    rows: rows.map((p: Policy) => ({ name: p.name, insurer: p.insurer, type: typeLabel(p.type), no: p.policyNo || '', insured: p.insured, currency: p.currency || 'IDR', cover: p.coverage ?? null, premium: p.premium ?? null, freq: FREQ.find(([f]) => f === (p.premiumFreq || 'monthly'))?.[1] || '', perYear: perYear(p) ? Math.round(perYear(p) * (p.currency && p.currency !== 'IDR' ? rateInfo(d.settings, p.currency).rate : 1)) : null, end: p.endDate, due: p.nextDue, status: p.status || 'active' })),
    totals: { perYear: 'sum' },
  };
}

/** SPT preview: lampiran harta (L-1 A) or utang (L-1 B). */
export function sptSpec(r: SptResult, which: 'harta' | 'utang'): ExportSpec {
  const A = which === 'harta';
  return {
    title: A ? `SPT ${r.year} L-1 A Harta` : `SPT ${r.year} L-1 B Utang`, subtitle: `${r.owner === 'all' ? 'Semua pemilik' : r.owner} · DRAF / MOCK`, filename: file(`spt-${r.year}-${A ? 'harta' : 'utang'}`),
    columns: A
      ? [T('kode', 'Kode'), T('kat', 'Kategori'), T('nama', 'Nama harta', 28), T('thn', 'Tahun perolehan'), M('perolehan', 'Nilai perolehan (Rp)'), M('nilai', `Nilai per 31 Des ${r.year} (Rp)`), T('ket', 'Keterangan', 30)]
      : [T('kode', 'Kode'), T('desk', 'Deskripsi utang', 28), T('pemberi', 'Pemberi utang'), T('thn', 'Tahun'), M('perolehan', 'Jumlah awal / pokok (Rp)'), M('nilai', `Saldo per 31 Des ${r.year} (Rp)`), T('ket', 'Keterangan', 30)],
    rows: A ? r.harta.map((h) => ({ kode: h.kode, kat: h.kategori, nama: h.nama, thn: h.tahunPerolehan, perolehan: h.nilaiPerolehan || null, nilai: h.nilaiSaatIni, ket: h.keterangan }))
      : r.utang.map((u) => ({ kode: u.kode, desk: u.deskripsi, pemberi: u.pemberiUtang, thn: u.tahun, perolehan: u.jumlahAwal, nilai: u.saldo, ket: u.keterangan })),
    totals: { perolehan: 'sum', nilai: 'sum' },
  };
}

/** Portfolio by year opened. */
export function yearSpec(d: AppData): ExportSpec {
  const rows = wealthByYear(d), total = rows.reduce((s, r) => s + r.assets, 0) || 1;
  return {
    title: 'Portfolio by year opened', subtitle: `${rows.reduce((s, r) => s + r.count, 0)} items`, filename: file('by-year'),
    columns: [T('year', 'Year'), { key: 'count', label: 'Items', type: 'number' }, T('names', 'Examples', 34), M('assets', 'Assets today (Rp)'), { key: 'share', label: 'Share', type: 'percent' }, M('debt', 'Debt (Rp)')],
    rows: rows.map((r) => ({ year: r.year === 'unknown' ? 'No year' : String(r.year), count: r.count, names: r.names.slice(0, 3).join(', '), assets: r.assets, share: r.assets / total, debt: r.debt ? -r.debt : null })),
    totals: { count: 'sum', assets: 'sum', debt: 'sum' },
  };
}

/** Portfolio by currency. */
export function currencySpec(d: AppData): ExportSpec {
  const rows = exposure(d, valueIDR), fx = new Map(fxSummary(d).map((r) => [r.code, r]));
  return {
    title: 'Portfolio by currency', subtitle: `USD/IDR ${d.settings.usdIdr}`, filename: file('by-currency'),
    columns: [T('code', 'Currency'), T('label', 'Name'), { key: 'count', label: 'Items', type: 'number' }, { key: 'native', label: 'Amount (original currency)', type: 'number' }, M('net', 'In rupiah (Rp)'), { key: 'usd', label: 'In US$', type: 'number' }, { key: 'share', label: 'Share of assets', type: 'percent' }, { key: 'avgRate', label: 'Avg rate', type: 'number' }, { key: 'liveRate', label: 'Live rate', type: 'number' }, M('fxGain', 'FX gain (Rp)')],
    rows: rows.map((r) => ({ avgRate: fx.get(r.code)?.avgRate ?? null, liveRate: fx.get(r.code)?.liveRate ?? null, fxGain: fx.get(r.code)?.gain ?? null, code: r.code, label: ccyInfo(r.code)?.label || r.code, count: r.count, native: r.code === 'IDR' ? null : r.native, net: r.netIdr, usd: r.netUsd, share: r.share })),
    totals: { count: 'sum', net: 'sum', usd: 'sum', fxGain: 'sum' },
  };
}

/** Exchange rates in use. */
export function ratesSpec(d: AppData): ExportSpec {
  const used = usedCurrencies(d);
  return {
    title: 'Exchange rates', subtitle: 'Foreign currency to rupiah', filename: file('rates'),
    columns: [T('code', 'Pair'), { key: 'rate', label: 'Rate (Rp)', type: 'number' }, T('src', 'Source'), { key: 'at', label: 'As of', type: 'date' }, { key: 'n', label: 'Accounts', type: 'number' }],
    rows: used.map((c) => { const i = rateInfo(d.settings, c); return { code: `${c}/IDR`, rate: i.rate, src: i.src === 'default' ? 'approximate' : i.src === 'live' ? 'live' : 'typed', at: i.at ? i.at.slice(0, 10) : '', n: d.accounts.filter((a) => a.currency === c).length }; }),
  };
}

/** Versions tab: the portfolio as of one version (full account numbers, debts negative). `scope` = portfolio / owner shown. */
export function versionSpec(d: AppData, v: PortfolioAt, label: string, scope: string): ExportSpec {
  return {
    title: 'Portfolio version', subtitle: `${label} · ${scope}`, filename: `finplan-version-${v.date}`,
    columns: [T('name', 'Account', 28), T('ref', 'Account no.'), T('group', 'Bank / app'), T('owner', 'Owner'), T('currency', 'Currency'), { key: 'native', label: 'Amount (original currency)', type: 'number' }, { key: 'rate', label: 'Rate (Rp)', type: 'number' }, M('value', 'Value (Rp)')],
    rows: v.accounts.map(({ account: a, value, fx, rate }) => ({ name: a.name, ref: a.accountNo || a.ref || '', group: groupOf(a) === 'Other' ? '' : groupOf(a), owner: ownerOf(a, d.settings), currency: a.currency || 'IDR', native: fx == null ? null : sign(a) * fx, rate: rate ?? null, value })),
    totals: { value: 'sum' },
  };
}

/** Versions tab: what changed between two versions. */
export function comparisonSpec(c: Comparison, from: string, to: string, scope: string): ExportSpec {
  return {
    title: 'Version comparison', subtitle: `${from} → ${to} · ${scope}`, filename: file('compare'),
    columns: [T('name', 'Account', 28), T('ref', 'Account no.'), T('status', 'Status'), M('before', 'Before (Rp)'), M('after', 'After (Rp)'), M('abs', 'Change (Rp)'), { key: 'pct', label: 'Change %', type: 'percent' }],
    rows: c.rows.map((r) => ({ name: r.account.name, ref: r.account.accountNo || r.account.ref || '', status: r.status, before: r.before, after: r.after, abs: r.abs, pct: r.pct })),
    totals: { before: 'sum', after: 'sum', abs: 'sum' },
  };
}
