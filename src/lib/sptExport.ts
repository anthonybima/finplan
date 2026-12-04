/** Excel and PDF files of the SPT Tahunan draft (lib/spt.ts). The libraries are loaded only when a file is made. */
import { downloadText } from './holdings';
import { money, today } from './format';
import { DISCLAIMER, PTKP_STATUS, WATERMARK, sptFileName, type SptResult } from './spt';

type Cell = string | number;
/** One lampiran: shared by the Excel and PDF files. `widths` in mm for A4 portrait (sum ≤ 190); `nums` = money columns. */
interface Table { sheet: string; title: string; head: string[]; body: Cell[][]; total?: Cell[]; widths: number[]; nums: number[] }

const BLANK = 3; // empty template rows
const blanks = (n: number, cols: number): Cell[][] => Array.from({ length: BLANK }, (_, i) => [i + 1, ...Array(cols - 1).fill('')]);
const nz = (n: number): Cell => n || '';

export function sptTables(r: SptResult): Table[] {
  const y = r.year;
  const A: Table = {
    sheet: 'L-1 A Harta', title: `L-1 A — Daftar Harta pada 31 Desember ${y}`,
    head: ['No', 'Kode Harta (Coretax)', 'Kode (lama)', 'Kategori', 'Nama harta', 'Tahun perolehan', 'Nilai perolehan (Rp)', `Nilai per 31 Des ${y} (Rp)`, 'Keterangan'],
    body: r.harta.map((h, i) => [i + 1, h.kode, h.kodeLegacy, h.kategori, h.nama, h.tahunPerolehan, nz(h.nilaiPerolehan), h.nilaiSaatIni, h.keterangan]),
    total: ['', '', '', '', 'Jumlah harta', '', '', r.totals.harta, ''], widths: [7, 14, 11, 24, 38, 13, 21, 24, 38], nums: [6, 7],
  };
  const B: Table = {
    sheet: 'L-1 B Utang', title: `L-1 B — Daftar Utang pada 31 Desember ${y}`,
    head: ['No', 'Kode Utang (Coretax)', 'Deskripsi utang', 'Nama pemberi utang', 'Tahun peminjaman', `Saldo per 31 Des ${y} (Rp)`, 'Keterangan'],
    body: r.utang.map((u, i) => [i + 1, u.kode, u.deskripsi, u.pemberiUtang, u.tahun, u.saldo, u.keterangan]),
    total: ['', '', 'Jumlah utang', '', '', r.totals.utang, ''], widths: [7, 17, 46, 34, 17, 26, 43], nums: [5],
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
    sheet: 'L-1 E Bukti Potong', title: `L-1 E — Bukti Pemotongan / Pemungutan PPh, ${y} (isi dari bukti potong)`,
    head: ['No', 'Nama pemotong / pemungut', 'NPWP pemotong', 'Nomor bukti potong', 'Tanggal', 'Jenis penghasilan', 'PPh dipotong (Rp)'],
    body: blanks(BLANK, 7), total: ['', 'Jumlah', '', '', '', '', ''], widths: [10, 48, 32, 34, 20, 26, 20], nums: [6],
  };
  return [A, B, C, D, E];
}

/** Identity and summary lines of the "Induk" sheet / the PDF header block. */
export function sptInduk(r: SptResult): [string, Cell][] {
  const t = r.taxpayer;
  return [
    ['Tahun pajak', String(r.year)], ['Pemilik akun', r.owner === 'all' ? 'Semua pemilik' : r.owner],
    ['Nama wajib pajak', t.name || ''], ['NIK', t.nik || ''], ['NPWP', t.npwp || ''], ['Alamat', t.address || ''],
    ['Status PTKP', t.status ? PTKP_STATUS[t.status] : ''], ['Jumlah tanggungan', String(r.tanggungan.length)],
  ];
}
const summary = (r: SptResult): [string, number][] => [['Jumlah harta', r.totals.harta], ['Jumlah utang', r.totals.utang], ['Harta bersih (harta - utang)', r.totals.hartaBersih], ['Penghasilan neto dari pekerjaan', r.totals.penghasilan]];
const stamp = () => `Dibuat ${today()} oleh FinPlan`;

/* ---------------------------------------------------------------- Excel */

