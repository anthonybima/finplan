/**
 * Last year's SPT: read it (PDF text, or Claude's JSON for a photo), match its rows to FinPlan's accounts and carry the
 * nilai perolehan forward. Pure functions, unit tested in test/unit/spt_tax.ts. NIK / NPWP are never kept.
 */
import type { PtkpStatus, SptInput, SptPrev, SptPrevRow } from './types';
import { GROUP_LABEL, HARTA_CODES, LEGACY_EXTRA, findCode } from './sptCodes';
import { parseAmount } from './format';
import { refOf } from './accountNo';
import { detectCurrency } from './fx';

const NPWP = /\d{2}\.\d{3}\.\d{3}\.\d-\d{3}\.\d{3}/g;
/** Digit runs of 8+ (account numbers, NIK, NPWP) become "···1234". For names and labels, not for amounts. */
export const maskRefs = (s: string) => s.replace(NPWP, (m) => refOf(m.replace(/\D/g, ''))!).replace(/\d[\d\s-]{6,}\d/g, (m) => { const d = m.replace(/\D/g, ''); return d.length >= 8 ? refOf(d) || '' : m; });

/** Old 1770 codes ("012") and Coretax codes → the Coretax code. */
export const coretaxCode = (code: string) => (code.startsWith('0') ? HARTA_CODES.find((c) => c.legacy === code)?.code || LEGACY_EXTRA[code] || code : code);

/** "150.000.000", "Rp 1.500,00", "0" → rupiah. */
const amount = (s?: string) => { const n = s ? parseAmount(s.replace(/rp\.?/i, '')) : 0; return Number.isFinite(n) ? Math.round(Math.abs(n)) : 0; };
const MONEY = String.raw`(?:Rp\.?\s*)?\d{1,3}(?:[.,]\d{3})+(?:,\d{1,2})?|Rp\.?\s*\d+|\b0\b`;

/** One table line: [no] code name [year] value [second value] [keterangan]. */
function rowOf(line: string): Omit<SptPrevRow, 'key'> | null {
  const m = line.match(/^\s*(?:\d{1,3}\s*[.)]?\s+)?(0\d{2}|[1-5]0\d)\s+(.+)$/);
  if (!m) return null;
  let rest = m[2].replace(/^0\d{2}\s+/, ''); // FinPlan's own export also prints the old code and the category
  for (const g of Object.values(GROUP_LABEL)) if (rest.startsWith(g)) rest = rest.slice(g.length).trim();
  const withYear = rest.match(new RegExp(String.raw`^(.*?)\s+((?:19|20)\d{2})\s+(${MONEY}|\d{4,})(?:\s+(${MONEY}|\d{4,}))?(.*)$`, 'i'));
  const noYear = withYear ? null : rest.match(new RegExp(String.raw`^(.*?)\s+(${MONEY})(?:\s+(${MONEY}))?(.*)$`, 'i'));
  const x = withYear ? { nama: withYear[1], tahun: withYear[2], a: withYear[3], b: withYear[4], tail: withYear[5] } : noYear ? { nama: noYear[1], tahun: '', a: noYear[2], b: noYear[3], tail: noYear[4] } : null;
  if (!x || !/[a-z]/i.test(x.nama)) return null;
  const no = x.tail.match(/\d[\d -]{6,}\d/)?.[0]; // an account number in the keterangan column helps matching
  const ref = no ? refOf(no.replace(/\D/g, '')) : '';
  const kode = coretaxCode(m[1]), first = amount(x.a), second = amount(x.b);
  const nama = maskRefs(x.nama).replace(/\s{2,}/g, ' ').trim();
  return { kode, nama: ref && !nama.includes(ref) ? `${nama} ${ref}` : nama, tahun: x.tahun, perolehan: first, nilai: x.b ? second : 0 };
}

type Section = 'harta' | 'utang' | 'tanggungan' | 'lain';
const HEADERS: [RegExp, Section][] = [
  [/L-?1\s*[.\s]?A\b|daftar harta|harta pada akhir tahun/i, 'harta'],
  [/L-?1\s*[.\s]?B\b|daftar (utang|kewajiban)|(kewajiban|utang) pada akhir tahun/i, 'utang'],
  [/L-?1\s*[.\s]?C\b|daftar (anggota keluarga|tanggungan)|susunan anggota keluarga/i, 'tanggungan'],
  [/L-?1\s*[.\s]?[DE]\b|L-?2\b|daftar (bukti )?pemotongan|penghasilan neto dalam negeri|penghasilan yang dikenakan/i, 'lain'],
];
const lastAmount = (line: string) => { const all = line.match(new RegExp(MONEY, 'gi')); return all ? amount(all[all.length - 1]) : 0; };

