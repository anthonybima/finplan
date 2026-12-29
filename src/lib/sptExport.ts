/** Excel and PDF files of the SPT Tahunan draft (lib/spt.ts). The libraries are loaded only when a file is made. */
import { addAoaSheet, loadPdfLibs, pdfText, saveFile } from './tableExport';
import { money, today } from './format';
import { DISCLAIMER, PTKP_STATUS, WATERMARK, sptFileName, valasText, type FxInfo, type SptResult } from './spt';
import { fmtRate } from './fx';
import { ptkpLabel } from './sptTax';

type Cell = string | number;
/** One lampiran: shared by the Excel and PDF files. `widths` in mm for A4 portrait (sum ≤ 190); `nums` = money columns. */
interface Table { sheet: string; title: string; head: string[]; body: Cell[][]; total?: Cell[]; sub?: Cell[][] /* rows under the total: per currency, then their total */; widths: number[]; nums: number[]; decimals?: number[] /* valas and rate columns, #,##0.00 */ }

const BLANK = 3; // empty template rows
const blanks = (n: number, cols: number): Cell[][] => Array.from({ length: BLANK }, (_, i) => [i + 1, ...Array(cols - 1).fill('')]);
const nz = (n: number): Cell => n || '';
/** PDF column: "USD 2.100,00 @ 18.420" (+ the cost rate), "IDR" for rupiah. */
const valasCell = (x: FxInfo) => [valasText(x) || 'IDR', x.rateCost ? `perolehan @ ${fmtRate(x.rateCost)}` : ''].filter(Boolean).join('\n');

/** `compact` (PDF): currency, units and rates in one column so the table still fits A4. */