export async function sptWorkbook(r: SptResult): Promise<Uint8Array> {
  const XLSX = await import('xlsx');
  const RP = '#,##0';
  const wb = XLSX.utils.book_new();
  /** rows → sheet with column widths; `rupiah` columns (all when omitted) get the rupiah number format */
  const add = (name: string, aoa: Cell[][], widths: number[], rupiah?: number[]) => {
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = widths.map((wch) => ({ wch }));
    for (const [k, c] of Object.entries(ws)) {
      if (k[0] === '!' || typeof (c as any).v !== 'number') continue;
      if (!rupiah || rupiah.includes(XLSX.utils.decode_cell(k).c)) (c as any).z = RP;
    }
    XLSX.utils.book_append_sheet(wb, ws, name);
    return ws;
  };
  add('Induk', [
    [DISCLAIMER], [`SPT TAHUNAN PPh ORANG PRIBADI — TAHUN PAJAK ${r.year}`], [stamp()], [],
    ['IDENTITAS'], ...sptInduk(r), [],
    ['RINGKASAN (per 31 Desember)'], ...summary(r), [],
    ['Catatan'], ...[...r.warnings, 'Kode harta selain 102/403/502 dan utang 101 perlu dicek di dropdown Coretax.'].map((w) => [w]),
  ], [34, 60]);
  for (const t of sptTables(r)) {
    const aoa: Cell[][] = [[DISCLAIMER], [t.title], [], t.head, ...t.body];
    if (t.total) aoa.push(t.total);
    const ws = add(t.sheet, aoa, t.widths.map((w) => Math.round(w * 0.9)), t.nums);
    const last = aoa.length - 1;
    for (const c of t.nums) { // the total row is a SUM formula over the rows above it
      const tot = t.total && ws[XLSX.utils.encode_cell({ r: last, c })];
      if (tot && typeof tot.v === 'number') tot.f = `SUM(${XLSX.utils.encode_cell({ r: 4, c })}:${XLSX.utils.encode_cell({ r: last - 1, c })})`;
    }
  }
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as Uint8Array;
}

/* ---------------------------------------------------------------- PDF */

const rp = (v: Cell) => (typeof v === 'number' ? money(v).replace(/\u00a0/g, ' ') : String(v));
const plain = (row: Cell[], nums: number[]) => row.map((v, i) => (nums.includes(i) ? rp(v) : String(v)));

export async function sptPdf(r: SptResult): Promise<Uint8Array> {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
  const W = 210, H = 297, M = 10;
  let y = M + 4;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.text(`SPT TAHUNAN PPh ORANG PRIBADI — TAHUN PAJAK ${r.year}`, M, y);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(180, 40, 40); doc.text(DISCLAIMER, M, (y += 5)); doc.setTextColor(0);
  y += 3;
  autoTable(doc, { startY: y, body: sptInduk(r).map(([k, v]) => [k, String(v)]), theme: 'plain', styles: { fontSize: 8, cellPadding: 0.6 }, columnStyles: { 0: { cellWidth: 38, fontStyle: 'bold' } }, margin: { left: M, right: M } });
  const sums = summary(r);
  autoTable(doc, { startY: (doc as any).lastAutoTable.finalY + 2, body: sums.map(([k, v]) => [k, rp(v)]), theme: 'plain', styles: { fontSize: 8, cellPadding: 0.6 }, columnStyles: { 0: { cellWidth: 60, fontStyle: 'bold' }, 1: { halign: 'right', cellWidth: 40 } }, margin: { left: M, right: M } });
  for (const t of sptTables(r)) {
    const startY = (doc as any).lastAutoTable.finalY + 6;
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5);
    if (startY > H - 40) doc.addPage();
    const ty = startY > H - 40 ? M + 4 : startY;
    doc.text(t.title, M, ty);
    const right = Object.fromEntries(t.nums.map((i) => [i, { halign: 'right' as const }]));
    autoTable(doc, {
      startY: ty + 2, head: [t.head], margin: { left: M, right: M }, showHead: 'everyPage',
      body: t.body.map((row) => plain(row, t.nums)), foot: t.total ? [plain(t.total, t.nums)] : undefined,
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

/** Make the file and save it (Blob + link on the website, the viewer's downloads in the single-file build: holdings.downloadText). */
export async function downloadSpt(r: SptResult, kind: 'xlsx' | 'pdf') {
  const name = sptFileName(r, kind);
  await downloadText(name, kind === 'xlsx' ? await sptWorkbook(r) : await sptPdf(r), kind === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf');
  return name;
}
