/**
 * Classic Indonesian loan agreement (Surat Perjanjian Utang Piutang) for a loan of the Loans tab, or as a blank template.
 * `loanDocModel` (pure data) → `loanDocBlocks` (the text, Indonesian or English) → Word / PDF; `loanXlsx` for the key terms and schedule.
 * NIK / NPWP and account numbers are never read: identity numbers stay blank lines to be written by hand.
 */
import type { Account, AppData, Settings } from './types';
import { addMonths, monthsBetween, today } from './format';
import { isFx } from './fx';
import { directionOf, loanRow, type Direction } from './loans';
import { addAoaSheet, dateSerial, loadPdfLibs, pdfText, saveFile, xlFormat, type Cell } from './tableExport';
import { downloadText } from './holdings';

declare module './types' {
  interface Settings {
    /** Last place / own address typed for a loan agreement (never an identity number). */
    loanDoc?: { place?: string; address?: string };
  }
}

export type DocLang = 'id' | 'en';
export type DocKind = 'docx' | 'pdf' | 'xlsx';
export const DISCLAIMER = { id: 'Template — periksa dengan notaris/ahli hukum sebelum ditandatangani.', en: 'Template — have it reviewed by a notary / legal expert before signing.' };
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const BLANK = '……………';

export interface Party { name?: string; address?: string }
export interface LoanDocOpts {
  lang?: DocLang;
  direction?: Direction;  // blank templates: 'to' = you lend, 'from' = you borrow
  number?: string; seq?: number;
  place?: string; date?: string;
  lender?: Party; borrower?: Party;
  interest?: number;      // % per year; 0 = no interest
  installments?: number;  // 1 = one single payment
  penalty?: string;       // % of the late amount per day
  collateral?: string;
}
export interface ScheduleRow { no: number; date?: string; principal?: number; interest?: number; amount?: number; remaining?: number }
export interface CardRow { date?: string; amount?: number; remaining?: number }
export interface LoanDoc {
  lang: DocLang; direction: Direction; blank: boolean;
  number: string; place: string; date?: string;
  lender: Party; borrower: Party;
  currency: string; principal?: number; rate?: number; interestTotal: number; total?: number;
  start?: string; due?: string; months?: number; installments?: number;
  penalty: string; collateral: string;
  schedule: ScheduleRow[]; payments: CardRow[]; card: CardRow[]; filename: string;
}

/* ---------- words, numbers, dates ---------- */

