/**
 * Excel and PDF files of any table (selected rows or all visible rows). Pure data in, bytes out; the libraries load only when a file is made.
 * Amounts are rupiah (a currency column carries the original amount where a table shows one). Account numbers: only the masked ref (···1234) ever reaches a spec (lib/tableSpecs.ts).
 */
import { downloadText } from './holdings';
import { fmtDate, money, today } from './format';
import { fmtFx } from './fx';

export type ColType = 'text' | 'money' | 'number' | 'date' | 'percent';
export type Cell = string | number | null | undefined;
/** `currency` on a money / number column = amounts in that currency (not rupiah); a percent column holds fractions (0.045 = 4.5%). */
export interface Column { key: string; label: string; type?: ColType; currency?: string; width?: number }
export interface ExportSpec {
  title: string; subtitle?: string; columns: Column[]; rows: Record<string, Cell>[];
  /** per column key: a number, text, or 'sum' (SUM formula in Excel). The first column says "Total" unless it has its own entry. */
  totals?: Record<string, number | string>;
  filename: string; // without extension
  more?: ExportSpec[]; // further Excel sheets (the PDF holds the first table only)
}
export type FileKind = 'xlsx' | 'pdf';
export const MIME: Record<FileKind, string> = { xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pdf: 'application/pdf' };
const NUMERIC = (t?: ColType) => t === 'money' || t === 'number' || t === 'percent';
const FMT = { money: '#,##0;[Red]-#,##0', moneyFx: '#,##0.00;[Red]-#,##0.00', number: '#,##0.####', percent: '0.0%', date: 'yyyy-mm-dd' };

/** Number format of a column in Excel. */
export const xlFormat = (c: Column) => (c.type === 'money' ? (c.currency && c.currency !== 'IDR' ? FMT.moneyFx : FMT.money) : c.type === 'percent' ? FMT.percent : c.type === 'number' ? FMT.number : c.type === 'date' ? FMT.date : undefined);
/** "2026-12-04" → Excel date serial. */
export const dateSerial = (iso: string) => { const [y, m, d] = iso.slice(0, 10).split('-').map(Number); return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 864e5); };
const isIso = (v: Cell): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v);
const col = (i: number) => { let s = '', n = i; do { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; } while (n >= 0); return s; };

/** Totals row as numbers / text (sums computed here: PDF and the cached value of the Excel formula). */
export function totalsOf(spec: ExportSpec): Record<string, Cell> | null {
  if (!spec.totals) return null;
  const out: Record<string, Cell> = {};
  spec.columns.forEach((c, i) => {
    const t = spec.totals![c.key];
    out[c.key] = t === 'sum' ? spec.rows.reduce((s, r) => s + (typeof r[c.key] === 'number' ? (r[c.key] as number) : 0), 0) : t ?? (i === 0 ? 'Total' : '');
  });
  return out;
}

/** ---- shared helpers (also used by lib/sptExport.ts) ---- */

/** A sheet from rows of cells with column widths (characters); numbers get `fmt` (all columns, or only the columns listed in `cols`). */
export function addAoaSheet(XLSX: typeof import('xlsx'), wb: import('xlsx').WorkBook, name: string, aoa: Cell[][], widths: number[], fmt?: string, cols?: number[]) {
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = widths.map((wch) => ({ wch }));
  if (fmt) for (const [k, c] of Object.entries(ws)) {
    if (k[0] === '!' || typeof (c as any).v !== 'number') continue;
    if (!cols || cols.includes(XLSX.utils.decode_cell(k).c)) (c as any).z = fmt;
  }
  XLSX.utils.book_append_sheet(wb, ws, name.slice(0, 31));
  return ws;
}
export const loadPdfLibs = async () => { const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]); return { jsPDF, autoTable }; };
/** Text the built-in PDF font can draw (Latin-1 plus a few punctuation marks); anything else becomes "?". */
export const pdfText = (s: string) => s.replace(/ /g, ' ').replace(/[≈]/g, '~').replace(/[−]/g, '-').replace(/[^ -ÿ–—‘’“”•…€]/g, '?');
/** Page numbers + a line of text at the bottom of every page. */
export function pdfFooters(doc: any, left: string, margin = 10) {
  const n = doc.getNumberOfPages(), W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
  for (let p = 1; p <= n; p++) {
    doc.setPage(p); doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(100);
    doc.text(pdfText(left), margin, H - 6); doc.text(`Page ${p} / ${n}`, W - margin, H - 6, { align: 'right' });
  }
}
/** Save bytes as a file (Blob + link on the website, the viewer's downloads in the single-file build). */
export const saveFile = (name: string, data: Uint8Array, kind: FileKind) => downloadText(name, data, MIME[kind]);

