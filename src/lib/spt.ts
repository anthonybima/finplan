/**
 * SPT Tahunan PPh Orang Pribadi (Coretax): a DRAFT of lampiran harta, utang and tanggungan built from FinPlan's accounts.
 * Pure functions (no React, no I/O) so they can be unit tested; the Excel / PDF files are made in lib/sptExport.ts.
 * Not an official DJP form: report through Coretax.
 */
import type { Account, AppData, BalancePoint, SptBukti, SptInput, Taxpayer } from './types';
import { ownerOf, accountsOfOwner, mainOwner, ownerList } from './portfolios';
import { groupOf } from './institutions';
import { bondInfo } from './bonds';
import { rateOf, rateInfo, ccyInfo, fmtFx, isFx, fmtRate, liveIdr } from './fx';
import { lotsAsOf, lotsSummary, lotsYear } from './fxLots';
import { refOf } from './accountNo';
import { monthKey, today } from './format';
import { yearOf } from './wealthYears';
import { connId, costIDR, valueIDR } from './holdings';
import { findCode, GROUP_LABEL, inSpt, type SptCode } from './sptCodes';
import { counterpartyOf, isPersonName } from './loans';
import { computeSpt, finalInterest, ptkpLabel, type FinalRow, type TaxResult } from './sptTax';
import { maskRefs, matchPrev, type MatchTarget } from './sptPrev';

export const WATERMARK = 'DRAF / MOCK';
export const DISCLAIMER = 'DRAF / MOCK — bukan formulir resmi DJP; laporkan melalui Coretax';
export const PTKP_STATUS: Record<NonNullable<Taxpayer['status']>, string> = { TK: 'TK (tidak kawin)', K: 'K (kawin)', KI: 'K/I (kawin, penghasilan istri digabung)', HB: 'HB (hidup berpisah)', PH: 'PH (pisah harta)', MT: 'MT (memilih terpisah)' };
/** Key of settings.sptInputs / sptPrev: the year for the main taxpayer, "year|name" for another owner. */
export const sptKey = (s: AppData['settings'], year: number, owner = 'all') => (owner === 'all' || owner.trim().toLowerCase() === mainOwner(s).toLowerCase() ? String(year) : `${year}|${owner.trim()}`);

/** Last completed tax year (today 2026-12-04 → 2025). */
/** Tax year to open: the year still being prepared from October (year-end balances are near), else the year being filed (due 31 March). */
export const defaultTaxYear = (now = new Date()) => (now.getMonth() >= 9 ? now.getFullYear() : now.getFullYear() - 1);