export function sptTables(r: SptResult, compact = false): Table[] {
  const y = r.year;
  // "Harta valas": one line per currency and their total, in the two rupiah columns
  const valas = r.valas.filter((v) => v.pos === 'Harta');
  const valasRow = (label: string, ccy: string, units: Cell, cost: number, end: number): Cell[] => ['', '', '', '', label, '', ...(compact ? [ccy] : [ccy, units, '', '']), '', cost, end, ''];
  const A: Table = {
    sheet: 'L-1 A Harta', title: `L-1 A — Daftar Harta pada 31 Desember ${y}`,
    head: ['No', 'Kode Harta (Coretax)', 'Kode (lama)', 'Kategori', 'Nama harta', 'Nomor rekening', ...(compact ? ['Valas @ kurs'] : ['Mata uang', 'Jumlah valas', 'Kurs perolehan (Rp)', 'Kurs 31 Des (Rp)']), 'Tahun perolehan', 'Nilai perolehan (Rp)', `Nilai per 31 Des ${y} (Rp)`, 'Keterangan'],
    body: r.harta.map((h, i) => [i + 1, h.kode, h.kodeLegacy, h.kategori, h.nama, h.noRekening || '', ...(compact ? [valasCell(h)] : [h.currency || 'IDR', h.fxAmount ?? '', h.rateCost ?? '', h.rateYearEnd ?? '']), h.tahunPerolehan, nz(h.nilaiPerolehan), h.nilaiSaatIni, h.keterangan]),
    total: ['', '', '', '', 'Jumlah harta', '', ...(compact ? [''] : ['', '', '', '']), '', r.totals.hartaPerolehan, r.totals.harta, ''],
    ...(valas.length ? { sub: [...valas.map((v) => valasRow(`Harta valas ${v.currency}`, v.currency, v.units || '', v.perolehanIdr, v.nilai31Idr)),
      valasRow('Total harta valas', '', '', valas.reduce((t, v) => t + v.perolehanIdr, 0), valas.reduce((t, v) => t + v.nilai31Idr, 0))] } : {}),
    ...(compact ? { widths: [7, 13, 9, 16, 26, 20, 23, 13, 19, 22, 22], nums: [8, 9] } : { widths: [7, 13, 10, 20, 32, 22, 12, 17, 18, 18, 12, 19, 22, 33], nums: [11, 12], decimals: [7, 8, 9] }),
  };
  const B: Table = {
    sheet: 'L-1 B Utang', title: `L-1 B — Daftar Utang pada 31 Desember ${y}`,
    head: ['No', 'Kode Utang (Coretax)', 'Deskripsi utang', 'Nama pemberi utang', ...(compact ? ['Valas @ kurs'] : ['Mata uang', 'Jumlah valas', 'Kurs 31 Des (Rp)']), 'Tahun peminjaman', 'Jumlah awal / pokok (Rp)', `Saldo per 31 Des ${y} (Rp)`, 'Keterangan'],
    body: r.utang.map((u, i) => [i + 1, u.kode, u.deskripsi, u.pemberiUtang, ...(compact ? [valasCell(u)] : [u.currency || 'IDR', u.fxAmount ?? '', u.rateYearEnd ?? '']), u.tahun, u.jumlahAwal, u.saldo, u.keterangan]),
    total: ['', '', 'Jumlah utang', '', ...(compact ? [''] : ['', '', '']), '', r.totals.utangPerolehan, r.totals.utang, ''],
    ...(compact ? { widths: [7, 13, 32, 26, 24, 14, 24, 24, 26], nums: [6, 7] } : { widths: [7, 17, 46, 34, 12, 17, 18, 17, 24, 24, 43], nums: [8, 9], decimals: [5, 6] }),
  };
  const C: Table = {
    sheet: 'L-1 C Tanggungan', title: 'L-1 C — Daftar Anggota Keluarga yang Menjadi Tanggungan',
    head: ['No', 'Nama', 'NIK', 'Hubungan keluarga', 'Pekerjaan'],
    body: r.tanggungan.length ? r.tanggungan.map((t, i) => [i + 1, t.nama, t.nik, t.hubungan, t.pekerjaan]) : blanks(BLANK, 5),
    widths: [10, 60, 45, 40, 35], nums: [],
  };
  const D: Table = {
    sheet: 'L-1 D Penghasilan', title: `L-1 D — Penghasilan Neto dari Pekerjaan, ${y}`,
    head: ['No', 'Keterangan', 'Jumlah (Rp)'],
    body: r.penghasilan.rows.length ? r.penghasilan.rows.map((p, i) => [i + 1, p.keterangan, p.jumlah]) : blanks(BLANK, 3),
    total: ['', 'Jumlah', r.penghasilan.total || ''], widths: [10, 120, 60], nums: [2],
  };
  const E: Table = {
    sheet: 'L-1 E Bukti Potong', title: `L-1 E — Bukti Pemotongan / Pemungutan PPh, ${y}`,
    head: ['No', 'Nama pemotong / pemungut', 'Nomor bukti potong', 'Tanggal', 'Jenis penghasilan', 'Sifat', 'Bruto (Rp)', 'PPh dipotong (Rp)'],
    body: r.bukti.length ? r.bukti.map((b, i) => [i + 1, b.pemotong, b.nomor || '', b.tanggal || '', b.jenis || '', b.final ? 'Final' : 'Kredit pajak', nz(b.bruto || 0), b.pph]) : blanks(BLANK, 8),
    total: ['', 'Jumlah', '', '', '', '', '', nz(r.bukti.reduce((t, b) => t + (b.pph || 0), 0))], widths: [8, 42, 32, 20, 28, 20, 20, 20], nums: [6, 7],
  };
  const F: Table = {
    sheet: 'L-2 PPh Final', title: `L-2 — Penghasilan yang Dikenakan PPh Final, ${y} (ESTIMASI)`,
    head: ['No', 'Jenis penghasilan', 'Sumber', 'Dasar pengenaan (Rp, estimasi)', 'Tarif', 'PPh final (Rp, estimasi)'],
    body: r.final.map((f, i) => [i + 1, f.jenis, f.sumber, f.dasar, `${f.tarif * 100}%`, f.pph]),
    total: ['', 'Jumlah', '', r.final.reduce((t, f) => t + f.dasar, 0), '', r.final.reduce((t, f) => t + f.pph, 0)], widths: [8, 44, 64, 32, 12, 30], nums: [3, 5],
  };
  const G: Table = {
    sheet: 'Ringkasan Keluarga', title: `Ringkasan per pemilik, ${y} (bukan satu SPT)`,
    head: ['Pemilik', 'PTKP', 'Harta (Rp)', 'Utang (Rp)', 'Harta bersih (Rp)', 'Penghasilan neto (Rp)', 'PPh terutang (Rp)', 'PPh final estimasi (Rp)'],
    body: r.family.map((m) => [m.owner, m.status, m.harta, m.utang, m.hartaBersih, m.neto, m.terutang, m.pphFinal]),
    widths: [34, 14, 26, 24, 26, 24, 20, 22], nums: [2, 3, 4, 5, 6, 7],
  };
  return [A, B, C, D, E, ...(r.final.length ? [F] : []), ...(r.family.length ? [G] : [])];
}