/** ---- Excel ---- */

const cellText = (c: Column, v: Cell) => (v == null ? '' : c.type === 'date' && isIso(v) ? fmtDate(v) : c.type === 'percent' && typeof v === 'number' ? `${(v * 100).toFixed(1)}%` : typeof v === 'number' ? (c.type === 'money' ? (c.currency && c.currency !== 'IDR' ? fmtFx(v, c.currency) : money(v)) : v.toLocaleString('id-ID', { maximumFractionDigits: 4 })) : String(v));

const HEAD = 3; // 0-based row of the header

/** One sheet of a workbook; returns the 1-based numbers of its bold rows. */
function addSpecSheet(XLSX: typeof import('xlsx'), wb: import('xlsx').WorkBook, spec: ExportSpec): number[] {
  const { columns: cols, rows } = spec;
  const aoa: Cell[][] = [[spec.title], [spec.subtitle ? `${spec.subtitle} · Generated ${today()} by FinPlan` : `Generated ${today()} by FinPlan`], [], cols.map((c) => c.label)];
  const ws = addAoaSheet(XLSX, wb, spec.title, aoa, cols.map((c) => c.width ?? Math.max(10, Math.min(40, c.label.length + 2, ...(rows.length ? [Math.max(...rows.slice(0, 200).map((r) => String(r[c.key] ?? '').length))] : [0])) + (c.type === 'text' ? 2 : 4))));
  // data cells typed one by one: real numbers and real dates, never text
  const put = (r: number, ci: number, v: Cell, c: Column, f?: string) => {
    const ref = XLSX.utils.encode_cell({ r, c: ci }), z = xlFormat(c);
    if (v == null || v === '') return;
    if (c.type === 'date' && isIso(v)) ws[ref] = { t: 'n', v: dateSerial(v), z: FMT.date };
    else if (typeof v === 'number') ws[ref] = { t: 'n', v, ...(z ? { z } : {}), ...(f ? { f } : {}) };
    else ws[ref] = { t: 's', v: String(v) };
  };
  rows.forEach((row, i) => cols.forEach((c, ci) => put(HEAD + 1 + i, ci, row[c.key], c)));
  const first = HEAD + 2, last = HEAD + 1 + rows.length; // 1-based rows of the data
  const tot = totalsOf(spec), totRow = HEAD + 1 + rows.length;
  if (tot) cols.forEach((c, ci) => put(totRow, ci, tot[c.key], c, spec.totals![c.key] === 'sum' && rows.length ? `SUM(${col(ci)}${first}:${col(ci)}${last})` : undefined));
  const endRow = tot ? totRow : HEAD + rows.length;
  ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(endRow, HEAD), c: Math.max(cols.length - 1, 0) } });
  if (rows.length) ws['!autofilter'] = { ref: `A${HEAD + 1}:${col(cols.length - 1)}${last}` };
  return [1, HEAD + 1, ...(tot ? [totRow + 1] : [])];
}