/** Foreign-currency detail of a row; all unset for rupiah. */
export interface FxInfo {
  currency?: string;    // ISO code
  fxAmount?: number;    // units of that currency behind nilaiSaatIni / saldo (31 Dec)
  rateYearEnd?: number; // rupiah per unit used for nilaiSaatIni / saldo
  rateCost?: number;    // rupiah per unit used for nilaiPerolehan
  rateSource?: string;  // where rateYearEnd comes from
}
export interface HartaRow extends FxInfo {
  kode: string; kodeLegacy: string; kategori: string; nama: string;
  tahunPerolehan: string;      // '' when unknown
  nilaiPerolehan: number;      // 0 = not known
  nilaiSaatIni: number;        // rupiah, 31 December of the tax year (or today's balance, see `basis`)
  keterangan: string;
  accountId: string;
  noRekening?: string;          // full account number, for exports only (screens show the masked ref)
  basis: Basis;
  estimasiPerolehan?: boolean; // cost taken from synced positions at today's exchange rate
}
/** Where a year-end value comes from: typed for 31 Dec, the account's balance history, the current balance, or last year's SPT. */
export type Basis = '31des' | 'riwayat' | 'saatIni' | 'sptLalu';
export interface UtangRow extends FxInfo { kode: string; deskripsi: string; pemberiUtang: string; tahun: string; saldo: number; accountId: string; keterangan: string; basis: Basis; jumlahAwal: number /* loan principal in rupiah when known, else the balance */ }
/** Foreign-currency rows of one currency and position (harta / utang), in rupiah. */
export interface FxTotal { currency: string; pos: 'Harta' | 'Utang'; units: number; perolehanIdr: number; nilai31Idr: number; rate: number; avg: number; source: string }
export interface Tanggungan { nama: string; nik: string; hubungan: string; pekerjaan: string }
export interface Penghasilan { rows: { keterangan: string; jumlah: number }[]; total: number }
export interface SptResult {
  year: number; owner: string; taxpayer: Taxpayer;
  excluded: Account[];        // "Lapor di SPT" switched off: in no row, total or tax figure
  harta: HartaRow[]; utang: UtangRow[]; tanggungan: Tanggungan[]; penghasilan: Penghasilan;
  totals: { harta: number; hartaPerolehan: number; perolehanMissing: number; utang: number; utangPerolehan: number; hartaBersih: number; penghasilan: number };
  valas: FxTotal[];
  tax: TaxResult | null;       // null = family summary of several owners (each files their own SPT)
  input: SptInput; bukti: SptBukti[];
  final: (FinalRow & { sumber: string })[];
  family: FamilyRow[];         // per owner, only for "Semua pemilik" with more than one owner
  compare: Compare | null;     // against last year's imported SPT
  warnings: string[];
}
export interface FamilyRow { owner: string; harta: number; utang: number; hartaBersih: number; neto: number; status: string; terutang: number; kurangLebih: number; pphFinal: number }
export interface CompareRow { key: string; kode: string; nama: string; prev: number; now: number; status: 'cocok' | 'baru' | 'belum' | 'disimpan' | 'dilepas'; accountId?: string; debt: boolean }
export interface Compare { year: number; rows: CompareRow[]; hartaBersihPrev: number; hartaBersih: number }

const VEHICLE = /mobil|motor|kendaraan|\bcar\b|vehicle|sepeda motor|truk|truck/i;
const BUSINESS = /usaha|bisnis|niaga|operasional|business|commercial/i;
const SHOP = /ruko|rumah toko|toko|gudang|pabrik|komersial|kios/i;
const TIME_DEPOSIT = /deposito|time deposit|\bdepo\b/i;
const GOVT_BOND = /sbn|\bori\b|\bsr\d|\bst\d|sukuk (negara|ritel)|surat (utang|berharga) negara|obligasi (negara|ri)|government|govt/i;
const CORP_BOND = /korporasi|corporate|\bmtn\b/i;
const PRECIOUS = /antam|batangan|logam mulia|perhiasan|jewel|emas fisik|physical/i;
const PRIVATE_LENDER = /teman|keluarga|saudara|pribadi|family|friend|personal/i;

/** Which SPT code an account falls under (its own `sptCode` wins); `guessed` = the kind could not be recognised. */
export function sptCodeOf(a: Account): { code: string; debt: boolean; guessed?: boolean } {
  const debt = a.kind === 'debt';
  if (a.sptCode && findCode(a.sptCode, debt)) return { code: a.sptCode, debt };
  const t = (c: string, guessed?: boolean) => ({ code: c, debt, ...(guessed ? { guessed } : {}) });
  const n = a.name;
  const who = counterpartyOf(a); // loan record: a person lent to / borrowed from me → "lainnya"; a company or bank → the bank / receivable code
  if (debt) return t(who ? (isPersonName(who) ? '109' : '101') : PRIVATE_LENDER.test(n) ? '109' : '101');
  if (a.kind === 'receivable') return t(who && isPersonName(who) ? '209' : '201');
  if (a.kind === 'cash') return t('101');
  if (a.kind === 'ewallet') return t('109');
  if (a.kind === 'bank') return t(/giro|current/i.test(n) ? '103' : TIME_DEPOSIT.test(n) || a.tenorMonths || a.maturity ? '104' : '102');
  if (a.kind === 'asset' && VEHICLE.test(n)) return t(BUSINESS.test(n) ? '403' : '401');
  switch (a.assetClass) {
    case 'cash': return t('109');
    case 'deposit': return t('104');
    case 'bond': return t(bondInfo(n) || GOVT_BOND.test(n) ? '302' : CORP_BOND.test(n) ? '303' : '302');
    case 'mutualfund': return t('304');
    case 'stock': return t('301');
    case 'crypto': return t('309');
    case 'gold': return t(PRECIOUS.test(n) ? '409' : '309');
    case 'property': return t(SHOP.test(n) ? '502' : '501');
  }
  return t('409', true);
}


