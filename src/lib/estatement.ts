/**
 * E-statement reading (pure, no DOM): detect bank / kind / account / period from the text lines of a PDF, parse the
 * transaction table (Indonesian + English dates and amounts, DB/CR markers, debit/credit columns, running balance),
 * and check opening + in − out = closing. Lines may contain '\f' between pages.
 */
import { parseAmount } from './format';

export type StKind = 'savings' | 'credit_card' | 'broker' | 'fund' | 'unknown';
export type Conf = 'high' | 'medium' | 'low';
export interface StDetection {
  bank: string; kind: StKind; accountNo: string; holder?: string; currency: string;
  period: { from?: string; to?: string }; opening?: number; closing?: number; confidence: Conf;
}
export interface StRow { date: string; description: string; amount: number; direction: 'in' | 'out'; balance?: number }

export const PAGE = '\f';
export const flatPages = (pages: string[][]) => pages.flatMap((p, i) => (i ? [PAGE, ...p] : p));
export const last4 = (no: string) => (no.match(/\d{4}(?=\D*$)/) || [''])[0];

/* ------------------------------------------------------------ dates */
const MON: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, mei: 5, jun: 6, jul: 7, aug: 8, agu: 8, agt: 8, sep: 9, sept: 9, oct: 10, okt: 10, nov: 11, nop: 11, dec: 12, des: 12 };
const MN = 'jan(?:uari|uary)?|feb(?:ruari|ruary)?|mar(?:et|ch)?|apr(?:il)?|mei|may|jun[ei]?|jul[iy]?|agu(?:stus)?|agt|aug(?:ust)?|sep(?:t(?:ember)?)?|okt(?:ober)?|oct(?:ober)?|nov(?:ember)?|des(?:ember)?|dec(?:ember)?';
const monOf = (s: string) => MON[s.toLowerCase().slice(0, 3)] ?? MON[s.toLowerCase().slice(0, 4)];
const pad = (n: number) => String(n).padStart(2, '0');
const iso = (y: number, m: number, d: number) => (m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${y}-${pad(m)}-${pad(d)}` : null);
const dim = (y: number, m: number) => new Date(y, m, 0).getDate();
const yy = (s: string) => { const n = +s; return s.length === 2 ? 2000 + n : n; };

/** A date token at the start of a string (no year → y undefined). */
const DATE_AT = new RegExp(`^\\s*(?:(\\d{4})-(\\d{2})-(\\d{2})|(\\d{1,2})[\\/.-](\\d{1,2})(?:[\\/.-](\\d{4}|\\d{2}))?(?![\\d:,])|(\\d{1,2})[ -]+(${MN})\\.?(?:[ ,-]+(\\d{4}|\\d{2}))?(?![\\w:]))`, 'i');
interface Dt { y?: number; m: number; d: number; len: number }
function dateAt(s: string): Dt | null {
  const x = s.match(DATE_AT); if (!x) return null;
  const len = x[0].length;
  if (x[1]) return { y: +x[1], m: +x[2], d: +x[3], len };
  if (x[4]) { const m = +x[5], d = +x[4]; if (m < 1 || m > 12 || d < 1 || d > 31) return null; return { y: x[6] ? yy(x[6]) : undefined, m, d, len }; }
  return { y: x[9] ? yy(x[9]) : undefined, m: monOf(x[8]), d: +x[7], len };
}
const DATE_ANY = new RegExp(`(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[\\/.-]\\d{1,2}[\\/.-](?:\\d{4}|\\d{2})|\\d{1,2}[ -]+(?:${MN})\\.?[ ,-]+(?:\\d{4}|\\d{2}))`, 'gi');

/** First/last dates (with year) in a text, or "NOVEMBER 2026" → whole month. */
function periodIn(s: string): { from?: string; to?: string } {
  const ds = (s.match(DATE_ANY) || []).map((t) => dateAt(t)).filter((d): d is Dt => !!d && !!d.y).map((d) => iso(d.y!, d.m, d.d)).filter(Boolean) as string[];
  if (ds.length >= 2) return { from: ds[0], to: ds[1] };
  const my = s.match(new RegExp(`\\b(${MN})\\s+(\\d{4})\\b`, 'i'));
  if (!ds.length && my) { const m = monOf(my[1]), y = +my[2]; return { from: iso(y, m, 1)!, to: iso(y, m, dim(y, m))! }; }
  return ds.length ? { to: ds[0] } : {};
}

/* ------------------------------------------------------------ amounts */
const AMT = /(?<![\w.,/])([-+]?)(?:Rp\.?\s*)?(\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\d+[.,]\d{2})(?![\d/]|[.,]\d)(?:\s*(CR|DB|DR|CD|KR|D|K)(?![A-Za-z])|(-)(?!\w))?/gi;
const DEBIT_MK = /^(DB|DR|D)$/i;
interface Amt { v: number; mk: 'in' | 'out' | null; sign: '+' | '-' | ''; idx: number; end: number }
function amountsIn(line: string): Amt[] {
  const s = line.replace(/\b\d{1,2}[:.]\d{2}(?::\d{2})?\s*(?:WIB|WITA|WIT)\b|\b\d{2}:\d{2}(?::\d{2})?\b/gi, (t) => ' '.repeat(t.length));
  const out: Amt[] = [];
  for (const m of s.matchAll(AMT)) {
    const v = parseAmount(m[2]); if (!isFinite(v)) continue;
    const mk = m[3] ? (DEBIT_MK.test(m[3]) ? 'out' : 'in') : m[4] ? 'out' : null;
    out.push({ v: Math.abs(v), mk, sign: m[1] === '-' ? '-' : m[1] === '+' ? '+' : '', idx: m.index!, end: m.index! + m[0].length });
  }
  return out;
}

/* ------------------------------------------------------------ detection */
const BANKS: [string, RegExp][] = [
  ['BCA', /\bBCA\b|BANK CENTRAL ASIA|TAHAPAN (?:BCA|XPRESI|GOLD)/gi], ['Mandiri', /MANDIRI|\bLIVIN\b/gi], ['BRI', /\bBRI\b|BANK RAKYAT INDONESIA|BRIMO/gi],
  ['BNI', /\bBNI\b|BANK NEGARA INDONESIA/gi], ['BSI', /\bBSI\b|SYARIAH INDONESIA/gi], ['CIMB Niaga', /CIMB/gi], ['Permata', /PERMATA/gi], ['Danamon', /DANAMON/gi],
  ['OCBC', /\bOCBC\b/gi], ['DBS', /\bDBS\b|DIGIBANK/gi], ['Jenius', /JENIUS|\bBTPN\b/gi], ['Bank Jago', /\bJAGO\b/gi], ['SeaBank', /SEA ?BANK/gi],
  ['Mayapada', /MAYAPADA/gi], ['Panin', /\bPANIN/gi], ['Maybank', /MAYBANK/gi], ['Bank Mega', /\bBANK MEGA\b|\bMEGA\b/gi], ['UOB', /\bUOB\b/gi],
  ['HSBC', /\bHSBC\b/gi], ['Citibank', /\bCITI(?:BANK)?\b/gi],
];
const CC = /KARTU KREDIT|CREDIT CARD|CREDIT LIMIT|BATAS KREDIT|PEMBAYARAN MINIMUM|MINIMUM PAYMENT|TAGIHAN KARTU|CARD STATEMENT|LIMIT KARTU/gi;
const FUND = /REKSA ?DANA|MUTUAL FUND|NILAI AKTIVA BERSIH|NET ASSET VALUE|UNIT PENYERTAAN|\bNAB\b/gi;
const BROKER = /PORTOFOLIO SAHAM|STOCK PORTFOLIO|SECURITIES|SEKURITAS|\bKSEI\b|\bRDN\b|ACTIVITY STATEMENT|PORTFOLIO STATEMENT|PORTFOLIO VALUE|LAPORAN PORTOFOLIO/gi;
const SAV = /TABUNGAN|GIRO|MUTASI|SALDO AWAL|SAVINGS|ACCOUNT STATEMENT|REKENING KORAN|STATEMENT OF ACCOUNT|TRANSACTION HISTORY|OPENING BALANCE/gi;
const count = (t: string, re: RegExp) => (t.match(re) || []).length;

const OPEN_L = /SALDO AWAL|OPENING BALANCE|BEGINNING BALANCE|PREVIOUS BALANCE|SALDO SEBELUMNYA|TAGIHAN SEBELUMNYA|SALDO PEMBUKA/i;
const CLOSE_L = /SALDO AKHIR|CLOSING BALANCE|ENDING BALANCE|SALDO PENUTUP|SALDO BARU|NEW BALANCE|TOTAL TAGIHAN|TAGIHAN BARU|TOTAL BILL|STATEMENT BALANCE|TOTAL OUTSTANDING/i;
const VALUE_L = /TOTAL (?:NILAI )?PORTOFOLIO|TOTAL PORTFOLIO|PORTFOLIO VALUE|TOTAL (?:ASSET|ASET)|TOTAL (?:MARKET )?VALUE|NILAI PASAR|NET ASSET VALUE|TOTAL SALDO|TOTAL NILAI|ENDING VALUE|NILAI INVESTASI/i;

/** Amount following a label on the same line (or alone on the next line). */
function labelled(lines: string[], re: RegExp): number | undefined {
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(re); if (!m) continue;
    const rest = lines[i].slice(m.index! + m[0].length);
    let a = amountsIn(rest)[0];
    if (!a && lines[i + 1] && !/[A-Za-z]{4}/.test(lines[i + 1].replace(/\b(IDR|USD|SGD|Rp|CR|DB)\b/gi, ''))) a = amountsIn(lines[i + 1])[0];
    if (a) return a.v;
  }
  return undefined;
}

export function detectStatement(lines: string[]): StDetection {
  const L = lines.filter((l) => l !== PAGE), all = L.join('\n');
  const firstTx = L.findIndex((l) => dateAt(l) && amountsIn(l).length), head = L.slice(0, Math.min(25, firstTx < 0 ? 25 : firstTx)).join('\n'); // header = before the first transaction
  // bank: names in the header weigh more than names inside transaction descriptions
  let bank = '', best = 0;
  for (const [n, re] of BANKS) { const s = count(head, re) * 6 + count(all, re); if (s > best) { best = s; bank = n; } }
  const cc = count(all, CC), fund = count(all, FUND), brk = count(all, BROKER), sav = count(all, SAV);
  const kind: StKind = cc >= 2 ? 'credit_card' : fund >= 2 && fund >= sav ? 'fund' : brk >= 2 && brk > sav ? 'broker' : cc && !sav ? 'credit_card' : sav ? 'savings' : 'unknown';
  const no = all.match(/(?:NO\.? ?(?:REKENING|REK\.?|KARTU)|NOMOR (?:REKENING|KARTU)|ACCOUNT ?(?:NO\.?|NUMBER)|CARD ?(?:NO\.?|NUMBER)|NO\.? ?AKUN)\s*[:.]?\s*([0-9][0-9 \-•*Xx]{5,24})/i);
  const accountNo = no ? no[1].replace(/[\s-]/g, '') : '';
  const holder = all.match(/(?:^|\n)\s*(?:NAMA|NAME|NAMA NASABAH|ACCOUNT NAME)\s*[:]\s*([A-Za-z][A-Za-z .,'-]{2,40})/i)?.[1]?.trim();
  const ccy = head.match(/(?:MATA UANG|CURRENCY|CCY|MU)\s*[:.]?\s*(IDR|USD|SGD|EUR|JPY|AUD|GBP|CNY|HKD|MYR|SAR)\b/i) || head.match(/\b(USD|SGD|EUR|JPY|AUD|GBP|CNY|HKD|MYR|SAR)\b/);
  const pl = L.slice(0, 60).find((l) => /PERIODE|PERIOD|STATEMENT DATE|TANGGAL (?:CETAK|TAGIHAN|STATEMENT)|TGL\.? (?:CETAK|TAGIHAN)|CLOSING DATE|TANGGAL LAPORAN/i.test(l));
  const period = pl ? periodIn(pl.replace(/^[^:]*:?/, (x) => (/\d/.test(x) ? x : ''))) : {};
  if (pl && !period.to && !period.from) Object.assign(period, periodIn(L[L.indexOf(pl) + 1] || ''));
  if (period.to && !period.from && kind === 'credit_card') period.from = shiftMonth(period.to, -1);
  const money = kind === 'broker' || kind === 'fund' ? labelled(L, VALUE_L) : undefined;
  const det: StDetection = {
    bank: bank || 'Unknown', kind, accountNo, holder: holder || undefined, currency: ccy ? ccy[1].toUpperCase() : 'IDR', period,
    opening: kind === 'broker' || kind === 'fund' ? undefined : labelled(L, OPEN_L),
    closing: money ?? (kind === 'broker' || kind === 'fund' ? undefined : labelled(L, CLOSE_L)),
    confidence: 'low',
  };
  det.confidence = bank && kind !== 'unknown' ? (det.closing != null || period.to ? 'medium' : 'low') : 'low';
  return det;
}
function shiftMonth(isoD: string, n: number) {
  const d = new Date(isoD + 'T00:00:00'); d.setMonth(d.getMonth() + n); d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/* ------------------------------------------------------------ parsing */
const SKIP = /^(?:SALDO(?: AWAL| AKHIR)?|OPENING BALANCE|CLOSING BALANCE|BEGINNING BALANCE|ENDING BALANCE|PREVIOUS BALANCE|SALDO (?:SEBELUMNYA|BARU)|NEW BALANCE|TOTAL|SUB ?TOTAL|JUMLAH|MUTASI (?:CR|DB|KREDIT|DEBET)|TAGIHAN (?:SEBELUMNYA|BARU))\b/i;
const FOOT = /^(?:HALAMAN|PAGE)\b|^\d+\s*(?:\/|OF|DARI)\s*\d+$|BERSAMBUNG|CONTINUED|BERIZIN|DIAWASI|OTORITAS JASA|DILINDUNGI|LEMBAGA PENJAMIN|TERIMA KASIH|WWW\.|HTTPS?:|PT\.? BANK|CATATAN|NOTES?:|CONTACT|HALO ?BCA|CALL CENTER|\bTOTAL\b|MUTASI (?:CR|DB)|SALDO AKHIR|CLOSING BALANCE|TANGGAL\s+(?:KETERANGAN|TRANSAKSI|POSTING)|(?:POSTING )?DATE\s+(?:REMARK|DESC|DETAIL|TRANS)/i;
const COLS = { debit: /\b(DEBIT|DEBET|DB|KELUAR|OUTGOING|WITHDRAWAL|PENGELUARAN)\b/i, credit: /\b(KREDIT|CREDIT|CR|MASUK|INCOMING|DEPOSIT|PEMASUKAN)\b/i, bal: /\b(SALDO|BALANCE)\b/i };
const IN_KW = /\b(SETOR|SETORAN|BUNGA|INTEREST|GAJI|SALARY|KREDIT|REFUND|CASHBACK|MASUK|INCOMING|DEPOSIT|DARI|FROM|PAYROLL|BI-?FAST CR|TRSF CR)\b/i;
const CC_IN = /PEMBAYARAN|PAYMENT|TERIMA KASIH|THANK YOU|REFUND|REVERSAL|CASHBACK|KREDIT|AUTODEBET|AUTO ?DEBIT/i;

interface Entry { date: Dt; text: string[]; am: Amt[]; amLine: number }
interface Hdr { sep: boolean; dcFirst: 'd' | 'c'; bal: boolean }

function header(L: string[]): Hdr | null {
  for (const l of L.slice(0, 120)) {
    if (!/(TANGGAL|TGL|DATE)/i.test(l) || !/(KETERANGAN|DESCRIPTION|URAIAN|REMARK|TRANSAKSI|DETAIL|MUTASI|DEBIT|DEBET|KREDIT|CREDIT|SALDO|BALANCE)/i.test(l)) continue;
    const d = l.search(COLS.debit), c = l.search(COLS.credit);
    return { sep: d >= 0 && c >= 0, dcFirst: d >= 0 && (c < 0 || d < c) ? 'd' : 'c', bal: COLS.bal.test(l) };
  }
  return null;
}

/** Choose the statement year for a day/month without year, from the period (or a hint). */
function yearFor(m: number, d: number, per: StDetection['period'], hint: number): number {
  const ref = per.to ? new Date(per.to + 'T00:00:00') : null;
  if (ref) { const y = ref.getFullYear(); return new Date(y, m - 1, d) > new Date(ref.getTime() + 3 * 864e5) ? y - 1 : y; }
  if (per.from) { const f = new Date(per.from + 'T00:00:00'); const y = f.getFullYear(); return new Date(y, m - 1, d) < new Date(f.getTime() - 3 * 864e5) ? y + 1 : y; }
  return hint;
}

export function parseStatement(lines: string[], det: StDetection): StRow[] {
  if (det.kind === 'broker' || det.kind === 'fund') return [];
  const cc = det.kind === 'credit_card';
  const hdr = header(lines);
  const hint = +(lines.join('\n').match(/\b(20\d{2})\b/)?.[1] || new Date().getFullYear());
  const entries: Entry[] = [];
  let cur: Entry | null = null;
  for (const raw of lines) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (!line || line === PAGE) { cur = null; continue; }
    const d1 = dateAt(line);
    if (d1 && !/^\d{1,2}[/.-]\d{1,2}$/.test(line)) {
      let rest = line.slice(d1.len);
      const d2 = dateAt(rest); if (d2 && /^\s*\d/.test(rest)) rest = rest.slice(d2.len); // card: posting date follows
      rest = rest.replace(/^\s*\d{2}:\d{2}(?::\d{2})?(?:\s*(?:WIB|WITA|WIT))?/i, '').trim();
      if (FOOT.test(rest) && !amountsIn(rest).length) { cur = null; continue; }
      cur = { date: d1, text: [rest], am: amountsIn(rest), amLine: 0 };
      entries.push(cur);
    } else if (cur) {
      if (FOOT.test(line) || cur.text.length > 5) { cur = null; continue; }
      const am = amountsIn(line);
      if (!cur.am.length && am.length) { cur.am = am; cur.amLine = cur.text.length; }
      cur.text.push(line);
    }
  }
  // text without the amounts; skip balance lines
  const rows: (StRow & { mk: 'in' | 'out' | null; sign: string; n: number; pair?: [number, number] })[] = [];
  for (const e of entries) {
    const desc0 = e.text.map((t, i) => (i === e.amLine ? t.slice(0, e.am[0]?.idx ?? t.length) + ' ' + t.slice(e.am.at(-1)?.end ?? t.length) : t)).join(' ').replace(/\s+/g, ' ').trim();
    if (!e.am.length || SKIP.test(desc0) || SKIP.test(e.text[0])) continue;
    const y = e.date.y ?? yearFor(e.date.m, e.date.d, det.period, hint);
    const date = iso(y, e.date.m, e.date.d); if (!date) continue;
    let am = e.am, balance: number | undefined, pair: [number, number] | undefined; // pair = [debit, credit]
    if (hdr?.sep && am.length >= 3) { const [x, y2, z] = am.slice(-3); balance = z.v; pair = hdr.dcFirst === 'd' ? [x.v, y2.v] : [y2.v, x.v]; am = [x]; }
    else if (hdr?.sep && am.length === 2 && !hdr.bal) { pair = hdr.dcFirst === 'd' ? [am[0].v, am[1].v] : [am[1].v, am[0].v]; am = [am[0]]; }
    else if (am.length >= 2 && hdr?.bal !== false) { balance = am.at(-1)!.v; am = am.slice(-2, -1); }
    else am = am.slice(0, 1);
    const a = am[0], amount = pair ? Math.max(...pair) : a.v;
    if (!(amount > 0)) continue;
    const description = (det.bank === 'BCA' ? desc0.replace(/\s0\d{3}$/, '') : desc0).replace(/\s*[-+]\s*$/, '').trim(); // BCA: drop the branch code
    rows.push({ date, description, amount, direction: 'in', balance, mk: a.mk, sign: a.sign, n: 0, pair });
  }
  if (rows.length > 1 && rows[0].date > rows[rows.length - 1].date) rows.reverse(); // newest-first statements
  const dbOnly = rows.some((r) => r.mk === 'out') && !rows.some((r) => r.mk === 'in');
  const crOnly = rows.some((r) => r.mk === 'in') && !rows.some((r) => r.mk === 'out');
  let prev = cc ? undefined : det.opening;
  for (const r of rows) {
    let dir: 'in' | 'out' | undefined;
    if (r.pair) dir = r.pair[1] > 0 && !r.pair[0] ? 'in' : 'out';
    else if (r.mk) dir = r.mk;
    else if (r.sign) dir = (r.sign === '-') === cc ? 'in' : 'out';
    if (!dir && prev != null && r.balance != null) {
      if (Math.abs(prev + r.amount - r.balance) <= 1) dir = 'in'; else if (Math.abs(prev - r.amount - r.balance) <= 1) dir = 'out';
    }
    if (!dir) dir = dbOnly ? 'in' : crOnly ? 'out' : cc ? (CC_IN.test(r.description) ? 'in' : 'out') : IN_KW.test(r.description) && !/\b(KE|TO)\b/i.test(r.description) ? 'in' : 'out';
    r.direction = dir;
    prev = r.balance ?? (prev != null && !cc ? prev + (dir === 'in' ? r.amount : -r.amount) : undefined);
  }
  return rows.map(({ date, description, amount, direction, balance }) => ({ date, description, amount, direction, ...(balance != null ? { balance } : {}) }));
}

/* ------------------------------------------------------------ validation */
export const sums = (rows: StRow[]) => rows.reduce((s, r) => { s[r.direction] += r.amount; return s; }, { in: 0, out: 0 });

/** opening + in − out = closing (credit card: opening − in + out = closing). null = cannot tell. */
export function balanceCheck(det: StDetection, rows: StRow[]): { ok: boolean | null; diff: number } {
  if (det.opening == null || det.closing == null || !rows.length) return { ok: null, diff: 0 };
  const s = sums(rows), exp = det.kind === 'credit_card' ? det.opening - s.in + s.out : det.opening + s.in - s.out;
  const diff = Math.round((exp - det.closing) * 100) / 100;
  return { ok: Math.abs(diff) <= 1, diff };
}

/** Fill gaps from the rows, then rate: high = balances reconcile; medium = plausible but unchecked; low = needs a look. */
export function assess(det: StDetection, rows: StRow[]): { det: StDetection; check: ReturnType<typeof balanceCheck> } {
  const d = { ...det, period: { ...det.period } };
  if (d.kind === 'savings' || d.kind === 'unknown') {
    const first = rows.find((r) => r.balance != null);
    if (d.closing == null) { const l = [...rows].reverse().find((r) => r.balance != null); if (l) d.closing = l.balance; }
    if (d.opening == null && first && rows[0] === first) d.opening = first.direction === 'in' ? first.balance! - first.amount : first.balance! + first.amount;
  }
  if (rows.length) { d.period.from ||= rows[0].date; d.period.to ||= rows[rows.length - 1].date; }
  const check = balanceCheck(d, rows);
  d.confidence = !rows.length && d.kind !== 'broker' && d.kind !== 'fund' ? 'low'
    : check.ok ? 'high' : check.ok === false ? 'low' : d.bank !== 'Unknown' && d.kind !== 'unknown' && d.period.to ? 'medium' : 'low';
  return { det: d, check };
}

/* ------------------------------------------------------------ duplicates */
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** Same account, date and amount, and a similar description (shared words), as an existing transaction. */
export function isDuplicate(r: Pick<StRow, 'date' | 'amount' | 'direction' | 'description'>, account: string, existing: { date: string; amount: number; type: string; account: string; note: string }[]): boolean {
  const w = new Set(norm(r.description).split(' ').filter((x) => x.length > 2));
  return existing.some((t) => {
    if (t.account !== account || t.date !== r.date || Math.round(t.amount) !== Math.round(r.amount) || (t.type === 'income') !== (r.direction === 'in')) return false;
    const tw = norm(t.note).split(' ').filter((x) => x.length > 2);
    return !w.size || !tw.length || tw.some((x) => w.has(x)) || norm(t.note).slice(0, 15) === norm(r.description).slice(0, 15);
  });
}

/* ------------------------------------------------------------ AI fallback (text only) */
/** Mask any 10+ digit number to ••••last4: amounts, dates and descriptions stay. */
export const maskNumbers = (s: string) => s.replace(/(?<![\d.,])\d(?:[ -]?\d){9,}(?![\d]|[.,]\d)/g, (m) => { const d = m.replace(/\D/g, ''); return d.length >= 10 ? '••••' + d.slice(-4) : m; });

export function aiPrompt(lines: string[]): string {
  const text = maskNumbers(lines.filter((l) => l !== PAGE).join('\n')).slice(0, 90000);
  return `Extract the transactions from this Indonesian bank / credit-card statement text. Reply with ONLY strict JSON, no prose:
{"bank": string, "kind": "savings|credit_card|broker|fund|unknown", "accountNoLast4": string, "currency": "IDR", "period": {"from": "YYYY-MM-DD", "to": "YYYY-MM-DD"}, "opening": number|null, "closing": number|null, "rows": [{"date": "YYYY-MM-DD", "description": string, "amount": number, "direction": "in|out"}]}
Rules: amount is positive, plain number (1.234.567,89 and 1,234,567.89 both mean 1234567.89). direction "in" = money into the account (credit, CR, K); "out" = debit, DB, D. For a credit card, purchases are "out" and payments/refunds are "in", opening/closing are the outstanding amounts. Skip headers, footers, totals and balance lines. Use the statement period to fill missing years. Do not invent rows.
"""
${text}
"""`;
}

export function fromAI(raw: any): { det: StDetection; rows: StRow[] } {
  const n = (v: any) => (v == null || v === '' ? undefined : typeof v === 'number' ? v : parseAmount(String(v)));
  const kind: StKind = ['savings', 'credit_card', 'broker', 'fund'].includes(raw?.kind) ? raw.kind : 'unknown';
  const rows: StRow[] = (Array.isArray(raw?.rows) ? raw.rows : []).map((r: any) => ({
    date: String(r?.date || '').slice(0, 10), description: String(r?.description || '').trim(), amount: Math.abs(n(r?.amount) || 0), direction: r?.direction === 'in' ? 'in' : 'out',
  })).filter((r: StRow) => /^\d{4}-\d{2}-\d{2}$/.test(r.date) && r.amount > 0);
  const det: StDetection = {
    bank: String(raw?.bank || 'Unknown'), kind, accountNo: String(raw?.accountNoLast4 || '').replace(/\D/g, '').slice(-4), currency: String(raw?.currency || 'IDR').toUpperCase(),
    period: { from: raw?.period?.from || undefined, to: raw?.period?.to || undefined }, opening: n(raw?.opening), closing: n(raw?.closing), confidence: 'low',
  };
  return { det, rows };
}