const SATUAN = ['', 'satu', 'dua', 'tiga', 'empat', 'lima', 'enam', 'tujuh', 'delapan', 'sembilan', 'sepuluh', 'sebelas'];
function idWords(n: number): string {
  const join = (head: string, rest: number) => (rest ? `${head} ${idWords(rest)}` : head);
  if (n < 12) return SATUAN[n];
  if (n < 20) return `${SATUAN[n - 10]} belas`;
  if (n < 100) return join(`${SATUAN[Math.floor(n / 10)]} puluh`, n % 10);
  if (n < 200) return join('seratus', n - 100);
  if (n < 1000) return join(`${SATUAN[Math.floor(n / 100)]} ratus`, n % 100);
  if (n < 2000) return join('seribu', n - 1000);
  const [unit, name] = ([[1e12, 'triliun'], [1e9, 'miliar'], [1e6, 'juta'], [1e3, 'ribu']] as const).find(([u]) => n >= u)!;
  return join(`${idWords(Math.floor(n / unit))} ${name}`, n % unit);
}
const ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
function enWords(n: number): string {
  const join = (head: string, rest: number) => (rest ? `${head} ${enWords(rest)}` : head);
  if (n < 20) return ONES[n];
  if (n < 100) return n % 10 ? `${TENS[Math.floor(n / 10)]}-${ONES[n % 10]}` : TENS[n / 10];
  if (n < 1000) return join(`${ONES[Math.floor(n / 100)]} hundred`, n % 100);
  const [unit, name] = ([[1e12, 'trillion'], [1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']] as const).find(([u]) => n >= u)!;
  return join(`${enWords(Math.floor(n / unit))} ${name}`, n % unit);
}
const title = (s: string) => s.replace(/(^|[\s-])([a-z])/g, (_m, a, b) => a + b.toUpperCase());

const CURRENCY: Record<string, [string, string]> = {
  IDR: ['Rupiah', 'Rupiah'], USD: ['Dolar Amerika Serikat', 'United States Dollars'], SGD: ['Dolar Singapura', 'Singapore Dollars'], AUD: ['Dolar Australia', 'Australian Dollars'],
  HKD: ['Dolar Hong Kong', 'Hong Kong Dollars'], EUR: ['Euro', 'Euros'], GBP: ['Poundsterling Inggris', 'Pounds Sterling'], JPY: ['Yen Jepang', 'Japanese Yen'],
  CNY: ['Yuan Tiongkok', 'Chinese Yuan'], MYR: ['Ringgit Malaysia', 'Malaysian Ringgit'], SAR: ['Riyal Arab Saudi', 'Saudi Riyals'], THB: ['Baht Thailand', 'Thai Baht'],
};
/** 10000000 → "Sepuluh Juta Rupiah"; cents become "… Sen" / "… Cents". Up to 999 triliun. */
export function terbilang(n: number, currency = 'IDR', lang: DocLang = 'id'): string {
  const cents = Math.round(Math.abs(n) * 100), whole = Math.floor(cents / 100), rest = cents % 100;
  const words = lang === 'id' ? idWords : enWords, zero = lang === 'id' ? 'nol' : 'zero';
  const name = CURRENCY[currency]?.[lang === 'id' ? 0 : 1] ?? currency;
  return `${title(words(whole) || zero)} ${name}${rest ? `${lang === 'id' ? ' dan' : ' and'} ${title(words(rest))} ${lang === 'id' ? 'Sen' : 'Cents'}` : ''}`;
}

const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const HARI = { id: ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'], en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] };
/** "2026-12-27" → "27 Desember 2026". */
export function longDate(iso: string | undefined, lang: DocLang = 'id'): string {
  if (!iso) return BLANK;
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${(lang === 'id' ? BULAN : MONTHS)[m - 1]} ${y}`;
}
const weekday = (iso: string, lang: DocLang) => HARI[lang][new Date(iso + 'T00:00:00Z').getUTCDay()];
const figure = (n: number, currency: string) => `${currency === 'IDR' ? 'Rp' : currency} ${n.toLocaleString('id-ID', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}${currency === 'IDR' && !(n % 1) ? ',-' : ''}`;

/** Monthly date n months on, kept inside the month (31 Jan + 1 → 28/29 Feb). */
function monthsOn(iso: string, n: number) {
  const d = addMonths(iso.slice(0, 8) + '01', n), [y, m] = d.split('-').map(Number);
  return `${d.slice(0, 8)}${String(Math.min(Number(iso.slice(8, 10)), new Date(Date.UTC(y, m, 0)).getUTCDate())).padStart(2, '0')}`;
}

/* ---------- model ---------- */

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
export const docNumber = (seq: number, date: string) => `${String(seq).padStart(3, '0')}/PPU/${ROMAN[Number(date.slice(5, 7)) - 1]}/${date.slice(0, 4)}`;
const slug = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40);
/** Your own name for a loan: the account owner, else the taxpayer name. */
export const selfName = (a: Account | null, s: Settings) => a?.owner?.trim() || s.taxpayer?.name?.trim() || s.name?.trim() || '';

export function loanDocModel(account: Account | null, settings: Settings, opts: LoanDocOpts = {}): LoanDoc {
  const lang = opts.lang ?? 'id', blank = !account;
  const direction = account ? directionOf(account) : opts.direction ?? 'to';
  const row = account ? loanRow(account) : null;
  const currency = account && isFx(account) ? account.currency! : 'IDR';
  const round = (n: number) => (currency === 'IDR' ? Math.round(n) : Math.round(n * 100) / 100);
  const date = opts.date === undefined ? (account ? account.loan?.start ?? today() : undefined) : opts.date || undefined;

  const mine: Party = { name: selfName(account, settings), address: settings.loanDoc?.address };
  const theirs: Party = { name: account?.loan?.counterparty?.trim() || (account ? account.name : '') };
  const merge = (def: Party, o?: Party): Party => ({ name: (o?.name ?? def.name)?.trim(), address: (o?.address ?? def.address)?.trim() });
  const lender = merge(direction === 'to' ? mine : theirs, opts.lender);
  const borrower = merge(direction === 'to' ? theirs : mine, opts.borrower);

  const principal = row ? row.principal ?? row.outstanding : undefined;
  const rate = opts.interest ?? (account ? account.interestRate ?? 0 : undefined);
  const start = account ? account.loan?.start ?? date : undefined;
  const loanDue = row?.due;

  // instalments: asked for, else the loan's tenor, else from the monthly payment (flat interest), else one payment at the due date
  const monthly = account?.monthlyPayment && account.monthlyPayment > 0 ? account.monthlyPayment : 0;
  const monthlyInterest = principal && rate ? (principal * rate) / 1200 : 0;
  let installments = opts.installments && opts.installments > 0 ? Math.min(600, Math.floor(opts.installments)) : account?.tenorMonths;
  const byPayment = !installments && !!principal && monthly > monthlyInterest;
  if (byPayment) installments = Math.min(600, Math.ceil(principal! / (monthly - monthlyInterest) - 1e-9));
  if (account) installments ||= 1;

  const many = !!installments && installments > 1;
  const due = many && start ? monthsOn(start, installments!) : loanDue ?? (start && installments ? monthsOn(start, installments) : undefined);
  const months = many ? installments : start && due ? Math.max(0, monthsBetween(start, due)) : installments;

  const interestTotal = principal && rate ? round(monthlyInterest * (months || 0)) : 0;
  const total = principal != null ? round(principal + interestTotal) : undefined;

  const schedule: ScheduleRow[] = [];
  let left = total, leftPrincipal = principal;
  for (let i = 1; i <= (installments || 0); i++) {
    const at = many ? (start ? monthsOn(start, i) : undefined) : due;
    if (total == null) { schedule.push({ no: i, date: at }); continue; }
    const last = i === installments;
    const amount = last ? round(left!) : Math.min(round(left!), byPayment ? round(monthly) : Math.floor((total / installments!) * (currency === 'IDR' ? 1 : 100)) / (currency === 'IDR' ? 1 : 100));
    const p = last ? round(leftPrincipal!) : round(amount - Math.min(amount, interestTotal / installments!));
    left = round(left! - amount); leftPrincipal = round(leftPrincipal! - p);
    schedule.push({ no: i, date: at, principal: p, interest: round(amount - p), amount, remaining: left });
  }

  // payment card: what was paid, then blank rows for the dates still to come
  let paid = 0;
  const payments: CardRow[] = [...(account?.loan?.payments || [])].sort((a, b) => a.date.localeCompare(b.date))
    .map((p) => { paid = round(paid + p.amount); return { date: p.date, amount: p.amount, remaining: round(Math.max(0, total! - paid)) }; });
  let due$ = 0;
  const open: CardRow[] = schedule.filter((s) => s.amount == null || (due$ = round(due$ + s.amount)) > paid).map((s) => ({ date: s.date }));
  while (payments.length + open.length < (blank ? 12 : 5)) open.push({});
  const card = [...payments, ...open.slice(0, 120)];

  const number = opts.number?.trim() || (blank ? '……/PPU/……/……' : docNumber(opts.seq ?? 1, date ?? today()));
  const who = blank ? (direction === 'to' ? 'template-pinjaman-diberikan' : 'template-pinjaman-diterima') : slug(theirs.name || 'pinjaman');
  return {
    lang, direction, blank, number, place: opts.place?.trim() ?? settings.loanDoc?.place ?? '', date, lender, borrower, currency, principal,
    rate, interestTotal, total, start, due, months: months == null ? undefined : Math.round(months), installments,
    penalty: opts.penalty?.trim() || '……', collateral: opts.collateral?.trim() || '',
    schedule, payments, card, filename: `perjanjian-${who}${blank ? '' : `-${date}`}`,
  };
}

/* ---------- text ---------- */

export type Block =
  | { t: 'title'; text: string }
  | { t: 'sub'; text: string }
  | { t: 'head'; text: string }
  | { t: 'p'; text: string }
  | { t: 'party'; no: number; rows: [string, string][]; after: string }
  | { t: 'list'; items: string[] }
  | { t: 'table'; head: string[]; rows: string[][]; widths: number[] }
  | { t: 'sign'; place: string; left: [string, string]; right: [string, string]; witnesses: [string, string]; materai: string }
  | { t: 'break' };

/** The whole agreement as blocks (Word and PDF draw the same ones). */
export function loanDocBlocks(m: LoanDoc): Block[] {
  const L = m.lang, T = (id: string, en: string) => (L === 'id' ? id : en);
  const cur = m.currency;
  const money = (n: number | undefined) => (n == null ? `${cur === 'IDR' ? 'Rp' : cur} ${BLANK}` : figure(n, cur));
  const spelled = (n: number | undefined) => `${money(n)} (${n == null ? BLANK : terbilang(n, cur, L)}${T('', '')})`;
  const count = (n: number) => `${n} (${(L === 'id' ? idWords : enWords)(n) || T('nol', 'zero')})`;
  const days = m.start && m.due ? Math.round((Date.parse(m.due) - Date.parse(m.start)) / 864e5) : 0;
  const tenor = m.months ? `${count(m.months)} ${T('bulan', m.months === 1 ? 'month' : 'months')}` : days > 0 ? `${count(days)} ${T('hari', 'days')}` : `…… ${T('bulan', 'months')}`;
  const P1 = T('PIHAK PERTAMA', 'the FIRST PARTY'), P2 = T('PIHAK KEDUA', 'the SECOND PARTY');
  const many = (m.installments ?? 0) > 1;
  const first = m.schedule[0];

  const party = (no: number, p: Party, after: string): Block => ({ t: 'party', no, after, rows: [[T('Nama', 'Name'), p.name || BLANK], [T('NIK', 'ID number (NIK)'), BLANK], [T('Alamat', 'Address'), p.address || BLANK]] });
  const pasal = (n: number, name: string, ...body: Block[]): Block[] => [{ t: 'head', text: `${T('Pasal', 'Article')} ${n}\n${name}` }, ...body];
  const p = (text: string): Block => ({ t: 'p', text });

  return [
    { t: 'title', text: T('SURAT PERJANJIAN UTANG PIUTANG', 'LOAN AGREEMENT') },
    { t: 'sub', text: `${T('Nomor', 'No.')}: ${m.number}` },
    p(m.date
      ? T(`Pada hari ini, ${weekday(m.date, L)}, tanggal ${longDate(m.date, L)}, bertempat di ${m.place || BLANK}, kami yang bertanda tangan di bawah ini:`, `On this day, ${weekday(m.date, L)}, ${longDate(m.date, L)}, at ${m.place || BLANK}, the undersigned:`)
      : T(`Pada hari ini, ${BLANK}, tanggal ${BLANK}, bertempat di ${m.place || BLANK}, kami yang bertanda tangan di bawah ini:`, `On this day, ${BLANK}, dated ${BLANK}, at ${m.place || BLANK}, the undersigned:`)),
    party(1, m.lender, T('Selanjutnya disebut PIHAK PERTAMA (Pemberi Pinjaman / Kreditur).', 'Hereinafter the FIRST PARTY (Lender / Creditor).')),
    party(2, m.borrower, T('Selanjutnya disebut PIHAK KEDUA (Peminjam / Debitur).', 'Hereinafter the SECOND PARTY (Borrower / Debtor).')),
    p(T('Kedua belah pihak sepakat mengadakan perjanjian utang piutang dengan ketentuan sebagai berikut:', 'Both parties agree to a loan on the following terms:')),
    ...pasal(1, T('Jumlah Pinjaman', 'Loan Amount'),
      p(T(`${P1} meminjamkan kepada ${P2} uang sebesar ${spelled(m.principal)}, dan ${P2} mengakui telah menerimanya secara penuh. Surat perjanjian ini berlaku sebagai tanda terima yang sah.`,
        `${P1} lends ${P2} the sum of ${spelled(m.principal)}, and ${P2} acknowledges receiving it in full. This agreement serves as a valid receipt.`))),
    ...pasal(2, T('Jangka Waktu', 'Term'),
      p(T(`Jangka waktu pinjaman adalah ${tenor}, terhitung sejak tanggal ${longDate(m.start, L)} sampai dengan tanggal jatuh tempo ${longDate(m.due, L)}.`,
        `The term of the loan is ${tenor}, from ${longDate(m.start, L)} until the due date ${longDate(m.due, L)}.`))),
    ...pasal(3, T('Bunga', 'Interest'),
      p(m.rate === 0
        ? T('Pinjaman ini diberikan tanpa bunga.', 'This loan bears no interest.')
        : T(`Pinjaman dikenakan bunga sebesar ${m.rate ?? '……'}% per tahun, dihitung tetap (flat) dari pokok pinjaman.${m.interestTotal ? ` Jumlah bunga selama jangka waktu adalah ${spelled(m.interestTotal)}, sehingga total kewajiban ${P2} sebesar ${spelled(m.total)}.` : ''}`,
          `The loan bears interest of ${m.rate ?? '……'}% per year, calculated flat on the principal.${m.interestTotal ? ` Total interest over the term is ${spelled(m.interestTotal)}, so ${P2} owes ${spelled(m.total)} in total.` : ''}`))),
    ...pasal(4, T('Cara Pembayaran', 'Repayment'),
      p(!m.installments
        ? T(`${P2} mengembalikan pinjaman secara sekaligus / angsuran (coret yang tidak perlu) sebanyak …… kali, masing-masing sebesar ${money(undefined)}, sesuai Lampiran.`, `${P2} repays in one sum / in instalments (delete as appropriate): …… payments of ${money(undefined)} each, as recorded in the Appendix.`)
        : many
          ? T(`${P2} mengembalikan pinjaman secara angsuran sebanyak ${count(m.installments)} kali setiap bulan, masing-masing sebesar ${spelled(first?.amount)}, dimulai tanggal ${longDate(first?.date, L)}. Angsuran terakhir menyesuaikan sisa kewajiban. Rincian jadwal:`,
            `${P2} repays in ${count(m.installments)} monthly instalments of ${spelled(first?.amount)} each, starting on ${longDate(first?.date, L)}. The last instalment settles the remainder. Schedule:`)
          : T(`${P2} mengembalikan pinjaman secara sekaligus sebesar ${spelled(m.total)} paling lambat pada tanggal ${longDate(m.due, L)}.`, `${P2} repays ${spelled(m.total)} in one sum no later than ${longDate(m.due, L)}.`)),
      ...(many ? [{ t: 'table', head: [T('No', 'No.'), T('Jatuh Tempo', 'Due date'), T('Angsuran', 'Instalment'), T('Sisa', 'Remaining')], widths: [10, 34, 28, 28], rows: m.schedule.map((s) => [String(s.no), longDate(s.date, L), money(s.amount), money(s.remaining)]) } as Block] : []),
      p(T(`Pembayaran dilakukan secara tunai atau transfer, dan setiap pembayaran dicatat pada Lampiran serta diparaf oleh ${P1}.`, `Payments are made in cash or by bank transfer; each one is recorded in the Appendix and initialled by ${P1}.`))),
    ...pasal(5, T('Keterlambatan', 'Late Payment'),
      p(T(`Apabila ${P2} terlambat membayar, ${P2} dikenakan denda sebesar ${m.penalty}% per hari dari jumlah yang terlambat, dihitung sejak tanggal jatuh tempo sampai dibayar lunas.`, `If ${P2} pays late, a penalty of ${m.penalty}% per day of the overdue amount applies from the due date until paid in full.`))),
    ...pasal(6, T('Jaminan', 'Collateral'),
      p(m.collateral
        ? T(`Sebagai jaminan, ${P2} menyerahkan: ${m.collateral}. Jaminan dikembalikan setelah seluruh kewajiban dilunasi.`, `As security, ${P2} provides: ${m.collateral}. It is returned once all obligations are settled.`)
        : T(`Sebagai jaminan, ${P2} menyerahkan (kosongkan bila tanpa jaminan): ${BLANK}${BLANK}. Jaminan dikembalikan setelah seluruh kewajiban dilunasi.`, `As security, ${P2} provides (leave empty if none): ${BLANK}${BLANK}. It is returned once all obligations are settled.`))),
    ...pasal(7, T('Pelunasan Dipercepat', 'Early Repayment'),
      p(T(`${P2} berhak melunasi sisa pinjaman sebelum jatuh tempo tanpa denda. Bunga dihitung hanya sampai tanggal pelunasan.`, `${P2} may repay the balance before the due date without penalty. Interest is charged only up to the repayment date.`))),
    ...pasal(8, T('Penyelesaian Perselisihan', 'Disputes'),
      p(T(`Setiap perselisihan diselesaikan secara musyawarah untuk mufakat. Apabila tidak tercapai, kedua belah pihak sepakat memilih domisili hukum yang tetap di Kantor Kepaniteraan Pengadilan Negeri ${BLANK}.`, `Disputes are first settled amicably by deliberation. Failing that, both parties choose as their legal domicile the Registry of the District Court of ${BLANK}.`))),
    ...pasal(9, T('Penutup', 'Closing'),
      p(T('Surat perjanjian ini dibuat dalam rangkap 2 (dua), bermeterai cukup, masing-masing mempunyai kekuatan hukum yang sama, dan ditandatangani oleh kedua belah pihak dalam keadaan sadar tanpa paksaan dari pihak mana pun.', 'This agreement is made in 2 (two) originals, each duly stamped and equally binding, and signed by both parties freely and without coercion.'))),
    { t: 'sign', place: `${m.place || BLANK}, ${longDate(m.date, L)}`, materai: T('Meterai\nRp10.000', 'Stamp duty\nRp10.000'),
      left: [T('PIHAK PERTAMA', 'FIRST PARTY'), m.lender.name || BLANK], right: [T('PIHAK KEDUA', 'SECOND PARTY'), m.borrower.name || BLANK], witnesses: [T('Saksi 1', 'Witness 1'), T('Saksi 2', 'Witness 2')] },
    { t: 'break' },
    { t: 'title', text: T('Lampiran: Kartu Angsuran / Riwayat Pembayaran', 'Appendix: Instalment Card / Payment History') },
    { t: 'sub', text: `${T('Nomor', 'No.')}: ${m.number}${m.total != null ? ` · ${T('Total kewajiban', 'Total owed')}: ${money(m.total)}` : ''}` },
    { t: 'table', head: [T('No', 'No.'), T('Tanggal', 'Date'), T('Jumlah', 'Amount'), T('Sisa', 'Remaining'), T('Paraf', 'Initials')], widths: [8, 30, 24, 24, 14],
      rows: m.card.map((r, i) => [String(i + 1), r.date ? longDate(r.date, L) : '', r.amount != null ? money(r.amount) : '', r.remaining != null ? money(r.remaining) : '', '']) },
  ];
}

/* ---------- Word ---------- */

/** A4, Times New Roman 12, justified. */
export async function toDocx(m: LoanDoc): Promise<Uint8Array> {
  const D = await import('docx');
  const { Paragraph, TextRun, Table, TableRow, TableCell, AlignmentType, WidthType, BorderStyle } = D;
  const WIDTH = 9070; // twips between the margins
  const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' }, line = { style: BorderStyle.SINGLE, size: 4, color: '000000' };
  const para = (text: string, o: { align?: (typeof AlignmentType)[keyof typeof AlignmentType]; bold?: boolean; size?: number; after?: number; keepNext?: boolean; underline?: boolean } = {}) =>
    new Paragraph({ alignment: o.align ?? AlignmentType.JUSTIFIED, keepNext: o.keepNext, spacing: { after: o.after ?? 120 },
      children: text.split('\n').map((s, i) => new TextRun({ text: s, break: i ? 1 : 0, bold: o.bold, size: o.size, underline: o.underline ? {} : undefined })) });
  const table = (widths: number[], rows: { cells: (InstanceType<typeof Paragraph> | InstanceType<typeof Paragraph>[])[]; header?: boolean }[], bordered: boolean) => {
    const sum = widths.reduce((a, b) => a + b, 0), w = widths.map((x) => Math.floor((x / sum) * WIDTH));
    const b = bordered ? line : none;
    return new Table({ width: { size: WIDTH, type: WidthType.DXA }, columnWidths: w, borders: { top: b, bottom: b, left: b, right: b, insideHorizontal: b, insideVertical: b },
      rows: rows.map((r) => new TableRow({ tableHeader: r.header, cantSplit: true, children: r.cells.map((c, i) => new TableCell({ width: { size: w[i], type: WidthType.DXA }, margins: { left: 80, right: 80 }, children: [c].flat() })) })) });
  };
  const centre = (text: string, o: Parameters<typeof para>[1] = {}) => para(text, { align: AlignmentType.CENTER, after: 0, keepNext: true, ...o });
  const children: any[] = [];
  let pageBreak = false;
  const blocks = loanDocBlocks(m);
  for (const [at, b] of blocks.entries()) {
    if (b.t === 'break') pageBreak = true;
    else if (b.t === 'title') { children.push(new Paragraph({ alignment: AlignmentType.CENTER, heading: D.HeadingLevel.TITLE, pageBreakBefore: pageBreak, children: [new TextRun(b.text)] })); pageBreak = false; }
    else if (b.t === 'sub') children.push(para(b.text, { align: AlignmentType.CENTER, after: 240 }));
    else if (b.t === 'head') children.push(new Paragraph({ alignment: AlignmentType.CENTER, heading: D.HeadingLevel.HEADING_1, children: b.text.split('\n').map((s, i) => new TextRun({ text: s, break: i ? 1 : 0 })) }));
    else if (b.t === 'p') children.push(para(b.text, { keepNext: blocks[at + 1]?.t === 'sign' }));
    else if (b.t === 'list') b.items.forEach((s) => children.push(para(s)));
    else if (b.t === 'party') {
      children.push(table([5, 22, 73], b.rows.map(([k, v], i) => ({ cells: [para(i ? '' : `${b.no}.`, { after: 0 }), para(k, { after: 0, align: AlignmentType.LEFT }), para(`: ${v}`, { after: 0, align: AlignmentType.LEFT })] })), false));
      children.push(para(b.after));
    } else if (b.t === 'table') {
      children.push(table(b.widths, [{ header: true, cells: b.head.map((h) => para(h, { bold: true, after: 0, align: AlignmentType.CENTER, size: 20 })) },
        ...b.rows.map((r) => ({ cells: r.map((c, i) => para(c || ' ', { after: 0, size: 20, align: i < 2 ? AlignmentType.LEFT : AlignmentType.RIGHT })) }))], true));
      children.push(para('', { after: 60 }));
    } else {
      const box = new Table({ width: { size: 1500, type: WidthType.DXA }, columnWidths: [1500], alignment: AlignmentType.CENTER,
        rows: [new TableRow({ height: { value: 900, rule: D.HeightRule.ATLEAST }, children: [new TableCell({ width: { size: 1500, type: WidthType.DXA }, verticalAlign: D.VerticalAlign.CENTER, children: [centre(b.materai, { size: 16 })] })] })] });
      const gap = () => centre(' \n\n\n'), name = (n: string) => centre(`( ${n} )`);
      children.push(para(b.place, { align: AlignmentType.RIGHT, keepNext: true }));
      // one row each for role, signing space (stamp on the right) and name, so both columns line up
      children.push(table([1, 1], [
        { cells: [centre(b.left[0], { bold: true }), centre(b.right[0], { bold: true })] },
        { cells: [centre(' '), [box as any, centre(' ')]] },
        { cells: [name(b.left[1]), name(b.right[1])] },
        { cells: [centre(b.witnesses[0], { bold: true }), centre(b.witnesses[1], { bold: true })] },
        { cells: [gap(), gap()] },
        { cells: [name(BLANK), name(BLANK)] },
      ], false));
    }
  }
  const run = { font: 'Times New Roman', color: '000000' };
  const doc = new D.Document({
    creator: 'FinPlan', title: m.lang === 'id' ? 'Surat Perjanjian Utang Piutang' : 'Loan Agreement',
    styles: { default: { document: { run: { ...run, size: 24 } },
      title: { run: { ...run, size: 28, bold: true }, paragraph: { spacing: { after: 60 } } },
      heading1: { run: { ...run, size: 24, bold: true }, paragraph: { spacing: { before: 200, after: 120 }, keepNext: true } } } },
    sections: [{
      properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1418, bottom: 1134, left: 1418, right: 1418 } } },
      footers: { default: new D.Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ size: 16, italics: true, text: DISCLAIMER[m.lang] })] }),
        new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ size: 16, children: [`${m.lang === 'id' ? 'Halaman' : 'Page'} `, D.PageNumber.CURRENT, ' / ', D.PageNumber.TOTAL_PAGES] })] })] }) },
      children,
    }],
  });
  return new Uint8Array(await D.Packer.toArrayBuffer(doc));
}

/* ---------- PDF ---------- */

export async function toPdf(m: LoanDoc): Promise<Uint8Array> {
  const { jsPDF, autoTable } = await loadPdfLibs();
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = 210, H = 297, M = 25, TW = W - 2 * M, BOTTOM = H - 22, LH = 5.4;
  let y = M;
  const font = (bold = false, size = 12) => { doc.setFont('times', bold ? 'bold' : 'normal'); doc.setFontSize(size); };
  const need = (h: number) => { if (y + h > BOTTOM) { doc.addPage(); y = M; } };
  const centre = (text: string, bold = false, size = 12, x = W / 2, width = TW) => {
    font(bold, size);
    for (const l of doc.splitTextToSize(pdfText(text), width) as string[]) { doc.text(l, x, y, { align: 'center' }); y += LH; }
  };
  /** Justified paragraph: every line but the last is spread over the full width. */
  const paragraph = (text: string, x = M, width = TW) => {
    font();
    const lines = doc.splitTextToSize(pdfText(text), width) as string[];
    lines.forEach((l, i) => {
      need(LH);
      const words = l.trim().split(/\s+/);
      if (i === lines.length - 1 || words.length < 2) doc.text(l, x, y);
      else {
        const gap = (width - words.reduce((s, w) => s + doc.getTextWidth(w), 0)) / (words.length - 1);
        let at = x;
        for (const w of words) { doc.text(w, at, y); at += doc.getTextWidth(w) + gap; }
      }
      y += LH;
    });
  };
  const blocks = loanDocBlocks(m);
  for (const [at, b] of blocks.entries()) {
    if (b.t === 'break') { doc.addPage(); y = M; }
    else if (b.t === 'title') { need(12); centre(b.text, true, 14); y += 1; }
    else if (b.t === 'sub') { centre(b.text); y += 4; }
    else if (b.t === 'head') { need(blocks[at + 2]?.t === 'sign' ? LH * 8 + 76 : LH * 5); y += 2; // the signatures never stand alone
      b.text.split('\n').forEach((s) => centre(s, true)); y += 1; }
    else if (b.t === 'p') { paragraph(b.text); y += 2.5; }
    else if (b.t === 'list') b.items.forEach((s) => paragraph(s));
    else if (b.t === 'party') {
      need(LH * 5);
      font(); doc.text(`${b.no}.`, M, y);
      for (const [k, v] of b.rows) {
        font(); doc.text(pdfText(k), M + 8, y); doc.text(':', M + 42, y);
        for (const l of doc.splitTextToSize(pdfText(v), TW - 46) as string[]) { doc.text(l, M + 46, y); y += LH; }
      }
      paragraph(b.after, M + 8, TW - 8); y += 2.5;
    } else if (b.t === 'table') {
      const sum = b.widths.reduce((a, c) => a + c, 0);
      autoTable(doc, {
        startY: y - 3, margin: { left: M, right: M, top: M, bottom: H - BOTTOM }, theme: 'grid', head: [b.head.map(pdfText)], body: b.rows.map((r) => r.map(pdfText)),
        styles: { font: 'times', fontSize: 10, cellPadding: 1.6, textColor: 0, lineColor: 0, lineWidth: 0.2 }, headStyles: { fillColor: [235, 235, 235], textColor: 0, fontStyle: 'bold', halign: 'center' },
        columnStyles: Object.fromEntries(b.widths.map((w, i) => [i, { cellWidth: (w / sum) * TW, halign: i < 2 ? 'left' as const : 'right' as const }])),
      });
      y = (doc as any).lastAutoTable.finalY + 7;
    } else {
      need(76);
      font(); doc.text(pdfText(b.place), W - M, y, { align: 'right' }); y += 9;
      const xs = [M + TW / 4, M + (3 * TW) / 4];
      const block = (i: number, role: string, name: string) => { const top = y; centre(role, true, 12, xs[i], TW / 2 - 6); y = top + 24; centre(`( ${name} )`, false, 12, xs[i], TW / 2 - 6); y = top; };
      block(0, ...b.left); block(1, ...b.right);
      doc.setLineWidth(0.3); doc.rect(xs[1] - 12, y + 4, 24, 15);
      font(false, 8); doc.text(b.materai.split('\n'), xs[1], y + 11, { align: 'center' });
      y += 36;
      block(0, b.witnesses[0], BLANK); block(1, b.witnesses[1], BLANK);
      y += 30;
    }
  }
  const n = doc.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i); font(false, 8); doc.setTextColor(90);
    doc.text(pdfText(DISCLAIMER[m.lang]), W / 2, H - 12, { align: 'center' });
    doc.text(`${m.lang === 'id' ? 'Halaman' : 'Page'} ${i} / ${n}`, W - M, H - 7, { align: 'right' });
  }
  return new Uint8Array(doc.output('arraybuffer'));
}

/* ---------- Excel ---------- */

/** Sheets: key terms, instalment schedule (live formulas), payment history. */
export async function toXlsx(m: LoanDoc): Promise<Uint8Array> {
  const XLSX = await import('xlsx');
  const L = m.lang, T = (id: string, en: string) => (L === 'id' ? id : en);
  const wb = XLSX.utils.book_new();
  const money = xlFormat({ key: '', label: '', type: 'money', currency: m.currency })!, dateFmt = xlFormat({ key: '', label: '', type: 'date' })!;
  const set = (ws: import('xlsx').WorkSheet, ref: string, v: number | undefined, z: string, f?: string) => { if (v != null || f) ws[ref] = { t: 'n', v: v ?? 0, z, ...(f ? { f } : {}) }; };
  const date = (ws: import('xlsx').WorkSheet, ref: string, iso?: string) => set(ws, ref, iso ? dateSerial(iso) : undefined, dateFmt);

  const terms: [string, Cell, string?][] = [
    [T('Nomor', 'Number'), m.number], [T('Tempat', 'Place'), m.place], [T('Tanggal perjanjian', 'Agreement date'), m.date, 'date'],
    [T('Pihak Pertama (Kreditur)', 'First Party (Lender)'), m.lender.name], [T('Alamat Pihak Pertama', 'Lender address'), m.lender.address],
    [T('Pihak Kedua (Debitur)', 'Second Party (Borrower)'), m.borrower.name], [T('Alamat Pihak Kedua', 'Borrower address'), m.borrower.address],
    [T('Mata uang', 'Currency'), m.currency], [T('Pokok pinjaman', 'Principal'), m.principal, 'money'],
    [T('Terbilang', 'In words'), m.principal != null ? terbilang(m.principal, m.currency, L) : ''],
    [T('Bunga per tahun', 'Interest per year'), m.rate != null ? m.rate / 100 : '', 'pct'], [T('Total bunga', 'Total interest'), m.interestTotal, 'money'], [T('Total kewajiban', 'Total owed'), m.total, 'money'],
    [T('Tanggal mulai', 'Start date'), m.start, 'date'], [T('Jatuh tempo', 'Due date'), m.due, 'date'], [T('Jumlah angsuran', 'Instalments'), m.installments],
    [T('Denda per hari (%)', 'Penalty per day (%)'), m.penalty], [T('Jaminan', 'Collateral'), m.collateral],
  ];
  const HEAD = 2;
  const ws1 = addAoaSheet(XLSX, wb, T('Perjanjian', 'Agreement'), [[T('SURAT PERJANJIAN UTANG PIUTANG', 'LOAN AGREEMENT')], [], ...terms.map(([k, v, t]) => [k, t === 'date' ? null : v ?? '']), [], [DISCLAIMER[L]]], [28, 48]);
  terms.forEach(([, v, t], i) => {
    const ref = `B${HEAD + 1 + i}`;
    if (t === 'date') date(ws1, ref, v as string | undefined);
    else if (t && typeof v === 'number') set(ws1, ref, v, t === 'pct' ? '0.00%' : money);
  });

  const n = m.schedule.length, last = n + 1;
  const ws2 = addAoaSheet(XLSX, wb, T('Jadwal Angsuran', 'Schedule'), [['No', T('Jatuh Tempo', 'Due date'), T('Pokok', 'Principal'), T('Bunga', 'Interest'), T('Angsuran', 'Instalment'), T('Sisa', 'Remaining')],
    ...m.schedule.map((s) => [s.no]), [T('Total', 'Total')]], [8, 16, 18, 16, 18, 18]);
  const totalRef = `'${wb.SheetNames[0]}'!B${HEAD + 1 + terms.findIndex((t) => t[0] === T('Total kewajiban', 'Total owed'))}`;
  m.schedule.forEach((s, i) => {
    const r = i + 2;
    date(ws2, `B${r}`, s.date);
    set(ws2, `C${r}`, s.principal, money); set(ws2, `D${r}`, s.interest, money);
    set(ws2, `E${r}`, s.amount, money, `C${r}+D${r}`);
    set(ws2, `F${r}`, s.remaining, money, `${i ? `F${r - 1}` : totalRef}-E${r}`);
  });
  if (n) for (const c of ['C', 'D', 'E']) set(ws2, `${c}${n + 2}`, m.schedule.reduce((s, x) => s + ((c === 'C' ? x.principal : c === 'D' ? x.interest : x.amount) ?? 0), 0), money, `SUM(${c}2:${c}${last})`);
  ws2['!ref'] = `A1:F${n + 2}`;

  const k = m.payments.length;
  const ws3 = addAoaSheet(XLSX, wb, T('Riwayat', 'Payments'), [[T('Tanggal', 'Date'), T('Jumlah', 'Amount'), T('Sisa', 'Remaining'), T('Paraf', 'Initials')], ...m.payments.map(() => []), [T('Total', 'Total')]], [16, 18, 18, 12]);
  m.payments.forEach((p, i) => {
    const r = i + 2;
    date(ws3, `A${r}`, p.date); set(ws3, `B${r}`, p.amount, money);
    set(ws3, `C${r}`, p.remaining, money, `${i ? `C${r - 1}` : totalRef}-B${r}`);
  });
  if (k) set(ws3, `B${k + 2}`, m.payments.reduce((s, p) => s + p.amount!, 0), money, `SUM(B2:B${k + 1})`);
  ws3['!ref'] = `A1:D${k + 2}`;
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
}

/* ---------- save ---------- */

/** Make the file and save it; returns its name. */
export async function downloadLoanDoc(m: LoanDoc, kind: DocKind): Promise<string> {
  const name = `${m.filename}.${kind}`;
  if (kind === 'docx') await downloadText(name, await toDocx(m), DOCX_MIME);
  else await saveFile(name, kind === 'xlsx' ? await toXlsx(m) : await toPdf(m), kind);
  return name;
}

/** Every loan's place in the letter numbering (001, 002, …): by start date, then id. */
export const loanSeq = (d: AppData, id: string) => d.accounts.filter((a) => a.kind === 'debt' || a.kind === 'receivable')
  .sort((a, b) => (a.loan?.start ?? a.updatedAt).localeCompare(b.loan?.start ?? b.updatedAt) || a.id.localeCompare(b.id)).findIndex((a) => a.id === id) + 1;