/** "Tabungan BCA ···9990": the account's name plus its masked reference. */
function labelOf(a: Account): string {
  const name = maskRefs(a.name).replace(/\s{2,}/g, ' ').trim();
  const ref = a.ref || refOf(a.accountNo);
  return ref && !name.includes(ref) && !name.includes(ref.replace('···', '')) ? `${name} ${ref}` : name;
}

const NIK_OK = (s: string) => /^\d{16}$/.test(s.replace(/\D/g, ''));
const NPWP_OK = (s: string) => /^\d{15,16}$/.test(s.replace(/\D/g, ''));
const names = (rows: string[]) => `${rows.slice(0, 4).join(', ')}${rows.length > 4 ? ` +${rows.length - 4} lainnya` : ''}`;

const sum = (xs: number[]) => xs.reduce((t, v) => t + v, 0);

const positionsOf = (d: AppData, id: string) => d.holdings.filter((h) => !h.excluded && connId(h) === id);
/** Nilai perolehan of a synced account from its positions (0 unless every position has an average price). */
function syncedCost(d: AppData, id: string): number {
  const hs = positionsOf(d, id);
  return hs.length && hs.every((h) => h.avgPrice > 0) ? Math.round(sum(hs.map((h) => costIDR(h, d.settings.usdIdr)))) : 0;
}
const RATE_SOURCE = { live: 'kurs live', manual: 'kurs diisi manual', default: 'kurs perkiraan' } as const;
/** Market rate at 31 Dec of the tax year: today's app rate while the year is running, else the rate of the last history
 *  reading on or before that day (the app rate, marked as an estimate, when none was recorded). */
function yearEndRate(s: AppData['settings'], currency: string, year: number, point?: BalancePoint) {
  if (year < Number(today().slice(0, 4))) return point?.r ? { rate: point.r, source: 'riwayat saldo' } : { rate: rateOf(s, currency), source: RATE_SOURCE.default };
  return { rate: rateOf(s, currency), source: RATE_SOURCE[rateInfo(s, currency).src] };
}
/** Currency, units and rate of a synced account's row: only when every position is in US$, and units only when the value
 *  equals those positions at today's USD/IDR (an older or typed value has no US$ amount to show). */
function syncedFxInfo(d: AppData, id: string, value: number): FxInfo {
  const s = d.settings, hs = positionsOf(d, id);
  if (!hs.length || !hs.every((h) => h.currency === 'USD')) return {};
  if (Math.round(sum(hs.map((h) => valueIDR(h, s.usdIdr)))) !== value) return { currency: 'USD' };
  return { currency: 'USD', fxAmount: sum(hs.map((h) => h.qty * h.price)), rateYearEnd: s.usdIdr, rateSource: RATE_SOURCE[rateInfo(s, 'USD').src] };
}
/** "USD 2.100,00 @ 18.420" (files) or, with `symbol`, "US$ 2.100 @ Rp 18.420" (screen); '' for rupiah rows. */
export function valasText(x: FxInfo, symbol = false): string {
  if (!x.currency) return '';
  const info = ccyInfo(x.currency), code = symbol ? info?.symbol || x.currency : x.currency;
  if (x.fxAmount == null) return code;
  const n = new Intl.NumberFormat('id-ID', { minimumFractionDigits: symbol ? 0 : 2, maximumFractionDigits: 2 }).format(x.fxAmount);
  return `${code} ${n}${x.rateYearEnd ? ` @ ${symbol ? 'Rp ' : ''}${fmtRate(x.rateYearEnd)}` : ''}`;
}
/** Typed / carried cost of an account: this year's, else the latest earlier year's. */
function costFor(d: AppData, year: number, id: string) {
  const years = Object.keys(d.settings.sptInputs || {}).filter((k) => /^\d{4}$/.test(k) && Number(k) <= year).sort().reverse();
  for (const k of years) { const c = d.settings.sptInputs![k].cost?.[id]; if (c) return c; }
  return undefined;
}

