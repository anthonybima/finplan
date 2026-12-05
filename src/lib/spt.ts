/**
 * SPT Tahunan PPh Orang Pribadi (Coretax): a DRAFT of lampiran harta, utang and tanggungan built from FinPlan's accounts.
 * Pure functions (no React, no I/O) so they can be unit tested; the Excel / PDF files are made in lib/sptExport.ts.
 * Not an official DJP form: report through Coretax.
 */
import type { Account, AppData, Taxpayer } from './types';
import { ownerOf, accountsOfOwner, mainOwner } from './portfolios';
import { groupOf } from './institutions';
import { bondInfo } from './bonds';
import { rateOf, fmtFx, isFx, fmtRate } from './fx';
import { refOf } from './accountNo';
import { monthKey } from './format';
import { yearOf } from './wealthYears';
import { findCode, GROUP_LABEL, type SptCode } from './sptCodes';
import { counterpartyOf, isPersonName } from './loans';

export const WATERMARK = 'DRAF / MOCK';
export const DISCLAIMER = 'DRAF / MOCK — bukan formulir resmi DJP; laporkan melalui Coretax';
export const PTKP_STATUS: Record<NonNullable<Taxpayer['status']>, string> = { TK: 'TK (tidak kawin)', K: 'K (kawin)', HB: 'HB (kawin, penghasilan istri digabung)', PH: 'PH (pisah harta)', MT: 'MT (istri/suami penghasilan sendiri)' };

/** Last completed tax year (today 2026-12-04 → 2025). */
export const defaultTaxYear = (now = new Date()) => now.getFullYear() - 1;

export interface HartaRow {
  kode: string; kodeLegacy: string; kategori: string; nama: string;
  tahunPerolehan: string;      // '' when unknown
  nilaiPerolehan: number;      // 0 = not known
  nilaiSaatIni: number;        // rupiah, 31 December of the tax year (or today's balance, see `basis`)
  keterangan: string;
  accountId: string;
  basis: '31des' | 'saatIni'; // value typed for 31 Dec, or the current balance
}
export interface UtangRow { kode: string; deskripsi: string; pemberiUtang: string; tahun: string; saldo: number; accountId: string; keterangan: string; basis: '31des' | 'saatIni' }
export interface Tanggungan { nama: string; nik: string; hubungan: string; pekerjaan: string }
export interface Penghasilan { rows: { keterangan: string; jumlah: number }[]; total: number }
export interface SptResult {
  year: number; owner: string; taxpayer: Taxpayer;
  harta: HartaRow[]; utang: UtangRow[]; tanggungan: Tanggungan[]; penghasilan: Penghasilan;
  totals: { harta: number; utang: number; hartaBersih: number; penghasilan: number };
  warnings: string[];
}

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

/** Digit runs of 8+ (account numbers) in a label become "···1234": the full number never reaches the SPT. */
const maskNumbers = (s: string) => s.replace(/\d[\d\s-]{6,}\d/g, (m) => refOf(m.replace(/\D/g, '')) || '');

/** "Tabungan BCA ···9990": the account's name plus its masked reference. */
function labelOf(a: Account): string {
  const name = maskNumbers(a.name).replace(/\s{2,}/g, ' ').trim();
  const ref = a.ref || refOf(a.accountNo);
  return ref && !name.includes(ref) && !name.includes(ref.replace('···', '')) ? `${name} ${ref}` : name;
}

const NIK_OK = (s: string) => /^\d{16}$/.test(s.replace(/\D/g, ''));
const NPWP_OK = (s: string) => /^\d{15,16}$/.test(s.replace(/\D/g, ''));
const names = (rows: string[]) => `${rows.slice(0, 4).join(', ')}${rows.length > 4 ? ` +${rows.length - 4} lainnya` : ''}`;