export const emptyPrev = (year: number): SptPrev => ({ year, harta: [], utang: [], tanggungan: [] });

/** Text of a Coretax / e-filing / 1770 print-out (lines from lib/pdfText). Anything it misses is added in the review table. */
export function parsePrevSpt(lines: string[], fallbackYear: number): SptPrev {
  const text = lines.join('\n');
  const out = emptyPrev(Number(text.match(/tahun pajak\D{0,12}(20\d\d)/i)?.[1]) || fallbackYear);
  const st = text.match(/\b(K\s*\/\s*I|TK|K)\s*\/\s*([0-3])\b/);
  if (st) { out.status = (st[1].includes('I') ? 'KI' : st[1]) as PtkpStatus; out.dependents = Number(st[2]); }
  const headed = lines.some((l) => HEADERS.some(([re]) => re.test(l)));
  let section: Section = headed ? 'lain' : 'harta';
  for (const line of lines) {
    // Induk figures first: "Penghasilan neto dalam negeri … Rp x" is also the title of L-1 D
    if (!out.neto && /penghasilan neto/i.test(line)) out.neto = lastAmount(line) || undefined;
    if (!out.pph && /pph terutang/i.test(line)) out.pph = lastAmount(line) || undefined;
    const head = HEADERS.find(([re]) => re.test(line));
    if (head) { section = head[1]; continue; }
    const row = rowOf(line);
    if (section === 'tanggungan') {
      const t = line.match(/^\s*(?:\d{1,2}\s*[.)]?\s+)?([A-Za-z][A-Za-z .'-]+?)\s+(?:\d{16}\s+)?(Anak(?: kandung| angkat)?|Istri|Suami|Orang tua|Mertua|Saudara(?: kandung)?)\b/i);
      if (t) out.tanggungan.push({ nama: t[1].trim(), hubungan: t[2] });
    } else if (row && (section === 'harta' || section === 'utang')) {
      // a debt has one amount: the balance
      if (section === 'utang') out.utang.push({ ...row, key: `u${out.utang.length}`, perolehan: 0, nilai: row.nilai || row.perolehan });
      else out.harta.push({ ...row, key: `h${out.harta.length}` });
    }
  }
  if (out.dependents == null && out.tanggungan.length) out.dependents = out.tanggungan.length;
  return out;
}

export function prevPrompt(text = '') {
  text = text.replace(NPWP, '••••');
  return `You read an Indonesian annual personal income tax return (SPT Tahunan PPh Orang Pribadi: Coretax, e-filing or form 1770 / 1770 S).
Copy what is printed; never guess. Amounts are plain rupiah numbers (1.234.567 → 1234567). Do NOT return NIK, NPWP or address. Keep only the last 4 digits of any account number.
"kode" is the harta / utang code as printed. "perolehan" = harga / nilai perolehan, "nilai" = nilai saat ini (0 when not shown; for a debt the outstanding amount).
Reply with ONLY strict JSON:
{"year": 2025, "status": "TK|K|KI|HB|PH|MT"|null, "dependents": 0, "neto": 0, "pph": 0, "harta": [{"kode": "102", "nama": "", "tahun": "2019", "perolehan": 0, "nilai": 0}], "utang": [{"kode": "101", "nama": "", "tahun": "", "nilai": 0}], "tanggungan": [{"nama": "", "hubungan": ""}]}
${text ? `\nText of the return:\n"""\n${text.slice(0, 60000)}\n"""` : ''}`;
}

/** Claude's JSON → SptPrev; unknown fields (and any identity number) are dropped. */
export function normalisePrev(raw: any, fallbackYear: number): SptPrev {
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.abs(v)) : amount(typeof v === 'string' ? v : ''));
  const str = (v: unknown) => maskRefs(String(v ?? '')).trim().slice(0, 120);
  const rows = (xs: any, p: string): SptPrevRow[] => (Array.isArray(xs) ? xs : []).filter((x) => x && (x.nama || x.kode))
    .map((x, i) => ({ key: `${p}${i}`, kode: coretaxCode(String(x.kode ?? '').trim()), nama: str(x.nama), tahun: String(x.tahun ?? '').match(/(19|20)\d\d/)?.[0] || '', perolehan: p === 'u' ? 0 : num(x.perolehan), nilai: num(x.nilai) }));
  const y = Number(raw?.year);
  return {
    year: y >= 2000 && y < 2100 ? y : fallbackYear,
    status: ['TK', 'K', 'KI', 'HB', 'PH', 'MT'].includes(raw?.status) ? raw.status : undefined,
    dependents: Number.isFinite(Number(raw?.dependents)) ? Number(raw.dependents) : undefined,
    neto: num(raw?.neto) || undefined, pph: num(raw?.pph) || undefined,
    harta: rows(raw?.harta, 'h'), utang: rows(raw?.utang, 'u'),
    tanggungan: (Array.isArray(raw?.tanggungan) ? raw.tanggungan : []).map((t: any) => ({ nama: str(t?.nama), hubungan: str(t?.hubungan) })).filter((t: { nama: string }) => t.nama),
  };
}