/** The SPT draft for one tax year; `owner` = a name, or 'all' for every account. */
export function buildSpt(d: AppData, year: number, owner = 'all'): SptResult {
  const s = d.settings, main = mainOwner(s), warnings: string[] = [];
  const isMain = owner === 'all' || owner.trim().toLowerCase() === main.toLowerCase();
  const owned = accountsOfOwner(d, owner), accounts = owned.filter(inSpt), excluded = owned.filter((a) => !inSpt(a));
  const typed = s.sptYearEnd?.[String(year)] || {};
  const key = sptKey(s, year, owner), input = s.sptInputs?.[key] || {};
  const harta: HartaRow[] = [], utang: UtangRow[] = [], targets: MatchTarget[] = [];
  const noYear: string[] = [], current: string[] = [], old: string[] = [], guessed: string[] = [], noBalance: string[] = [], later: string[] = [], noCost: string[] = [];

  for (const a of accounts) {
    const { code, debt, guessed: g } = sptCodeOf(a);
    const label = labelOf(a), y = yearOf(a.opened);
    if (y && y > year) { later.push(label); continue; } // bought / taken after the tax year
    // value on 31 Dec: a value you typed, else the last history reading on or before that day, else today's balance
    const has = typed[a.id] != null, last = a.history?.filter((p) => p.d <= `${year}-12-31`).pop(), point = has ? undefined : last;
    // foreign currency: units of that day × the 31 Dec market rate, never the average-rate valuation
    const fxa = isFx(a) && !a.synced, units = fxa ? last?.fx ?? a.fxBalance : undefined;
    const end = fxa ? yearEndRate(s, a.currency!, year, last) : undefined;
    const value = Math.round(has ? typed[a.id] : units != null ? units * end!.rate : point ? point.v : liveIdr(a, s));
    if (a.needsBalance && !has && !point && !a.balance) noBalance.push(label);
    if (value <= 0 && (point || !a.needsBalance)) continue;
    const basis: Basis = has ? '31des' : point ? 'riwayat' : 'saatIni';
    const valas: FxInfo = a.synced ? syncedFxInfo(d, a.id, value) : !fxa ? {} : !units ? { currency: a.currency } : {
      currency: a.currency, fxAmount: units, rateYearEnd: has ? value / units : end!.rate, rateSource: has ? 'nilai 31 Des diisi manual' : end!.source };
    if (basis === 'saatIni') current.push(label);
    else if (point && point.d < `${year}-12-01`) old.push(`${label} (${point.d})`);
    const c = findCode(code, debt) as SptCode;
    // kurs perolehan: with transactions, the weighted average of those up to 31 Dec of the tax year
    const lots = isFx(a) && a.fxLots?.length ? a.fxLots : undefined;
    const costRate = lots ? lotsSummary(lotsAsOf(lots, `${year}-12-31`)).avgRate : a.avgRate;
    const fx = isFx(a) ? `mata uang ${a.currency}${has || units == null ? '' : ` ${fmtFx(units, a.currency)} × kurs Rp ${fmtRate(end!.rate)}`}` : '';
    const note = [`Pemilik: ${ownerOf(a, s)}`, a.kind === 'receivable' && counterpartyOf(a) ? `Debitur: ${counterpartyOf(a)}` : '', fx,
      isFx(a) && costRate ? `kurs perolehan Rp ${fmtRate(costRate)}` : '',
      basis === 'saatIni' ? 'saldo saat ini (bukan per 31 Des)' : point ? `saldo riwayat ${point.d}` : ''].filter(Boolean).join('; ');
    const cost = costFor(d, year, a.id), tahun = (lots && lotsYear(lots)) || a.opened?.slice(0, 4) || cost?.tahun || '';
    targets.push({ id: a.id, kode: c.code, nama: label, ref: a.ref || refOf(a.accountNo), currency: a.currency, debt });
    if (!tahun) noYear.push(label);
    if (debt) {
      const g0 = groupOf(a);
      utang.push({ kode: c.code, deskripsi: label, pemberiUtang: counterpartyOf(a) || (g0 !== 'Other' ? g0 : a.name), tahun, saldo: value, accountId: a.id, keterangan: note, basis, ...valas,
        // original amount: the principal (in the account's currency: × kurs perolehan, else the 31 Dec rate), else the balance
        jumlahAwal: a.loan?.principal ? Math.round(a.loan.principal * (isFx(a) ? costRate || valas.rateYearEnd || end?.rate || rateOf(s, a.currency) : 1)) : value });
    } else {
      if (g) guessed.push(label);
      // cost: typed or carried; rupiah cash at its balance (face value); synced positions from their average price
      // foreign currency with an average rate: nilai perolehan = units × kurs perolehan
      const fxCost = fxa && costRate && units != null ? Math.round(units * costRate) : 0;
      const typedCost = cost?.nilai || 0, kas = c.group === 'kas', sc = !typedCost && !fxCost && !kas && a.synced ? syncedCost(d, a.id) : 0;
      const known = fxCost ? typedCost || fxCost : kas && !isFx(a) && !valas.currency ? value : typedCost || sc;
      // every harta row needs a nilai perolehan: with no cost known, the 31 Dec value stands in (marked; a typed cost wins)
      const nilaiPerolehan = known || value, perolehanDefault = !known && value > 0;
      if (!nilaiPerolehan) noCost.push(label);
      // rate behind a cost in foreign units: the average rate (units × avg), or today's rate for synced positions' average price
      const rateCost = fxCost && !typedCost ? costRate : sc && valas.currency ? s.usdIdr : undefined;
      harta.push({ kode: c.code, kodeLegacy: c.legacy, kategori: GROUP_LABEL[c.group], nama: label, tahunPerolehan: tahun, nilaiPerolehan, nilaiSaatIni: value, keterangan: sc ? `${note}; nilai perolehan estimasi dari harga rata-rata posisi` : perolehanDefault ? `${note}; nilai perolehan = nilai 31 Des (belum diisi)` : note, accountId: a.id, noRekening: a.accountNo || undefined, basis, ...valas, ...(rateCost ? { rateCost } : {}), ...(sc || perolehanDefault ? { estimasiPerolehan: true } : {}) });
    }
  }

  // last year's SPT: compare, and add the rows without an account that you chose to keep
  const owners = owner === 'all' ? ownerList(d) : [], isFamily = owners.length > 1;
  const prev = isFamily ? undefined : s.sptPrev?.[sptKey(s, year - 1, owner)];
  let compare: Compare | null = null, undecided = 0;
  if (prev) {
    const match = matchPrev(prev, targets), rows: CompareRow[] = [], used = new Set([...match.values()].map((p) => p.key));
    // last year's rows of accounts you no longer report are dropped too (not offered to be kept as "missing")
    const left = (xs: typeof prev.harta) => xs.filter((p) => !used.has(p.key));
    const off = excluded.map((a) => { const { code, debt } = sptCodeOf(a); return { id: a.id, kode: code, nama: labelOf(a), ref: a.ref || refOf(a.accountNo), currency: a.currency, debt }; });
    for (const p of matchPrev({ ...prev, harta: left(prev.harta), utang: left(prev.utang) }, off).values()) used.add(p.key);
    const now = new Map<string, number>([...harta.map((h) => [h.accountId, h.nilaiSaatIni] as const), ...utang.map((u) => [u.accountId, u.saldo] as const)]);
    for (const t of targets) { const p = match.get(t.id); rows.push({ key: p?.key || t.id, kode: t.kode, nama: t.nama, prev: p ? p.nilai || p.perolehan : 0, now: now.get(t.id) || 0, status: p ? 'cocok' : 'baru', accountId: t.id, debt: t.debt }); }
    for (const p of [...prev.harta, ...prev.utang]) {
      if (used.has(p.key)) continue;
      const debt = p.key.startsWith('u'), v = p.nilai || p.perolehan, pick = input.carry?.[p.key], c = findCode(p.kode, debt);
      rows.push({ key: p.key, kode: p.kode, nama: p.nama, prev: v, now: pick === 'keep' ? v : 0, status: pick === 'keep' ? 'disimpan' : pick === 'disposed' ? 'dilepas' : 'belum', debt });
      if (!pick) undecided++;
      if (pick !== 'keep') continue;
      const note = `dari SPT ${prev.year}; tidak ada akunnya di FinPlan, nilai belum diperbarui`;
      if (debt) utang.push({ kode: p.kode, deskripsi: p.nama, pemberiUtang: p.nama, tahun: p.tahun, saldo: v, accountId: `prev:${p.key}`, keterangan: note, basis: 'sptLalu', jumlahAwal: v });
      else harta.push({ kode: p.kode, kodeLegacy: c?.legacy || '', kategori: c ? GROUP_LABEL[c.group] : '', nama: p.nama, tahunPerolehan: p.tahun, nilaiPerolehan: p.perolehan || v, nilaiSaatIni: v, keterangan: note, accountId: `prev:${p.key}`, basis: 'sptLalu' });
    }
    const net = (f: 'prev' | 'now') => sum(rows.map((r) => (r.debt ? -r[f] : r[f])));
    compare = { year: prev.year, rows, hartaBersihPrev: net('prev'), hartaBersih: net('now') };
  }
  const members = isFamily ? owners.map((o) => ({ owner: o, r: buildSpt(d, year, o) })) : [];
  // a family summary also holds each owner's rows kept from last year's SPT
  for (const m of members) { harta.push(...m.r.harta.filter((h) => h.basis === 'sptLalu')); utang.push(...m.r.utang.filter((u) => u.basis === 'sptLalu')); }
  const order = (x: { kode: string }, z: { kode: string }) => x.kode.localeCompare(z.kode);
  harta.sort((x, z) => order(x, z) || z.nilaiSaatIni - x.nilaiSaatIni);
  utang.sort((x, z) => order(x, z) || z.saldo - x.saldo);

  // identity: the main taxpayer's saved identity; another owner only has a name
  const tp: Taxpayer = isMain ? { ...(s.taxpayer || {}), name: s.taxpayer?.name?.trim() || s.name?.trim() || undefined } : { name: owner };
  const status = input.status || (isMain ? tp.status : undefined);
  const tanggungan = isMain ? (tp.dependents || []).filter((x) => x.name?.trim()).map((x) => ({ nama: x.name, nik: x.nik || '', hubungan: x.relation, pekerjaan: x.job || '' })) : [];
  tp.status = status;

  // salary income of the year on these accounts (transactions without a known account belong to the main taxpayer)
  // income is taxable whichever account it lands in, so accounts switched off "Lapor di SPT" still count here
  const ids = new Set(owned.map((a) => a.id)), known = new Set(d.accounts.map((a) => a.id)), perBulan = new Map<string, number>();
  for (const t of d.txns) if (t.type === 'income' && /^salary$/i.test(t.category) && t.date.startsWith(String(year)) && (ids.has(t.account) || (isMain && !known.has(t.account)))) perBulan.set(monthKey(t.date), (perBulan.get(monthKey(t.date)) || 0) + t.amount);
  const salary = sum([...perBulan.values()]);

  const family: FamilyRow[] = members.map(({ owner: o, r }) => {
    const t = r.tax!;
    return { owner: o, harta: r.totals.harta, utang: r.totals.utang, hartaBersih: r.totals.hartaBersih, neto: t.neto, status: ptkpLabel(t.status, t.dependents), terutang: t.terutang, kurangLebih: t.kurangLebih, pphFinal: sum(r.final.map((f) => f.pph)) };
  });
  const bukti = input.bukti || [];
  const tax = family.length ? null : computeSpt({ status, dependents: input.dependents ?? tanggungan.length, bruto: input.bruto, neto: input.neto, netoLain: input.netoLain, salaryTxns: salary, bukti });
  const rows = input.neto || input.bruto
    ? [{ keterangan: input.neto ? 'Penghasilan neto dari pekerjaan (diisi)' : 'Penghasilan bruto dikurangi biaya jabatan', jumlah: tax!.neto - (input.netoLain || 0) }]
    : [...perBulan.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, jumlah]) => ({ keterangan: `Gaji ${k}`, jumlah }));
  const penghasilan: Penghasilan = { rows, total: sum(rows.map((r) => r.jumlah)) };
  const valueOf = new Map(harta.map((h) => [h.accountId, h.nilaiSaatIni]));
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const final = finalInterest(accounts, year, (a) => valueOf.get(a.id) ?? 0).map((f) => ({ ...f, sumber: labelOf(byId.get(f.accountId)!) }));

  const totals = { harta: sum(harta.map((r) => r.nilaiSaatIni)), hartaPerolehan: sum(harta.map((r) => r.nilaiPerolehan)), perolehanMissing: harta.filter((r) => /belum diisi/.test(r.keterangan)).length, // rows whose cost is the 31 Dec stand-in
    utang: sum(utang.map((r) => r.saldo)), utangPerolehan: sum(utang.map((r) => r.jumlahAwal)), hartaBersih: 0, penghasilan: penghasilan.total };
  totals.hartaBersih = totals.harta - totals.utang;

  if (!tp.name) warnings.push('Nama wajib pajak belum diisi.');
  if (!isMain) warnings.push(`NIK dan NPWP ${owner} belum ada: Pengaturan hanya menyimpan identitas pemilik utama (${main}). Isi manual di Coretax.`);
  else {
    if (!tp.nik) warnings.push('NIK belum diisi.'); else if (!NIK_OK(tp.nik)) warnings.push('NIK harus 16 digit.');
    if (!tp.npwp) warnings.push('NPWP belum diisi.'); else if (!NPWP_OK(tp.npwp)) warnings.push('NPWP harus 15 atau 16 digit.');
  }
  if (family.length) warnings.push('Ringkasan keluarga bukan satu SPT: pilih pemilik untuk menghitung PTKP dan PPh masing-masing.');
  else {
    if (!status) warnings.push('Status PTKP belum dipilih: dihitung sebagai TK.');
    if (status === 'HB') warnings.push('HB berarti hidup berpisah (PTKP seperti TK). Bila penghasilan istri digabung, pilih K/I.');
    if (status === 'PH' || status === 'MT') warnings.push('PH / MT dihitung dari penghasilan gabungan suami istri lalu dibagi proporsional: angka PPh di sini hanya perkiraan (PTKP K).');
    if (tax!.netoSource === 'transaksi') warnings.push('Penghasilan neto diperkirakan dari transaksi Salary (uang yang diterima): isi angka bukti potong 1721-A1.');
    if (tax!.netoSource === 'kosong') warnings.push('Penghasilan neto belum ada: isi dari bukti potong 1721-A1.');
  }
  if (accounts.some((a) => a.kind === 'receivable' && a.interestRate)) warnings.push('Bunga pinjaman yang Anda berikan tidak final: tambahkan ke penghasilan neto lain.');
  if (year >= Number(today().slice(0, 4))) warnings.push(`Tahun pajak ${year} belum berakhir: semua angka sementara.`);
  if (later.length) warnings.unshift(`${later.length} akun tidak dimasukkan karena dibuka/diperoleh setelah ${year} (masuk SPT ${year + 1}): ${names(later)}. Pilih tahun pajak ${year + 1} untuk melihatnya.`);
  if (noBalance.length) warnings.push(`${noBalance.length} akun belum punya saldo: ${names(noBalance)}.`);
  if (current.length) warnings.push(`${current.length} baris memakai saldo saat ini, bukan per 31 Desember ${year}: ${names(current)}. Isi nilai 31 Des di tabel.`);
  if (old.length) warnings.push(`${old.length} baris memakai saldo riwayat sebelum Desember ${year}: ${names(old)}. Periksa nilainya.`);
  if (noCost.length) warnings.push(`${noCost.length} harta tanpa nilai perolehan: ${names(noCost)}. Isi di tabel atau impor SPT tahun lalu.`);
  if (noYear.length) warnings.push(`${noYear.length} baris tanpa tahun perolehan: ${names(noYear)}.`);
  if (guessed.length) warnings.push(`${guessed.length} harta jenisnya tidak dikenali (diberi kode 409, harta bergerak lainnya): ${names(guessed)}. Pilih kode yang sesuai.`);
  if (undecided) warnings.push(`${undecided} baris SPT ${year - 1} belum ada di FinPlan dan belum diputuskan (simpan atau dilepas): belum dihitung.`);
  return { year, owner, taxpayer: tp, excluded, harta, utang, tanggungan, penghasilan, totals, valas: fxTotals(harta, utang), tax, input, bukti, final, family, compare, warnings };
}