/** The SPT draft for one tax year; `owner` = a name, or 'all' for every account. */
export function buildSpt(d: AppData, year: number, owner = 'all'): SptResult {
  const s = d.settings, main = mainOwner(s), warnings: string[] = [];
  const isMain = owner === 'all' || owner.trim().toLowerCase() === main.toLowerCase();
  const accounts = accountsOfOwner(d, owner);
  const typed = s.sptYearEnd?.[String(year)] || {};
  const harta: HartaRow[] = [], utang: UtangRow[] = [];
  const noYear: string[] = [], current: string[] = [], guessed: string[] = [], noBalance: string[] = [], later: string[] = [];

  for (const a of accounts) {
    const { code, debt, guessed: g } = sptCodeOf(a);
    const label = labelOf(a), y = yearOf(a.opened);
    if (y && y > year) { later.push(label); continue; } // bought / taken after the tax year
    const has = typed[a.id] != null, value = Math.round(has ? typed[a.id] : a.balance);
    if (a.needsBalance && !has && !a.balance) noBalance.push(label);
    if (value <= 0 && !a.needsBalance) continue;
    const basis = has ? '31des' as const : 'saatIni' as const;
    if (!has) current.push(label);
    const c = findCode(code, debt) as SptCode;
    const fx = isFx(a) ? `mata uang ${a.currency}${has ? '' : ` ${fmtFx(a.fxBalance ?? 0, a.currency)} × kurs Rp ${fmtRate(rateOf(s, a.currency))}`}` : '';
    const note = [`Pemilik: ${ownerOf(a, s)}`, a.kind === 'receivable' && counterpartyOf(a) ? `Debitur: ${counterpartyOf(a)}` : '', fx, has ? '' : 'saldo saat ini (bukan per 31 Des)'].filter(Boolean).join('; ');
    if (debt) {
      const g0 = groupOf(a);
      utang.push({ kode: c.code, deskripsi: label, pemberiUtang: counterpartyOf(a) || (g0 !== 'Other' ? g0 : a.name), tahun: a.opened?.slice(0, 4) || '', saldo: value, accountId: a.id, keterangan: note, basis });
      if (!a.opened) noYear.push(label);
    } else {
      if (g) guessed.push(label);
      if (!a.opened) noYear.push(label);
      harta.push({ kode: c.code, kodeLegacy: c.legacy, kategori: GROUP_LABEL[c.group], nama: label, tahunPerolehan: a.opened?.slice(0, 4) || '', nilaiPerolehan: 0, nilaiSaatIni: value, keterangan: note, accountId: a.id, basis });
    }
  }
  const order = (x: { kode: string }, z: { kode: string }) => x.kode.localeCompare(z.kode);
  harta.sort((x, z) => order(x, z) || z.nilaiSaatIni - x.nilaiSaatIni);
  utang.sort((x, z) => order(x, z) || z.saldo - x.saldo);

  // identity: the main taxpayer's saved identity; another owner only has a name
  const tp: Taxpayer = isMain ? { ...(s.taxpayer || {}), name: s.taxpayer?.name?.trim() || s.name?.trim() || undefined } : { name: owner };
  const tanggungan = isMain ? (tp.dependents || []).filter((x) => x.name?.trim()).map((x) => ({ nama: x.name, nik: x.nik || '', hubungan: x.relation, pekerjaan: x.job || '' })) : [];

  // L-1 D: salary income of the year on these accounts
  const ids = new Set(accounts.map((a) => a.id)), perBulan = new Map<string, number>();
  for (const t of d.txns) if (t.type === 'income' && /^salary$/i.test(t.category) && t.date.startsWith(String(year)) && ids.has(t.account)) perBulan.set(monthKey(t.date), (perBulan.get(monthKey(t.date)) || 0) + t.amount);
  const rows = [...perBulan.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, jumlah]) => ({ keterangan: `Gaji ${k}`, jumlah }));
  const penghasilan: Penghasilan = { rows, total: rows.reduce((t, r) => t + r.jumlah, 0) };

  const sum = (xs: number[]) => xs.reduce((t, v) => t + v, 0);
  const totals = { harta: sum(harta.map((r) => r.nilaiSaatIni)), utang: sum(utang.map((r) => r.saldo)), hartaBersih: 0, penghasilan: penghasilan.total };
  totals.hartaBersih = totals.harta - totals.utang;

  if (!tp.name) warnings.push('Nama wajib pajak belum diisi.');
  if (!isMain) warnings.push(`NIK dan NPWP ${owner} belum ada: Pengaturan hanya menyimpan identitas pemilik utama (${main}). Isi manual di Coretax.`);
  else {
    if (!tp.nik) warnings.push('NIK belum diisi.'); else if (!NIK_OK(tp.nik)) warnings.push('NIK harus 16 digit.');
    if (!tp.npwp) warnings.push('NPWP belum diisi.'); else if (!NPWP_OK(tp.npwp)) warnings.push('NPWP harus 15 atau 16 digit.');
    if (!tp.status) warnings.push('Status PTKP (TK/K/HB/PH/MT) belum dipilih.');
  }
  if (later.length) warnings.push(`${later.length} akun tidak dimasukkan karena tahun perolehan setelah ${year}: ${names(later)}.`);
  if (noBalance.length) warnings.push(`${noBalance.length} akun belum punya saldo: ${names(noBalance)}.`);
  if (current.length) warnings.push(`${current.length} baris memakai saldo saat ini, bukan per 31 Desember ${year}: ${names(current)}. Isi nilai 31 Des di tabel.`);
  if (noYear.length) warnings.push(`${noYear.length} baris tanpa tahun perolehan: ${names(noYear)}.`);
  if (guessed.length) warnings.push(`${guessed.length} harta jenisnya tidak dikenali (diberi kode 409, harta bergerak lainnya): ${names(guessed)}. Pilih kode yang sesuai.`);
  if (!penghasilan.rows.length) warnings.push('Tidak ada transaksi pemasukan kategori Salary pada tahun ini: isi L-1 D dari bukti potong 1721-A1.');
  return { year, owner, taxpayer: tp, harta, utang, tanggungan, penghasilan, totals, warnings };
}

/** SPT_OP_2025_Anthony.xlsx / .pdf */
export const sptFileName = (r: Pick<SptResult, 'year' | 'owner'>, ext: 'xlsx' | 'pdf') => `SPT_OP_${r.year}_${r.owner === 'all' ? 'semua' : r.owner.replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '') || 'pemilik'}.${ext}`;