/* ---------------------------------------------------------------- matching */

export interface MatchTarget { id: string; kode: string; nama: string; ref?: string; currency?: string; debt: boolean }

const STOP = new Set(['bank', 'pt', 'tbk', 'di', 'the', 'no', 'rek', 'rekening', 'account', 'tabungan', 'savings', 'saving', 'deposito', 'giro', 'saham', 'utang', 'piutang', 'idr', 'rp', 'loan', 'from', 'to']);
const tokens = (s: string) => new Set(s.toLowerCase().replace(/···\d+/g, ' ').split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w)));
const last4 = (s: string) => s.match(/(?:···|•{2,}|\*{2,}|x{3,})\s*(\d{4})\b/i)?.[1];

/** How alike a row of last year and an account are (0 = not a match). */
function score(p: SptPrevRow, t: MatchTarget): number {
  const pr = last4(p.nama), tr = (t.ref || '').replace(/\D/g, '').slice(-4) || last4(t.nama);
  if (pr && tr && pr !== tr) return 0;
  const pc = detectCurrency(p.nama) || 'IDR', tc = (t.currency || detectCurrency(t.nama) || 'IDR').toUpperCase();
  if (pc !== tc) return 0;
  const a = tokens(p.nama), b = tokens(t.nama), common = [...a].filter((w) => b.has(w)).length;
  const sim = a.size && b.size ? (2 * common) / (a.size + b.size) : 0;
  const same = p.kode === t.kode, group = findCode(p.kode, t.debt)?.group === findCode(t.kode, t.debt)?.group;
  const ref = !!pr && pr === tr && (group || sim > 0);
  if (!ref && !(sim >= 0.5 && group) && !(same && sim >= 0.3)) return 0;
  return (ref ? 10 : 0) + sim * 5 + (same ? 2 : 0) + (group ? 1 : 0);
}

/** One-to-one, best pairs first: account id → last year's row. Harta only match harta, utang only utang. */
export function matchPrev(prev: SptPrev, targets: MatchTarget[]): Map<string, SptPrevRow> {
  const pairs: { s: number; p: SptPrevRow; t: MatchTarget }[] = [];
  for (const t of targets) for (const p of t.debt ? prev.utang : prev.harta) { const s = score(p, t); if (s) pairs.push({ s, p, t }); }
  const out = new Map<string, SptPrevRow>(), used = new Set<SptPrevRow>();
  for (const { p, t } of pairs.sort((x, z) => z.s - x.s)) if (!out.has(t.id) && !used.has(p)) { out.set(t.id, p); used.add(p); }
  return out;
}

/**
 * "Lanjutkan ke tahun berikutnya": tahun & nilai perolehan of the matched harta. Cash (kas & setara kas) is skipped:
 * its value is the balance of each year, not a purchase price. A value you already typed for the year stays.
 */
export function carryCost(input: SptInput, matches: Map<string, SptPrevRow>): SptInput {
  const cost = { ...(input.cost || {}) };
  for (const [id, p] of matches) {
    if (p.key.startsWith('u') || cost[id]) continue;
    const kas = findCode(p.kode, false)?.group === 'kas';
    if (p.tahun || (!kas && p.perolehan)) cost[id] = { nilai: kas ? 0 : p.perolehan, ...(p.tahun ? { tahun: p.tahun } : {}) };
  }
  return { ...input, cost };
}