/** Identity and summary lines of the "Induk" sheet / the PDF header block. */
export function sptInduk(r: SptResult): [string, Cell][] {
  const t = r.taxpayer;
  return [
    ['Tahun pajak', String(r.year)], ['Pemilik akun', r.owner === 'all' ? 'Semua pemilik' : r.owner],
    ['Nama wajib pajak', t.name || ''], ['NIK', t.nik || ''], ['NPWP', t.npwp || ''], ['Alamat', t.address || ''],
    ['Status PTKP', r.tax ? `${ptkpLabel(r.tax.status, r.tax.dependents)} — ${PTKP_STATUS[r.tax.status]}` : ''], ['Jumlah tanggungan', String(r.tax ? r.tax.dependents : r.tanggungan.length)],
  ];
}
/** Induk figures: the tax calculation (one taxpayer only) and the balance sheet. */
export function summary(r: SptResult): [string, number][] {
  const t = r.tax;
  return [
    ...(t ? [['Penghasilan neto setahun', t.neto], ['PTKP', t.ptkp], ['Penghasilan kena pajak (dibulatkan ke ribuan)', t.pkp], ['PPh terutang (Pasal 17)', t.terutang],
      ['Kredit pajak (bukti potong)', t.kredit], [t.kurangLebih < 0 ? 'PPh lebih bayar' : 'PPh kurang bayar', Math.abs(t.kurangLebih)]] as [string, number][] : [['Penghasilan neto dari pekerjaan', r.totals.penghasilan] as [string, number]]),
    ['Total harta (nilai perolehan)', r.totals.hartaPerolehan], ['Total harta (31 Des)', r.totals.harta], ['Jumlah utang', r.totals.utang], ['Harta bersih (harta - utang)', r.totals.hartaBersih],
  ];
}
const stamp = () => `Dibuat ${today()} oleh FinPlan`;

/* ---------------------------------------------------------------- Excel */

export async function sptWorkbook(r: SptResult): Promise<Uint8Array> {
  const XLSX = await import('xlsx');
  const RP = '#,##0', DEC = '#,##0.00';
  const wb = XLSX.utils.book_new();
  /** rows → sheet with column widths; `rupiah` columns (all when omitted) get the rupiah number format */
  const add = (name: string, aoa: Cell[][], widths: number[], rupiah?: number[]) => addAoaSheet(XLSX, wb, name, aoa, widths, RP, rupiah); // rupiah columns (all when omitted) get the number format
  add('Induk', [
    [DISCLAIMER], [`SPT TAHUNAN PPh ORANG PRIBADI — TAHUN PAJAK ${r.year}`], [stamp()], [],
    ['IDENTITAS'], ...sptInduk(r), [],
    ['RINGKASAN (perkiraan)'], ...summary(r), [],
    ['Catatan'], ...[...r.warnings, 'Kode harta selain 102/403/502 dan utang 101 perlu dicek di dropdown Coretax.'].map((w) => [w]),
  ], [34, 60]);
  for (const t of sptTables(r)) {
    const aoa: Cell[][] = [[DISCLAIMER], [t.title], [], t.head, ...t.body];
    if (t.total) aoa.push(t.total, ...(t.sub || []));
    const ws = add(t.sheet, aoa, t.widths.map((w) => Math.round(w * 0.9)), t.nums);
    const last = aoa.length - 1, totalRow = 4 + t.body.length;
    /** =SUM of rows from..to in column c, written over the cached value */
    const sumOver = (row: number, c: number, from: number, to: number) => {
      const cell = ws[XLSX.utils.encode_cell({ r: row, c })];
      if (cell && typeof cell.v === 'number') cell.f = `SUM(${XLSX.utils.encode_cell({ r: from, c })}:${XLSX.utils.encode_cell({ r: to, c })})`;
    };
    for (const c of t.nums) {
      if (t.total) sumOver(totalRow, c, 4, totalRow - 1); // the total row sums the rows above it
      if (t.sub) sumOver(last, c, totalRow + 1, last - 1); // the foreign total sums the currency lines
    }
    for (const c of t.decimals || []) for (let row = 4; row <= last; row++) {
      const cell = ws[XLSX.utils.encode_cell({ r: row, c })];
      if (cell && typeof cell.v === 'number') cell.z = DEC;
    }
  }
  if (r.valas.length) {
    const ws = addAoaSheet(XLSX, wb, 'Kurs', [
      [DISCLAIMER], [`Kurs yang dipakai — 31 Desember ${r.year}`], [], ['Mata uang', 'Posisi', 'Jumlah valas', 'Kurs 31 Des (Rp)', 'Kurs perolehan (Rp)', 'Nilai perolehan (Rp)', 'Nilai 31 Des (Rp)', 'Sumber'],
      ...r.valas.map((x) => [x.currency, x.pos, x.units || '', x.rate || '', x.avg || '', x.perolehanIdr, x.nilai31Idr, x.source]),
    ], [12, 10, 18, 18, 22, 22, 22, 44], DEC);
    r.valas.forEach((_, i) => { for (const c of [5, 6]) ws[XLSX.utils.encode_cell({ r: 4 + i, c })].z = RP; });
  }
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as Uint8Array;
}

