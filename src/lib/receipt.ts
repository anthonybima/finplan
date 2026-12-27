/**
 * Receipts and invoices → transactions. Pure functions (no React, no I/O), so they can be unit tested.
 * Readers: Claude (vision or text) answers the JSON of `receiptPrompt()`; on-device OCR text goes through `ocrToReceipt()`.
 * Either way the user reviews a `Receipt` and `toTxns()` turns it into Txn(s). Photos are never stored.
 */
import type { Account, CategoryRule, Settings, Txn } from './types';
import { addDays, parseAmount, parseDate } from './format';
import { autoCategory } from './importer';
import { rateFor, rateOf } from './fx';
import { uid } from './store';
import { extractJSON } from './smartScan';
import { maskNumbers } from './estatement';

export interface ReceiptItem { name: string; qty?: number; price?: number; amount: number }
export type PayMethod = 'cash' | 'card' | 'qris' | 'ewallet' | 'transfer' | 'other';
export interface Receipt {
  merchant: string;
  date: string;              // YYYY-MM-DD or '' when unreadable
  currency: string;          // ISO
  total: number;             // what was paid / has to be paid (never the cash handed over or the change)
  tax?: number; serviceCharge?: number; discount?: number;
  paymentMethod?: PayMethod; cardLast4?: string; invoiceNo?: string;
  items: ReceiptItem[];
  kind: 'expense' | 'income'; // a receipt or a bill you pay = expense; an invoice YOU issued = income
  dueDate?: string; notes?: string;
  confidence: number;        // 0..1
}

/* ------------------------------------------------------------------ AI */

/** Prompt for Claude. With `text` (already masked) it reads that text, otherwise the attached photos / pages. */
export function receiptPrompt(text?: string): string {
  return `You read ${text ? 'the text of' : 'photos or pages of'} ONE receipt, bill or invoice (usually Indonesian) and extract it for a personal finance app.
Reply with ONLY this strict JSON, no prose, no code fence:
{"merchant": string, "date": "YYYY-MM-DD", "currency": "ISO code, IDR if Rp", "total": number, "tax": number|null, "serviceCharge": number|null, "discount": number|null, "paymentMethod": "cash|card|qris|ewallet|transfer|other"|null, "cardLast4": "1234"|null, "invoiceNo": string|null, "items": [{"name": string, "qty": number|null, "price": number|null, "amount": number}], "kind": "expense|income", "dueDate": "YYYY-MM-DD"|null, "notes": string|null, "confidence": 0.0-1.0}
Rules:
- total = the amount to pay: "Grand Total", "Total", "Jumlah", "Total Bayar", "Total Tagihan", "Amount Due". NOT "Tunai" / "Cash" / "Bayar" (money handed over), NOT "Kembali" / "Change" (change given back), NOT "Subtotal" (unless nothing else is shown).
- Numbers are plain numbers: "Rp 125.000" and "125.000,00" mean 125000; "1,234.50" means 1234.5. Never put a currency symbol in a number.
- tax = PPN / PB1 / VAT / pajak (the amount, not the %). serviceCharge = "Service" / "Servis" / "SC". discount = "Diskon" / "Potongan" / "Promo" as a positive number.
- date = the transaction / invoice date, converted to YYYY-MM-DD (DD/MM/YYYY is day first; months Jan Feb Mar Apr Mei Jun Jul Agu Sep Okt Nov Des). Use null for dueDate unless a due date ("Jatuh tempo", "Batas bayar", "Due date") is printed.
- kind: "income" ONLY for an invoice issued BY the user's own business to a customer (money owed to the user); every receipt, bill or invoice the user must pay is "expense".
- paymentMethod from the payment line (Tunai = cash, Debit / Kredit / Visa / Mastercard = card, QRIS = qris, GoPay / OVO / DANA / ShopeePay / LinkAja = ewallet, Transfer = transfer). cardLast4 only if a masked card number shows its last 4 digits; NEVER copy a full card or account number.
- items: one entry per purchased line (name, qty, unit price, line amount), [] if not legible. Do not invent anything that is not printed.
${text ? `"""\n${maskNumbers(text).slice(0, 60000)}\n"""` : 'The document is attached. If several pages are attached they are consecutive pages of the same document.'}`;
}