/** Title, subtitle, a bold frozen header row with filter, the rows with proper number formats, and a SUM totals row. */
export async function specToXlsx(spec: ExportSpec): Promise<Uint8Array> {
  const [XLSX, { unzipSync, zipSync, strFromU8, strToU8 }] = await Promise.all([import('xlsx'), import('fflate')]);
  const wb = XLSX.utils.book_new();
  const bold = [spec, ...(spec.more || [])].map((x) => addSpecSheet(XLSX, wb, x));
  const raw = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as Uint8Array;

  // SheetJS (community) writes neither bold nor frozen panes: patch the two xml parts
  const z = unzipSync(new Uint8Array(raw));
  let styles = strFromU8(z['xl/styles.xml']);
  styles = styles.replace(/<fonts count="(\d+)"([^>]*)>([\s\S]*?)<\/fonts>/, (_m, n, attr, body) => `<fonts count="${+n + 1}"${attr}>${body}<font><b/><sz val="12"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font></fonts>`);
  const boldFont = Number(styles.match(/<fonts count="(\d+)"/)![1]) - 1;
  const xfBlock = styles.match(/<cellXfs count="(\d+)">([\s\S]*?)<\/cellXfs>/)!;
  const xfs = xfBlock[2].match(/<xf [^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g) || [];
  const extra: string[] = [], map = new Map<number, number>();
  const boldOf = (s: number) => { if (!map.has(s)) { map.set(s, xfs.length + extra.length); extra.push((xfs[s] || xfs[0] || "<xf />").replace(/fontId="\d+"/, `fontId="${boldFont}"`).replace(/<xf /, '<xf applyFont="1" ')); } return map.get(s)!; };
  bold.forEach((rowsOf, i) => {
    const sheetKey = `xl/worksheets/sheet${i + 1}.xml`, boldRows = new Set(rowsOf);
    let sheet = strFromU8(z[sheetKey]);
    sheet = sheet.replace(/<c r="([A-Z]+)(\d+)"( s="(\d+)")?/g, (m, c, r, _s, s) => (boldRows.has(+r) ? `<c r="${c}${r}" s="${boldOf(s ? +s : 0)}"` : m));
    sheet = sheet.replace(/<sheetViews>[\s\S]*?<\/sheetViews>|<sheetViews\/>/, `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${HEAD + 1}" topLeftCell="A${HEAD + 2}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A${HEAD + 2}" sqref="A${HEAD + 2}"/></sheetView></sheetViews>`);
    z[sheetKey] = strToU8(sheet);
  });
  // the cell styles are complete only after every sheet was patched
  styles = styles.replace(xfBlock[0], `<cellXfs count="${xfs.length + extra.length}">${xfBlock[2]}${extra.join('')}</cellXfs>`);
  z['xl/styles.xml'] = strToU8(styles);
  return zipSync(z);
}

/** ---- PDF ---- */

/** A4, landscape when there are more than 6 columns: title, subtitle, date, the table (numbers right-aligned), a totals row, page numbers. */
export async function specToPdf(spec: ExportSpec): Promise<Uint8Array> {
  const { jsPDF, autoTable } = await loadPdfLibs();
  const { columns: cols } = spec, land = cols.length > 6;
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: land ? 'landscape' : 'portrait' });
  const M = 10, W = doc.internal.pageSize.getWidth();
  doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.text(pdfText(spec.title), M, M + 4);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(90);
  if (spec.subtitle) doc.text(pdfText(spec.subtitle), M, M + 9);
  doc.text(`Generated ${fmtDate(today())} by FinPlan · ${spec.rows.length} row${spec.rows.length === 1 ? '' : 's'}`, W - M, M + 4, { align: 'right' });
  doc.setTextColor(0);
  const tot = totalsOf(spec), fs = cols.length > 10 ? 6 : cols.length > 7 ? 6.8 : 8;
  const txt = (r: Record<string, Cell>) => cols.map((c) => pdfText(cellText(c, r[c.key])));
  autoTable(doc, {
    startY: M + (spec.subtitle ? 12 : 8), margin: { left: M, right: M, bottom: 12 }, showHead: 'everyPage', showFoot: 'lastPage',
    head: [cols.map((c) => pdfText(c.label))], body: spec.rows.map(txt), foot: tot ? [txt(tot)] : undefined,
    styles: { fontSize: fs, cellPadding: 1.2, overflow: 'linebreak' }, headStyles: { fillColor: [15, 118, 110], fontSize: fs }, footStyles: { fillColor: [235, 235, 235], textColor: 0, fontStyle: 'bold' },
    columnStyles: Object.fromEntries(cols.map((c, i) => [i, NUMERIC(c.type) ? { halign: 'right' as const } : {}])),
    didParseCell: (h: any) => { const c = cols[h.column.index]; if (c && NUMERIC(c.type) && h.section !== 'body') h.cell.styles.halign = 'right'; },
  });
  pdfFooters(doc, spec.title);
  return new Uint8Array(doc.output('arraybuffer'));
}

/** The two files of one table, and a way to save either. */
export function exportRows(spec: ExportSpec) {
  return { spec, toXlsx: () => specToXlsx(spec), toPdf: () => specToPdf(spec), filename: spec.filename };
}
/** Make the file and save it; returns its name. */
export async function downloadRows(spec: ExportSpec, kind: FileKind) {
  const e = exportRows(spec), name = `${spec.filename}.${kind}`;
  await saveFile(name, kind === 'xlsx' ? await e.toXlsx() : await e.toPdf(), kind);
  return name;
}