/* ---------------------------------------------------------------- PDF */

const rp = (v: Cell) => pdfText(typeof v === 'number' ? money(v) : String(v));
const plain = (row: Cell[], nums: number[]) => row.map((v, i) => (nums.includes(i) ? rp(v) : String(v).split('\n').map(pdfText).join('\n')));

export async function sptPdf(r: SptResult): Promise<Uint8Array> {
  const { jsPDF, autoTable } = await loadPdfLibs();
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
  const W = 210, H = 297, M = 10;
  let y = M + 4;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.text(`SPT TAHUNAN PPh ORANG PRIBADI — TAHUN PAJAK ${r.year}`, M, y);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(180, 40, 40); doc.text(DISCLAIMER, M, (y += 5)); doc.setTextColor(0);
  y += 3;
  autoTable(doc, { startY: y, body: sptInduk(r).map(([k, v]) => [k, pdfText(String(v))]), theme: 'plain', styles: { fontSize: 8, cellPadding: 0.6 }, columnStyles: { 0: { cellWidth: 38, fontStyle: 'bold' } }, margin: { left: M, right: M } });
  const sums = summary(r);
  autoTable(doc, { startY: (doc as any).lastAutoTable.finalY + 2, body: sums.map(([k, v]) => [k, rp(v)]), theme: 'plain', tableWidth: 'wrap', styles: { fontSize: 8, cellPadding: 0.6 }, columnStyles: { 0: { cellWidth: 60, fontStyle: 'bold' }, 1: { halign: 'right', cellWidth: 40 } }, margin: { left: M, right: M } });
  for (const t of sptTables(r, true)) {
    const startY = (doc as any).lastAutoTable.finalY + 6;
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5);
    if (startY > H - 40) doc.addPage();
    const ty = startY > H - 40 ? M + 4 : startY;
    doc.text(t.title, M, ty);
    const right = Object.fromEntries(t.nums.map((i) => [i, { halign: 'right' as const }]));
    autoTable(doc, {
      startY: ty + 2, head: [t.head], margin: { left: M, right: M }, showHead: 'everyPage',
      body: t.body.map((row) => plain(row, t.nums)), foot: t.total ? [t.total, ...(t.sub || [])].map((row) => plain(row, t.nums)) : undefined, showFoot: 'lastPage',
      styles: { fontSize: 6.5, cellPadding: 1, overflow: 'linebreak' }, headStyles: { fillColor: [15, 118, 110], fontSize: 6.5 }, footStyles: { fillColor: [235, 235, 235], textColor: 0, fontStyle: 'bold' },
      columnStyles: Object.fromEntries(t.widths.map((w, i) => [i, { cellWidth: w, ...(right[i] || {}) }])),
    });
  }
  // watermark + footer on every page
  const n = doc.getNumberOfPages(), at = today();
  for (let p = 1; p <= n; p++) {
    doc.setPage(p);
    doc.saveGraphicsState(); doc.setGState(new (doc as any).GState({ opacity: 0.1 }));
    doc.setFont('helvetica', 'bold'); doc.setFontSize(64); doc.setTextColor(120);
    doc.text(WATERMARK, W / 2, H / 2, { angle: 45, align: 'center' });
    doc.restoreGraphicsState();
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(100);
    doc.text(`${DISCLAIMER}  |  Dibuat ${at}`, M, H - 6);
    doc.text(`Halaman ${p} / ${n}`, W - M, H - 6, { align: 'right' });
  }
  return new Uint8Array(doc.output('arraybuffer'));
}

/** Make the file and save it (lib/tableExport.saveFile). */
export async function downloadSpt(r: SptResult, kind: 'xlsx' | 'pdf') {
  const name = sptFileName(r, kind);
  await saveFile(name, kind === 'xlsx' ? await sptWorkbook(r) : await sptPdf(r), kind);
  return name;
}