const num = (v: any): number | undefined => { const n = typeof v === 'number' ? v : v == null || v === '' ? NaN : parseAmount(String(v)); return isFinite(n) ? Math.abs(n) : undefined; };
const pos = (v: any) => { const n = num(v); return n && n > 0 ? n : undefined; };
const day = (v: any): string => (v ? parseDate(String(v).trim()) || '' : '');
const METHODS: [PayMethod, RegExp][] = [
  ['qris', /qris/i], ['ewallet', /gopay|go-pay|ovo|dana|shopee ?pay|link ?aja|e-?wallet|saldo/i], ['card', /debit|kredit|credit|card|kartu|visa|master|\bedc\b|\bcc\b/i],
  ['transfer', /transfer|\btf\b|virtual|\bva\b|bank/i], ['cash', /cash|tunai/i],
];
const methodOf = (s: any): PayMethod | undefined => { const t = String(s || ''); return t ? METHODS.find(([, re]) => re.test(t))?.[0] ?? (/^other$/i.test(t) ? 'other' : undefined) : undefined; };

/** The reply of Claude (object, or text with code fences / extra prose) → a clean Receipt. Throws when nothing usable. */
export function parseReceiptJson(raw: any): Receipt {
  const j = typeof raw === 'string' ? extractJSON(raw) : raw;
  if (!j || typeof j !== 'object') throw new Error('Could not read a receipt from the reply');
  const items: ReceiptItem[] = (Array.isArray(j.items) ? j.items : []).map((x: any): ReceiptItem | null => {
    const qty = pos(x?.qty), price = pos(x?.price), amount = pos(x?.amount) ?? (qty && price ? Math.round(qty * price * 100) / 100 : undefined);
    const name = String(x?.name ?? x?.description ?? '').replace(/\s+/g, ' ').trim();
    return name && amount ? { name, amount, ...(qty ? { qty } : {}), ...(price ? { price } : {}) } : null;
  }).filter(Boolean) as ReceiptItem[];
  const sum = items.reduce((s, i) => s + i.amount, 0);
  const total = pos(j.total ?? j.grandTotal ?? j.amount) ?? (sum || 0);
  const ccy = String(j.currency || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
  const conf = Number(j.confidence);
  const l4 = String(j.cardLast4 ?? '').replace(/\D/g, '').slice(-4); // only ever the last 4 digits
  return {
    merchant: String(j.merchant ?? j.vendor ?? '').replace(/\s+/g, ' ').trim(), date: day(j.date), currency: ccy === 'RP' || !ccy ? 'IDR' : ccy, total,
    ...(pos(j.tax) ? { tax: pos(j.tax) } : {}), ...(pos(j.serviceCharge) ? { serviceCharge: pos(j.serviceCharge) } : {}), ...(pos(j.discount) ? { discount: pos(j.discount) } : {}),
    ...(methodOf(j.paymentMethod) ? { paymentMethod: methodOf(j.paymentMethod) } : {}), ...(l4.length === 4 ? { cardLast4: l4 } : {}),
    ...(j.invoiceNo ? { invoiceNo: String(j.invoiceNo).trim().slice(0, 40) } : {}), items,
    kind: j.kind === 'income' ? 'income' : 'expense', ...(day(j.dueDate) ? { dueDate: day(j.dueDate) } : {}), ...(j.notes ? { notes: String(j.notes).slice(0, 200) } : {}),
    confidence: isFinite(conf) ? Math.min(1, Math.max(0, conf)) : 0.6,
  };
}

/* ------------------------------------------------------------------ on-device OCR text */

const MONTH_RE = 'jan(?:uari|uary)?|feb(?:ruari|ruary)?|mar(?:et|ch)?|apr(?:il)?|mei|may|jun[ei]?|jul[iy]?|agu(?:stus)?|agt|aug(?:ust)?|sep(?:t(?:ember)?)?|okt(?:ober)?|oct(?:ober)?|nov(?:ember)?|des(?:ember)?|dec(?:ember)?';
const DATE_RES = [
  /\b(\d{4}-\d{1,2}-\d{1,2})\b/, /\b(\d{1,2}[/\-.]\d{1,2}[/\-.]\d{4})\b/, new RegExp(`\\b(\\d{1,2}[\\s-]+(?:${MONTH_RE})[a-z]*\\.?,?[\\s-]+\\d{2,4})\\b`, 'i'), /\b(\d{1,2}[/\-.]\d{1,2}[/\-.]\d{2})(?!\d)/,
];
const okYear = (iso: string) => { const y = +iso.slice(0, 4); return y >= 2000 && y <= 2100; };
/** First date in a text (DD/MM/YYYY, DD-MM-YY, YYYY-MM-DD, 5 Nov 2026, 5 Des 26). */
export function findDate(text: string): string {
  for (const re of DATE_RES) {
    for (const m of text.matchAll(new RegExp(re.source, re.flags.replace('g', '') + 'g'))) {
      const d = parseDate(m[1].replace(/\s+/g, ' ').replace(/(\d)-(?=[a-z])/i, '$1 ').replace(/([a-z])-(?=\d)/i, '$1 '), true);
      if (d && okYear(d)) return d;
    }
  }
  return '';
}

const AMT = /(?:rp\.?\s*|idr\s*|usd\s*|\$\s*)?-?\d[\d.,]*\d|\d/gi;
/** Amounts printed on a line (last = the rightmost column); percentages and long digit runs (phone, barcode, card) are not amounts. */
function amountsIn(line: string): number[] {
  const l = line.replace(/\d+(?:[.,]\d+)?\s*%/g, ' ').replace(/(?<![\d.,])\d{9,}(?![\d.,])/g, ' ').replace(/\d{1,2}:\d{2}(?::\d{2})?/g, ' ');
  return [...l.matchAll(AMT)].map((m) => parseAmount(m[0])).filter((n) => isFinite(n) && n > 0);
}
/** The amount of a keyword line; some receipts break the line, so the next line is tried when this one has none. */
const amountAt = (lines: string[], i: number) => { const a = amountsIn(lines[i]); if (a.length) return a[a.length - 1]; const b = amountsIn(lines[i + 1] || ''); return b.length && !/[a-z]{3}/i.test((lines[i + 1] || '').replace(/rp|idr/gi, '')) ? b[b.length - 1] : undefined; };

const NOT_TOTAL = /sub\s*-?\s*total|kembali|kembalian|change|tunai|\bcash\b|\bbayar\s*:?\s*[\d.]|item|qty|jml\s*brg|disc|diskon|pajak|\btax\b|ppn|pb\s*1|service|servis|dibayar|paid|received|terima|point|poin|saldo|balance(?!\s*due)/i;
const T1 = /grand\s*-?\s*total|total\s*(?:bayar|tagihan|pembayaran|belanja|akhir|transaksi|harus)|jumlah\s*(?:tagihan|bayar|akhir|total)|amount\s*(?:due|payable)|total\s*(?:due|amount)|balance\s*due|net\s*total|tagihan\s*(?:anda|listrik)|harus\s*dibayar/i;
const T2 = /^\W*(?:total|jumlah|jml|amount)\b/i;

function pickTotal(lines: string[]): { v: number; sure: boolean } | undefined {
  const grab = (re: RegExp, bad?: RegExp) => { let v: number | undefined; lines.forEach((l, i) => { if (re.test(l) && !(bad && bad.test(l))) { const a = amountAt(lines, i); if (a) v = a; } }); return v; };
  const t1 = grab(T1, /kembali|change|tunai|\bcash\b/i); if (t1) return { v: t1, sure: true };
  const t2 = grab(T2, NOT_TOTAL); if (t2) return { v: t2, sure: true };
  const t3 = grab(/sub\s*-?\s*total/i); if (t3) return { v: t3, sure: false };
  const t4 = grab(/\b(?:tunai|cash|bayar|paid)\b/i, /kembali|change/i);
  return t4 ? { v: t4, sure: false } : undefined;
}
const grabAmount = (lines: string[], re: RegExp, bad?: RegExp) => { let v: number | undefined; lines.forEach((l, i) => { if (re.test(l) && !(bad && bad.test(l))) { const a = amountsIn(l); const x = a.length ? a[a.length - 1] : undefined; if (x && (v == null || x > v || /^\W*(?:ppn|pb\s*1)/i.test(l))) v = x; } }); return v; };

const LEAD_NOISE = /^(?:struk|nota|receipt|invoice|faktur|tax invoice|kwitansi|bukti|terima kasih|thank|welcome|selamat datang|npwp|tel[pn]?\b|telepon|phone|hp\b|wa\b|www\.|http|alamat|jl\b|jl\.|jalan|no\.|kasir|cashier|tgl|date|tanggal|waktu|time|meja|table|order|\*+|-+|=+)/i;
function pickMerchant(lines: string[]): string {
  for (const raw of lines.slice(0, 12)) {
    const l = raw.replace(/[|_~*#=]+/g, ' ').replace(/\s+/g, ' ').trim();
    if ((l.match(/[A-Za-z]/g) || []).length < 3 || LEAD_NOISE.test(l) || /^[\d\s./:-]+$/.test(l) || findDate(l) || /^\W*\+?[\d\s()-]{7,}$/.test(l)) continue;
    return l.slice(0, 60);
  }
  return '';
}

const ITEM_BAD = new RegExp(`${NOT_TOTAL.source}|total|jumlah|kasir|cashier|\\bksr\\b|^\\W*(?:no|tgl|date|jam|meja|table|struk|nota|npwp|tel|jl|ref|inv|trx|id|periode|nama|alamat)\\b|\\d{1,2}[/-]\\d{1,2}[/-]\\d{2}`, 'i');
/** Best-effort item lines: "NAME  2 x 12.500  25.000", "NAME  25.000", or the name on one line and "2  12.500  25.000" on the next. */
function pickItems(lines: string[], from: number, to: number): ReceiptItem[] {
  const out: ReceiptItem[] = [];
  for (let i = from; i < to; i++) {
    const l = lines[i].trim();
    if (!l || ITEM_BAD.test(l)) continue;
    const txt = l.replace(/(?:rp\.?\s*)?\d[\d.,]*/gi, ' ').replace(/[xX@*]/g, ' ').replace(/\s+/g, ' ').trim();
    const a = amountsIn(l);
    if (txt.length >= 2 && /[A-Za-z]{2}/.test(txt) && a.length) { // name + numbers on one line
      const amount = a[a.length - 1], q = l.match(/(?:^|\s)(\d{1,3})\s*[xX@]\s*(?:rp\.?\s*)?\d/) || l.match(/\s(\d{1,3})\s+(?:pcs|pc|x)\b/i);
      const lead = l.match(/^(\d{1,2})\s+[A-Za-z]/), qty = q ? +q[1] : lead ? +lead[1] : undefined, price = a.length >= 2 ? a[a.length - 2] : undefined;
      out.push({ name: txt, amount, ...(qty && qty < 100 ? { qty } : {}), ...(price && qty && Math.abs(price * qty - amount) < 1 ? { price } : {}) });
    } else if (!/[A-Za-z]{3}/.test(l) && a.length >= 2 && i > from && /[A-Za-z]{3}/.test(lines[i - 1]) && !ITEM_BAD.test(lines[i - 1]) && !amountsIn(lines[i - 1]).length) { // numbers under the name
      const amount = a[a.length - 1], first = a[0], qty = Number.isInteger(first) && first < 100 && a.length >= 3 ? first : undefined;
      out.push({ name: lines[i - 1].trim().slice(0, 60), amount, ...(qty ? { qty } : {}), ...(a.length >= 2 ? { price: a[a.length - 2] } : {}) });
    }
  }
  return out;
}

const DUE_RE = /jatuh\s*tempo|due\s*date|batas\s*(?:akhir\s*)?(?:bayar|pembayaran)|bayar\s*sebelum|payment\s*due|pay\s*by|paid\s*before|\bdue\b/i;
const INV_RE = /(?:no\.?\s*(?:struk|nota|faktur|invoice|bill|tagihan|transaksi|order|trx|receipt)|(?:invoice|inv|faktur|struk|nota|bill|receipt|bukti|trx|transaksi|order)\s*(?:no\.?|number|nomor|#|id)?)\s*[:#.]?\s*([A-Z0-9][A-Z0-9\-/.]{3,})/gi;
/** Heuristic reader for the text of a receipt (on-device OCR or the text layer of a PDF). Never throws; fields it cannot find stay empty. */
export function ocrToReceipt(text: string): Receipt {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const all = lines.join('\n');
  const tot = pickTotal(lines);
  const ccy = /\b(?:usd|us\$)|\$\s*\d/i.test(all) && !/\brp\b|idr/i.test(all) ? 'USD' : /\bsgd\b|s\$\s*\d/i.test(all) ? 'SGD' : /\beur\b|€/i.test(all) ? 'EUR' : 'IDR';
  const dueLine = lines.findIndex((l) => DUE_RE.test(l));
  const dueDate = dueLine >= 0 ? findDate(lines[dueLine]) || findDate(lines[dueLine + 1] || '') : '';
  const dateLine = lines.findIndex((l, i) => findDate(l) && i !== dueLine);
  const date = dateLine >= 0 ? findDate(lines[dateLine]) : '';
  const tax = grabAmount(lines, /\bppn\b|pb\s*-?1\b|pajak|\bvat\b|\btax\b|\bgst\b/i, /total\s*(?:bayar|tagihan)|sub\s*-?\s*total/i);
  const svc = grabAmount(lines, /service|servis|\bsvc\b|\bsc\b|layanan/i);
  const disc = grabAmount(lines, /diskon|discount|potongan|promo|hemat|voucher/i, /total/i);
  const method = /qris/i.test(all) ? 'qris' : /gopay|ovo|\bdana\b|shopee ?pay|link ?aja/i.test(all) ? 'ewallet' : /debit|kredit|credit|\bvisa\b|master ?card|\bedc\b|\bcard\b|kartu/i.test(all) ? 'card' : /transfer|virtual account|\bva\b/i.test(all) ? 'transfer' : /tunai|\bcash\b/i.test(all) ? 'cash' : undefined;
  const l4 = all.match(/(?:[*xX•#]{2,}[\s-]*|\bcard[^\n\d]{0,12}|\bkartu[^\n\d]{0,12})(\d{4})\b(?!\s*[-/]\d)/)?.[1];
  let invoiceNo: string | undefined;
  for (const l of lines) { INV_RE.lastIndex = 0; for (const m of l.matchAll(INV_RE)) if (/\d/.test(m[1]) && !findDate(m[1]) && !/^\d{1,2}:/.test(m[1])) { invoiceNo = m[1].replace(/[.,]$/, ''); break; } if (invoiceNo) break; }
  const first = lines.findIndex((l) => /^\W*(?:qty|item|nama|description|deskripsi|barang|produk)/i.test(l)) + 1;
  const end = lines.findIndex((l, i) => i >= first && (/sub\s*-?\s*total|^\W*total|grand\s*total|jumlah/i.test(l)));
  const items = pickItems(lines, Math.max(first, 1), end > 0 ? end : lines.length);
  const merchant = pickMerchant(lines);
  const total = tot?.v ?? (items.length ? items.reduce((s, i) => s + i.amount, 0) : 0);
  const conf = (tot?.sure ? 0.45 : tot ? 0.25 : 0) + (date ? 0.25 : 0) + (merchant ? 0.15 : 0) + (items.length ? 0.1 : 0) + (ccy ? 0.05 : 0);
  return {
    merchant, date, currency: ccy, total, ...(tax ? { tax } : {}), ...(svc ? { serviceCharge: svc } : {}), ...(disc ? { discount: disc } : {}),
    ...(method ? { paymentMethod: method } : {}), ...(l4 ? { cardLast4: l4 } : {}), ...(invoiceNo ? { invoiceNo } : {}), items, kind: 'expense', ...(dueDate ? { dueDate } : {}),
    confidence: Math.min(0.9, conf),
  };
}

/* ------------------------------------------------------------------ → transactions */

/** Words of the merchant / item that point at a category (used only when none of the user's own category rules matches). */
const GUESS: [string, RegExp][] = [
  ['Utilities', /\b(?:pln|pdam|telkom|telkomsel|indihome|listrik|token|pulsa|xl|axis|smartfren|biznet|firstmedia|internet|pgn|pam|wifi|byu|tri)\b/i],
  ['Health', /apotek|apotik|farma|guardian|\bk-?24\b|rumah sakit|\brs\b|klinik|clinic|dokter|prodia|halodoc|laborat|dental|optik/i],
  ['Transport', /\b(?:grab|gojek|gocar|goride|uber|bluebird|pertamina|shell|spbu|parkir|parking|tol|krl|mrt|lrt|transjakarta|kai|bensin|pertalite|pertamax|garuda|lion air|citilink)\b/i],
  ['Groceries', /indomaret|alfamart|alfamidi|super ?indo|giant|hypermart|carrefour|transmart|lotte ?mart|ranch ?market|farmers|foodhall|supermarket|minimarket|\bmarket\b|\btoko\b|grocery|hero\b|superindo/i],
  ['Food & Dining', /resto|restaurant|restoran|cafe|café|kopi|coffee|warung|bakso|mie\b|ayam|pizza|burger|starbucks|kfc|mcd|mcdonald|sushi|bakery|roti|geprek|kitchen|dapur|bistro|steak|nasi|sate|soto|boba|teh|tea\b|food|eatery|bar\b|grill|\bpb1\b/i],
  ['Entertainment', /cinema|\bxxi\b|\bcgv\b|bioskop|netflix|spotify|steam|karaoke|timezone|game|konser/i],
  ['Education', /sekolah|kursus|udemy|gramedia|\bbuku\b|\bbook|universitas|kampus|les\b/i],
  ['Shopping', /tokopedia|shopee|lazada|blibli|uniqlo|zara|h&m|\bmall\b|fashion|ikea|ace hardware|informa|miniso|\bplaza\b|department|\bstore\b/i],
];
/** Category for a text: the user's own keyword rules first, then a guess from well-known merchants, else Other. */
export function categoryFor(text: string, type: 'income' | 'expense', rules: CategoryRule[]): string {
  const c = autoCategory(text, type, rules);
  if (type === 'income') return c;
  if (c !== 'Other') return c;
  return GUESS.find(([, re]) => re.test(text))?.[0] ?? 'Other';
}

export interface TxnOpts {
  account?: Pick<Account, 'currency' | 'rate'>; settings: Pick<Settings, 'rules' | 'usdIdr' | 'fxRates'>;
  split?: boolean;    // one Txn per item instead of one for the whole receipt
  category?: string;  // forces the category of the single Txn
  note?: string;      // replaces the generated note of the single Txn
}
const r2 = (n: number, ccy: string) => (ccy === 'IDR' || ccy === 'JPY' ? Math.round(n) : Math.round(n * 100) / 100);
/** Amount in `to` currency (the account's) for an amount in `from` (the receipt's). `toRate` = the account's rate. */
export const convertAmount = (s: TxnOpts['settings'], amount: number, from: string, to: string, toRate = rateOf(s as Settings, to)) => (from === to ? amount : r2((amount * rateOf(s as Settings, from)) / (toRate || 1), to));

/** The Txn(s) of a reviewed receipt. Items are scaled so the parts add up to the total (tax, service and discounts spread proportionally). */
export function toTxns(r: Receipt, o: TxnOpts): Txn[] {
  const acc = (o.account?.currency || 'IDR').toUpperCase(), ccy = (r.currency || 'IDR').toUpperCase();
  const type = r.kind === 'income' ? 'income' : 'expense';
  const toRate = rateFor({ currency: acc, rate: o.account?.rate }, o.settings as Settings);
  const conv = (n: number) => convertAmount(o.settings, n, ccy, acc, toRate);
  const merchant = r.merchant.trim(), base = [merchant, r.invoiceNo].filter(Boolean).join(' · ') || (type === 'income' ? 'Invoice' : 'Receipt');
  const orig = ccy !== acc ? ` (${ccy} ${r.total.toLocaleString('en-US', { maximumFractionDigits: 2 })})` : '';
  const date = r.date || '';
  const mk = (amount: number, note: string, category: string): Txn => ({ id: uid(), date, amount, type, category, account: '', note, source: 'receipt' });
  const items = r.items.filter((i) => i.amount > 0), sum = items.reduce((s, i) => s + i.amount, 0);
  if (o.split && items.length > 1 && sum > 0 && r.total > 0) {
    const k = r.total / sum; let left = conv(r.total); const out: Txn[] = [];
    items.forEach((it, n) => {
      const a = n === items.length - 1 ? left : Math.min(left, conv(it.amount * k)); left = r2(left - a, acc);
      if (a > 0) out.push(mk(a, `${merchant || base}: ${it.name}${it.qty && it.qty > 1 ? ` ×${it.qty}` : ''}${n === 0 ? orig : ''}`, categoryFor(`${it.name} ${merchant}`, type, o.settings.rules)));
    });
    return out;
  }
  return [mk(conv(r.total), `${base}${orig}`.slice(0, 120), o.category || categoryFor(`${merchant} ${items.map((i) => i.name).join(' ')}`, type, o.settings.rules))].map((t) => (o.note != null ? { ...t, note: o.note } : t));
}

/* ------------------------------------------------------------------ duplicates, account guess */

const words = (s: string) => new Set(s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter((w) => w.length > 2));
/** An existing transaction that looks like this one: date within a day, same amount and type, and a shared word in the note (or a note missing on either side). */
export function findDuplicate(t: Pick<Txn, 'date' | 'amount' | 'type' | 'note'>, existing: Pick<Txn, 'date' | 'amount' | 'type' | 'note'>[]): Pick<Txn, 'date' | 'amount' | 'type' | 'note'> | undefined {
  if (!t.date || !(t.amount > 0)) return undefined;
  const near = new Set([addDays(t.date, -1), t.date, addDays(t.date, 1)]), w = words(t.note);
  return existing.find((e) => {
    if (!near.has(e.date) || e.type !== t.type || Math.round(e.amount) !== Math.round(t.amount)) return false;
    const ew = words(e.note);
    return !w.size || !ew.size || [...w].some((x) => ew.has(x));
  });
}

const last4 = (s?: string) => (String(s || '').match(/(\d{4})\D*$/) || [])[1];
/** The account a receipt was most likely paid from: the card's last 4 digits, else the payment method, else the account used last. */
export function guessAccount(r: Pick<Receipt, 'cardLast4' | 'paymentMethod'>, accounts: Account[], txns: Pick<Txn, 'account' | 'date'>[]): string {
  const ok = accounts.filter((a) => a.kind !== 'receivable' && a.kind !== 'investment' && a.kind !== 'asset');
  if (r.cardLast4) { const m = ok.find((a) => last4(a.ref) === r.cardLast4 || last4(a.accountNo) === r.cardLast4); if (m) return m.id; }
  const byKind = (...k: Account['kind'][]) => ok.filter((a) => k.includes(a.kind));
  const pick = r.paymentMethod === 'cash' ? byKind('cash') : r.paymentMethod === 'qris' || r.paymentMethod === 'ewallet' ? byKind('ewallet') : r.paymentMethod === 'card' ? byKind('debt', 'bank') : r.paymentMethod === 'transfer' ? byKind('bank') : [];
  if (pick.length === 1) return pick[0].id;
  const usable = new Set((pick.length ? pick : ok.filter((a) => a.kind !== 'debt')).map((a) => a.id));
  const lastUsed = [...txns].sort((a, b) => b.date.localeCompare(a.date)).find((t) => usable.has(t.account));
  return lastUsed?.account || [...usable][0] || '';
}