/** One line per currency (assets and debts apart): units, rupiah at cost and on 31 Dec, effective 31 Dec rate = rupiah ÷ units,
 *  weighted kurs perolehan = Σ units × cost rate ÷ Σ units. Rows without a unit amount add to the rupiah totals only. */
export function fxTotals(harta: HartaRow[], utang: UtangRow[]): FxTotal[] {
  const rows = [...harta.map((h) => ({ ...h, pos: 'Harta' as const, idr: h.nilaiSaatIni, cost: h.nilaiPerolehan })), ...utang.map((u) => ({ ...u, pos: 'Utang' as const, idr: u.saldo, cost: u.jumlahAwal }))].filter((x) => x.currency);
  const groups = new Map<string, typeof rows>();
  for (const x of rows) groups.set(`${x.currency}|${x.pos}`, [...(groups.get(`${x.currency}|${x.pos}`) || []), x]);
  return [...groups.values()].map((xs) => {
    const held = xs.filter((x) => x.fxAmount != null), units = sum(held.map((x) => x.fxAmount!));
    const rated = held.filter((x) => x.rateCost), ratedUnits = sum(rated.map((x) => x.fxAmount!));
    return {
      currency: xs[0].currency!, pos: xs[0].pos, units, perolehanIdr: sum(xs.map((x) => x.cost)), nilai31Idr: sum(xs.map((x) => x.idr)),
      rate: units ? sum(held.map((x) => x.idr)) / units : 0,
      avg: ratedUnits ? sum(rated.map((x) => x.fxAmount! * x.rateCost!)) / ratedUnits : 0,
      source: [...new Set([...held.map((x) => x.rateSource), ...(rated.length ? ['kurs perolehan'] : [])].filter(Boolean))].join(', '),
    };
  }).sort((a, z) => a.currency.localeCompare(z.currency) || a.pos.localeCompare(z.pos));
}

/** SPT_OP_2025_Anthony.xlsx / .pdf */
export const sptFileName = (r: Pick<SptResult, 'year' | 'owner'>, ext: 'xlsx' | 'pdf') => `SPT_OP_${r.year}_${r.owner === 'all' ? 'semua' : r.owner.replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '') || 'pemilik'}.${ext}`;
