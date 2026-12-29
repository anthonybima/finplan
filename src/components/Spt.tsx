import { useMemo, useState } from 'react';
import { ExportMenu } from './SelectionBar';
import { sptSpec } from '../lib/tableSpecs';
import { ArrowRight, Copy, Download, FileSpreadsheet, FileText, Plus, RotateCcw, Trash2, Upload } from 'lucide-react';
import type { Account, AppData, PtkpStatus, SptBukti, SptInput, SptPrev, SptPrevRow, Taxpayer } from '../lib/types';
import type { ViewProps } from '../App';
import { Card, Field, MoneyInput, toast } from './ui';
import { money } from '../lib/format';
import { mainOwner, ownerList } from '../lib/portfolios';
import { PTKP_STATUS, buildSpt, defaultTaxYear, sptCodeOf, sptKey, valasText, DISCLAIMER, type Basis, type FxInfo, type SptResult } from '../lib/spt';
import { ptkpLabel, projectSpt } from '../lib/sptTax';
import { carryCost, emptyPrev, normalisePrev, parsePrevSpt, prevPrompt } from '../lib/sptPrev';
import { askVision, availableEngines } from '../lib/smartScan';
import { PdfPasswordError, pdfText } from '../lib/pdfText';
import { maskNumbers } from '../lib/estatement';
import { CODE_NOTE, codeLabel, codesFor, findCode, withSptInclude } from '../lib/sptCodes';
import { downloadSpt } from '../lib/sptExport';

/** Code picker: "Otomatis" (guessed from the account) or one code from the table. Used here and in the account form. */
export function SptCodeSelect({ account, onChange }: { account: Account; onChange: (code?: string) => void }) {
  const auto = sptCodeOf({ ...account, sptCode: undefined });
  const autoC = findCode(auto.code, auto.debt);
  return (
    <select className="input" style={{ maxWidth: 200 }} aria-label="Kode SPT" value={account.sptCode ?? ''} onChange={(e) => onChange(e.target.value || undefined)}>
      <option value="">Otomatis{autoC ? ` (${codeLabel(autoC)})` : ''}</option>
      {codesFor(account.kind === 'debt').map((c) => <option key={c.code} value={c.code}>{codeLabel(c)}</option>)}
    </select>
  );
}

const REL = ['Istri', 'Suami', 'Anak kandung', 'Anak angkat', 'Orang tua', 'Mertua', 'Saudara kandung'];
const tabular = { whiteSpace: 'nowrap' as const };

/** SPT Tahunan PPh Orang Pribadi: a draft of lampiran harta, utang and tanggungan, downloadable as Excel and PDF. */
export function SptCard({ data, update }: { data: AppData; update: ViewProps['update'] }) {
  const s = data.settings, tp = s.taxpayer || {};
  const now = new Date().getFullYear(), last = defaultTaxYear();
  const [year, setYear] = useState(last);
  const [owner, setOwner] = useState('all');
  const [busy, setBusy] = useState<'xlsx' | 'pdf' | null>(null);
  const owners = useMemo(() => ownerList(data), [data]);
  const r = useMemo(() => buildSpt(data, year, owner), [data, year, owner]);

  const setTp = (p: Partial<Taxpayer>) => update((d) => ({ ...d, settings: { ...d.settings, taxpayer: { ...d.settings.taxpayer, ...p } } }));
  const setAcc = (id: string, p: Partial<Account>) => update((d) => ({ ...d, accounts: d.accounts.map((a) => (a.id === id ? { ...a, ...p } : a)) }));
  const setSpt = (id: string, include: boolean) => update((d) => ({ ...d, accounts: d.accounts.map((a) => (a.id === id ? withSptInclude(a, include) : a)) }));
  const lapor = (a: Account, include: boolean, text: string) => <label className="small"><input type="checkbox" checked={include} aria-label={`Lapor di SPT: ${a.name}`} onChange={(e) => setSpt(a.id, e.target.checked)} /> {text}</label>;
  /** the value on 31 Dec for one account (0 / empty = use the current balance again) */
  const setYearEnd = (id: string, v?: number) => update((d) => {
    const all = { ...(d.settings.sptYearEnd || {}) }, yr = { ...(all[String(year)] || {}) };
    if (v) yr[id] = v; else delete yr[id];
    return { ...d, settings: { ...d.settings, sptYearEnd: { ...all, [String(year)]: yr } } };
  });
  const deps = tp.dependents || [];
  const setDep = (i: number, p: Partial<NonNullable<Taxpayer['dependents']>[number]>) => setTp({ dependents: deps.map((x, k) => (k === i ? { ...x, ...p } : x)) });
  const byId = new Map(data.accounts.map((a) => [a.id, a]));
  const key = sptKey(s, year, owner), isMain = key === String(year), input = s.sptInputs?.[key] || {};
  /** change what is typed for one year (key: year, or year|owner) */
  const setInputAt = (k: string, fn: (i: SptInput) => SptInput) => update((d) => ({ ...d, settings: { ...d.settings, sptInputs: { ...d.settings.sptInputs, [k]: fn(d.settings.sptInputs?.[k] || {}) } } }));
  const setInput = (p: Partial<SptInput>) => setInputAt(key, (i) => ({ ...i, ...p }));
  /** nilai perolehan is stored per account under the year, whoever owns it */
  const setCost = (id: string, nilai: number, tahun: string) => setInputAt(String(year), (i) => {
    const cost = { ...i.cost };
    if (nilai) cost[id] = { nilai, ...(tahun ? { tahun } : {}) }; else delete cost[id];
    return { ...i, cost };
  });
  const make = async (kind: 'xlsx' | 'pdf') => { setBusy(kind); try { toast(`${await downloadSpt(r, kind)} dibuat`); } catch (e: any) { toast(e?.message || 'Gagal membuat file'); } setBusy(null); };

  /** one row of the preview: code, name, owner, year, value on 31 Dec */
  const row = (i: number, accountId: string, kode: string, nama: string, thn: string, nilai: number, basis: Basis, fx: FxInfo, cost?: number) => {
    const a = byId.get(accountId);
    if (!a) return ( // kept from last year's SPT, no account in FinPlan
      <tr key={`${accountId}-${i}`}>
        <td data-l="Kode">{kode}</td><td data-l="Nama">{nama}<div className="small muted">dari SPT tahun lalu</div></td><td data-l="Pemilik">—</td><td data-l="Tahun">{thn || '—'}</td>
        {cost !== undefined && <td data-l="Nilai perolehan" className="r">{cost ? money(cost) : '—'}</td>}
        <td data-l={`Nilai 31 Des ${year}`} className="r">{money(nilai)}</td>
      </tr>
    );
    return (
      <tr key={accountId}>
        <td data-l="Kode" style={{ minWidth: 130 }}><SptCodeSelect account={a} onChange={(sptCode) => setAcc(a.id, { sptCode })} /></td>
        <td data-l="Nama">{nama}<div className="small muted">{kode}</div>{lapor(a, true, 'Lapor')}</td>
        <td data-l="Pemilik"><input className="input" list="spt-owners" aria-label={`Pemilik ${nama}`} style={{ width: 90 }} placeholder={mainOwner(s)} value={a.owner ?? ''} onChange={(e) => setAcc(a.id, { owner: e.target.value || undefined })} /></td>
        <td data-l="Tahun" style={tabular}>{thn || <span className="pill warn">kosong</span>}</td>
        {cost !== undefined && <td data-l="Nilai perolehan" style={{ minWidth: 120 }}><MoneyInput value={cost} onChange={(n) => setCost(a.id, n, thn)} /></td>}
        <td data-l={`Nilai 31 Des ${year}`} style={{ minWidth: 120 }}>
          <div className="row" style={{ gap: 4, alignItems: 'center' }}><MoneyInput value={nilai} onChange={(n) => setYearEnd(a.id, n)} />
            {basis === '31des' && <button className="btn ghost sm icon-only" title="Pakai saldo saat ini" aria-label="Pakai saldo saat ini" onClick={() => setYearEnd(a.id)}><RotateCcw size={13} /></button>}</div>
          {fx.currency && <div className="small muted" data-testid="spt-valas">{valasText(fx, true)}</div>}
          {basis === 'saatIni' && <div className="small muted">saldo saat ini (bukan per 31 Des)</div>}
          {basis === 'riwayat' && <div className="small muted">dari riwayat saldo</div>}
        </td>
      </tr>
    );
  };
  const head = (c1: string, cost = false) => <thead><tr><th>Kode</th><th>{c1}</th><th>Pemilik</th><th>Tahun</th>{cost && <th>Nilai perolehan (Rp)</th>}<th>Nilai 31 Des {year} (Rp)</th></tr></thead>;

  return (
    <Card title={<><FileText size={17} style={{ verticalAlign: -3 }} /> SPT Tahunan PPh Orang Pribadi</>} className="mt">
      <div className="small" role="note" style={{ background: 'var(--warn-soft)', color: 'var(--ink)', borderLeft: '3px solid var(--warn)', padding: '6px 10px', borderRadius: 8 }}><b>{DISCLAIMER}.</b> {CODE_NOTE}</div>
      <datalist id="spt-owners">{owners.map((o) => <option key={o} value={o} />)}</datalist>
      <div className="form mt-s">
        <Field label="Tahun pajak"><select className="input" aria-label="Tahun pajak" value={year} onChange={(e) => setYear(Number(e.target.value))}>
          {[...new Set([now, last, last - 1, year])].sort((a, z) => z - a).map((y) => <option key={y} value={y}>{y}{y === last ? ' (tahun terakhir)' : y >= now ? ' (berjalan)' : ''}</option>)}</select></Field>
        <Field label="Pemilik rekening"><select className="input" aria-label="Pemilik rekening" value={owner} onChange={(e) => setOwner(e.target.value)}>
          <option value="all">Semua pemilik</option>{owners.map((o) => <option key={o} value={o}>{o}{o === mainOwner(s) ? ' (utama)' : ''}</option>)}</select></Field>
      </div>

      <h3 className="mt">Identitas wajib pajak <span className="small muted">(pemilik utama · NIK/NPWP tidak dikirim ke Claude)</span></h3>
      <div className="form">
        <Field label="Nama"><input className="input" autoComplete="off" value={tp.name ?? ''} placeholder={s.name} onChange={(e) => setTp({ name: e.target.value || undefined })} /></Field>
        <Field label="NIK (16 digit)"><input className="input" inputMode="numeric" autoComplete="off" value={tp.nik ?? ''} onChange={(e) => setTp({ nik: e.target.value.replace(/\D/g, '').slice(0, 16) || undefined })} /></Field>
        <Field label="NPWP (15 / 16 digit)"><input className="input" inputMode="numeric" autoComplete="off" value={tp.npwp ?? ''} onChange={(e) => setTp({ npwp: e.target.value.replace(/\D/g, '').slice(0, 16) || undefined })} /></Field>
        <Field label="Alamat" full><input className="input" autoComplete="off" value={tp.address ?? ''} onChange={(e) => setTp({ address: e.target.value || undefined })} /></Field>
      </div>

      <h3 className="mt">Tanggungan (L-1 C)</h3>
      <datalist id="spt-rel">{REL.map((x) => <option key={x} value={x} />)}</datalist>
      {deps.map((x, i) => (
        <div key={i} className="row mt-s" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <input className="input" style={{ flex: '2 1 150px' }} placeholder="Nama" aria-label="Nama tanggungan" value={x.name} onChange={(e) => setDep(i, { name: e.target.value })} />
          <input className="input" style={{ flex: '2 1 150px' }} inputMode="numeric" placeholder="NIK" aria-label="NIK tanggungan" value={x.nik ?? ''} onChange={(e) => setDep(i, { nik: e.target.value.replace(/\D/g, '').slice(0, 16) || undefined })} />
          <input className="input" style={{ flex: '1 1 110px' }} list="spt-rel" placeholder="Hubungan" aria-label="Hubungan" value={x.relation} onChange={(e) => setDep(i, { relation: e.target.value })} />
          <input className="input" style={{ flex: '1 1 110px' }} placeholder="Pekerjaan" aria-label="Pekerjaan" value={x.job ?? ''} onChange={(e) => setDep(i, { job: e.target.value || undefined })} />
          <button className="btn ghost sm icon-only" aria-label="Hapus tanggungan" onClick={() => setTp({ dependents: deps.filter((_, k) => k !== i) })}><Trash2 size={14} /></button>
        </div>))}
      <button className="btn sm mt-s" onClick={() => setTp({ dependents: [...deps, { name: '', relation: '' }] })}><Plus size={14} /> Tambah tanggungan</button>

      <div className="row between mt" style={{ alignItems: 'center' }}><h3 style={{ margin: 0 }}>L-1 A — Harta per 31 Desember {year}</h3><ExportMenu build={() => sptSpec(r, 'harta')} /></div>
      <div className="scroll-x"><table className="table cardify">
        {head('Nama harta', true)}
        <tbody>
          {r.harta.map((h, i) => row(i, h.accountId, `${h.kode} (lama ${h.kodeLegacy}) · ${h.kategori}`, h.nama, h.tahunPerolehan, h.nilaiSaatIni, h.basis, h, h.nilaiPerolehan))}
          {!r.harta.length && <tr><td colSpan={6} className="small muted">Belum ada harta untuk pemilik ini.</td></tr>}
          <tr className="group-row" data-testid="spt-total"><td colSpan={4}><b>Jumlah harta</b></td><td data-l="Nilai perolehan" className="r"><b>{money(r.totals.hartaPerolehan)}</b></td><td data-l={`Nilai 31 Des ${year}`} className="r"><b>{money(r.totals.harta)}</b></td></tr>
          {r.valas.filter((v) => v.pos === 'Harta').map((v) => <tr key={v.currency} className="small" data-testid="spt-valas-total"><td colSpan={4}>Harta valas {v.currency}</td><td data-l="Nilai perolehan" className="r">{money(v.perolehanIdr)}</td><td data-l={`Nilai 31 Des ${year}`} className="r">{money(v.nilai31Idr)}</td></tr>)}
        </tbody>
      </table></div>

      <div className="row between mt" style={{ alignItems: 'center' }}><h3 style={{ margin: 0 }}>L-1 B — Utang per 31 Desember {year}</h3><ExportMenu build={() => sptSpec(r, 'utang')} /></div>
      <div className="scroll-x"><table className="table cardify">
        {head('Utang / pemberi utang')}
        <tbody>
          {r.utang.map((u, i) => row(i, u.accountId, `${u.kode} · ${u.pemberiUtang}`, u.deskripsi, u.tahun, u.saldo, u.basis, u))}
          {!r.utang.length && <tr><td colSpan={5} className="small muted">Tidak ada utang.</td></tr>}
          <tr className="group-row"><td colSpan={4}><b>Jumlah utang</b>{r.utang.length > 0 && <div className="small muted">jumlah awal / pokok {money(r.totals.utangPerolehan)}</div>}</td><td className="r"><b>{money(r.totals.utang)}</b></td></tr>
          <tr className="group-row"><td colSpan={4}><b>Harta bersih (harta − utang)</b></td><td className={`r ${r.totals.hartaBersih < 0 ? 'neg' : ''}`}><b>{money(r.totals.hartaBersih)}</b></td></tr>
        </tbody>
      </table></div>
      {r.totals.perolehanMissing > 0 && <div className="small warn-text mt-xs">{r.totals.perolehanMissing} baris belum punya nilai perolehan: sementara diisi nilai 31 Des — isi nilai sebenarnya di tabel</div>}
      <div className="small muted mt-xs">Rekening bersaldo nol tidak dimasukkan. Nilai perolehan kas = saldonya; harta lain: isi di tabel atau impor SPT tahun lalu.</div>
      {r.excluded.length > 0 && <details className="mt-s" data-testid="spt-excluded"><summary className="small"><b>Tidak dilaporkan ({r.excluded.length})</b></summary>
        {r.excluded.map((a) => <div key={a.id} className="item"><div className="grow">{a.name}<div className="small muted">{a.kind === 'debt' ? 'Utang · ' : ''}{money(a.balance)}</div></div>{lapor(a, false, 'Laporkan')}</div>)}
      </details>}

      {r.final.length > 0 && <>
        <h3 className="mt">L-2 — Penghasilan yang dikenakan PPh final <span className="pill warn">estimasi</span></h3>
        <div className="scroll-x"><table className="table cardify">
          <thead><tr><th>Jenis</th><th>Sumber</th><th>Dasar (Rp)</th><th>Tarif</th><th>PPh final (Rp)</th></tr></thead>
          <tbody>{r.final.map((f) => <tr key={f.accountId}><td data-l="Jenis">{f.jenis}</td><td data-l="Sumber">{f.sumber}</td><td data-l="Dasar" className="r">{money(f.dasar)}</td><td data-l="Tarif">{f.tarif * 100}%</td><td data-l="PPh final" className="r">{money(f.pph)}</td></tr>)}</tbody>
        </table></div>
        <div className="small muted">Dihitung dari rata-rata saldo × bunga/kupon akun. Pakai angka bukti potong bank bila ada.</div>
      </>}

      <Induk r={r} year={year} input={input} prevInput={s.sptInputs?.[sptKey(s, year - 1, owner)]} setInput={setInput}
        setStatus={(status) => { setInput({ status }); if (isMain) setTp({ status }); }} />

      {r.family.length === 0 && <PrevSpt data={data} update={update} r={r} owner={owner} year={year} setYear={setYear} setInputAt={setInputAt} />}

      <Projection data={data} owner={owner} r={r} />

      {r.warnings.length > 0 && <div className="mt"><b className="small">Perlu dicek ({r.warnings.length})</b>
        <ul className="small" style={{ margin: '4px 0 0', paddingLeft: 18 }}>{r.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></div>}

      <div className="row mt" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="btn primary" disabled={!!busy} onClick={() => make('xlsx')}><FileSpreadsheet size={16} /> {busy === 'xlsx' ? 'Membuat…' : 'Unduh Excel'}</button>
        <button className="btn primary" disabled={!!busy} onClick={() => make('pdf')}><Download size={16} /> {busy === 'pdf' ? 'Membuat…' : 'Unduh PDF'}</button>
      </div>
    </Card>
  );
}

const STATUS_OPTIONS = Object.entries(PTKP_STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>);
const Line = ({ label, value, bold }: { label: string; value: string; bold?: boolean }) => <tr><td style={{ whiteSpace: 'normal' }}>{bold ? <b>{label}</b> : label}</td><td className="r">{bold ? <b>{value}</b> : value}</td></tr>;

/** Induk: what you type for the year and the resulting PPh; for several owners, one line per owner. */
function Induk({ r, year, input, prevInput, setInput, setStatus }: { r: SptResult; year: number; input: SptInput; prevInput?: SptInput; setInput: (p: Partial<SptInput>) => void; setStatus: (s?: PtkpStatus) => void }) {
  const t = r.tax;
  if (!t) return (
    <>
      <h3 className="mt">Ringkasan keluarga <span className="small muted">(pilih pemilik untuk SPT masing-masing)</span></h3>
      <div className="scroll-x"><table className="table cardify">
        <thead><tr><th>Pemilik</th><th>PTKP</th><th>Harta bersih</th><th>PPh terutang</th><th>PPh final (estimasi)</th></tr></thead>
        <tbody>{r.family.map((m) => <tr key={m.owner}><td data-l="Pemilik">{m.owner}</td><td data-l="PTKP">{m.status}</td><td data-l="Harta bersih" className="r">{money(m.hartaBersih)}</td><td data-l="PPh terutang" className="r">{money(m.terutang)}</td><td data-l="PPh final" className="r">{money(m.pphFinal)}</td></tr>)}</tbody>
      </table></div>
    </>
  );
  const bukti = input.bukti || [];
  const setB = (i: number, p: Partial<SptBukti>) => setInput({ bukti: bukti.map((b, k) => (k === i ? { ...b, ...p } : b)) });
  /** last year's entries as a starting point: slips keep the payer, not the amounts */
  const copy = () => { const { cost: _c, carry: _k, bukti: b, ...rest } = prevInput!; setInput({ ...rest, bukti: (b || []).map(({ pemotong, jenis, final }) => ({ pemotong, jenis, final, pph: 0 })) }); };
  const amount = (label: string, k: 'bruto' | 'neto' | 'netoLain') => <Field label={label}><MoneyInput value={input[k] || 0} onChange={(n) => setInput({ [k]: n || undefined })} /></Field>;
  return (
    <>
      <div className="row between mt" style={{ alignItems: 'center' }}><h3 style={{ margin: 0 }}>Induk — PPh {year} <span className="pill warn">perkiraan</span></h3>
        {prevInput && <button className="btn sm" onClick={copy}><Copy size={13} /> Salin isian {year - 1}</button>}</div>
      <div className="form mt-s">
        <Field label="Status PTKP"><select className="input" aria-label="Status PTKP" value={input.status ?? r.taxpayer.status ?? ''} onChange={(e) => setStatus((e.target.value || undefined) as PtkpStatus | undefined)}><option value="">—</option>{STATUS_OPTIONS}</select></Field>
        <Field label="Tanggungan per 1 Januari"><select className="input" aria-label="Jumlah tanggungan" value={Math.min(3, t.dependents)} onChange={(e) => setInput({ dependents: Number(e.target.value) })}>{[0, 1, 2, 3].map((n) => <option key={n} value={n}>{n}</option>)}</select></Field>
        {amount('Penghasilan bruto pekerjaan (1 tahun)', 'bruto')}
        {amount('Penghasilan neto pekerjaan (bukti potong A1)', 'neto')}
        {amount('Penghasilan neto lain (tidak final)', 'netoLain')}
      </div>
      <h4 className="mt-s">Bukti potong (L-1 E)</h4>
      {bukti.map((b, i) => (
        <div key={i} className="row mt-s" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <input className="input" style={{ flex: '2 1 150px' }} placeholder="Pemotong" aria-label="Pemotong" value={b.pemotong} onChange={(e) => setB(i, { pemotong: e.target.value })} />
          <input className="input" style={{ flex: '1 1 110px' }} placeholder="Nomor bukti" aria-label="Nomor bukti potong" value={b.nomor ?? ''} onChange={(e) => setB(i, { nomor: e.target.value || undefined })} />
          <input className="input" style={{ flex: '1 1 90px' }} placeholder="Jenis (PPh 21)" aria-label="Jenis PPh" value={b.jenis ?? ''} onChange={(e) => setB(i, { jenis: e.target.value || undefined })} />
          <div style={{ flex: '1 1 130px' }} aria-label="PPh dipotong"><MoneyInput value={b.pph} onChange={(n) => setB(i, { pph: n })} /></div>
          <label className="small"><input type="checkbox" checked={!!b.final} onChange={(e) => setB(i, { final: e.target.checked || undefined })} /> final</label>
          <button className="btn ghost sm icon-only" aria-label="Hapus bukti potong" onClick={() => setInput({ bukti: bukti.filter((_, k) => k !== i) })}><Trash2 size={14} /></button>
        </div>))}
      <button className="btn sm mt-s" onClick={() => setInput({ bukti: [...bukti, { pemotong: '', jenis: 'PPh 21', pph: 0 }] })}><Plus size={14} /> Tambah bukti potong</button>
      <table className="table mt-s" data-testid="spt-induk"><tbody>
        <Line label="Penghasilan neto setahun" value={money(t.neto)} />
        <Line label={`PTKP (${ptkpLabel(t.status, t.dependents)})`} value={money(t.ptkp)} />
        <Line label="Penghasilan kena pajak" value={money(t.pkp)} />
        <Line label="PPh terutang (Pasal 17)" value={money(t.terutang)} bold />
        <Line label="Kredit pajak" value={money(t.kredit)} />
        <Line label={t.kurangLebih < 0 ? 'Lebih bayar' : 'Kurang bayar'} value={money(Math.abs(t.kurangLebih))} bold />
      </tbody></table>
    </>
  );
}

/** "Impor SPT tahun lalu": read it, check it, save it, then continue with the next year. */
function PrevSpt({ data, update, r, owner, year, setYear, setInputAt }: { data: AppData; update: ViewProps['update']; r: SptResult; owner: string; year: number; setYear: (y: number) => void; setInputAt: (k: string, fn: (i: SptInput) => SptInput) => void }) {
  const s = data.settings, saved = s.sptPrev?.[sptKey(s, year - 1, owner)];
  const [draft, setDraft] = useState<SptPrev | null>(null);
  const [busy, setBusy] = useState('');
  const [aiFile, setAiFile] = useState<{ file: File; text: string } | null>(null); // unreadable on the device: offer Claude

  const read = async (file: File) => {
    setBusy('Membaca…'); setAiFile(null); setDraft(null);
    try {
      if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
        let text;
        try { text = await pdfText(file); }
        catch (e) {
          if (!(e instanceof PdfPasswordError)) throw e;
          text = await pdfText(file, window.prompt('Kata sandi PDF') || '');
        }
        const lines = text.pages.flat(), p = parsePrevSpt(lines, year - 1);
        if (p.harta.length || p.utang.length) setDraft(p); else setAiFile({ file, text: lines.join('\n') });
      } else setAiFile({ file, text: '' });
    } catch (e: any) { toast(e?.message || 'Gagal membaca file'); }
    setBusy('');
  };
  const askAi = async () => {
    const { file, text } = aiFile!;
    setBusy('Claude membaca…');
    try {
      const e = await availableEngines(), engine = e.claude ? 'claude' : e.api ? 'api' : null;
      if (!engine) throw new Error('Claude belum tersambung: isi API key di Smart scan, atau isi baris secara manual.');
      const raw = await askVision(prevPrompt(maskNumbers(text)), text ? [] : [file], engine, undefined, setBusy, 'your SPT', true);
      setDraft(normalisePrev(raw, year - 1)); setAiFile(null);
    } catch (err: any) { toast(err?.message || 'Gagal membaca file'); }
    setBusy('');
  };
  const save = () => {
    const p = draft!, k = sptKey(s, p.year, owner), next = sptKey(s, p.year + 1, owner);
    update((d) => ({ ...d, settings: { ...d.settings, sptPrev: { ...d.settings.sptPrev, [k]: p }, sptInputs: { ...d.settings.sptInputs, [next]: { ...d.settings.sptInputs?.[next], carry: {} } } } }));
    setDraft(null); setYear(p.year + 1); toast(`SPT ${p.year} disimpan`);
  };
  /** carry tahun & nilai perolehan of matched rows, and status / tanggungan, into this year */
  const carry = () => {
    const rows = new Map([...saved!.harta, ...saved!.utang].map((x) => [x.key, x]));
    const matches = new Map(r.compare!.rows.filter((c) => c.status === 'cocok').map((c) => [c.accountId!, rows.get(c.key)!]));
    setInputAt(String(year), (i) => carryCost(i, matches));
    setInputAt(sptKey(s, year, owner), (i) => ({ ...i, status: i.status ?? saved!.status, dependents: i.dependents ?? saved!.dependents }));
    toast(`${matches.size} baris cocok dibawa ke SPT ${year}`);
  };
  const pick = (k: string, v: 'keep' | 'disposed') => setInputAt(sptKey(s, year, owner), (i) => ({ ...i, carry: { ...i.carry, [k]: v } }));

  const editRows = (kind: 'harta' | 'utang') => {
    const rows = draft![kind], set = (next: SptPrevRow[]) => setDraft({ ...draft!, [kind]: next });
    const edit = (i: number, p: Partial<SptPrevRow>) => set(rows.map((x, k) => (k === i ? { ...x, ...p } : x)));
    return (
      <>
        <h4 className="mt-s">{kind === 'harta' ? 'Harta' : 'Utang'} ({rows.length})</h4>
        <div className="scroll-x"><table className="table cardify" data-testid={`prev-${kind}`}>
          <thead><tr><th>Kode</th><th>Nama</th><th>Tahun</th>{kind === 'harta' && <th>Nilai perolehan</th>}<th>Nilai akhir tahun</th><th /></tr></thead>
          <tbody>{rows.map((x, i) => (
            <tr key={x.key}>
              <td data-l="Kode"><input className="input" style={{ width: 70 }} aria-label="Kode" value={x.kode} onChange={(e) => edit(i, { kode: e.target.value })} /></td>
              <td data-l="Nama"><input className="input" style={{ minWidth: 160 }} aria-label="Nama" value={x.nama} onChange={(e) => edit(i, { nama: e.target.value })} /></td>
              <td data-l="Tahun"><input className="input" style={{ width: 70 }} aria-label="Tahun" value={x.tahun} onChange={(e) => edit(i, { tahun: e.target.value.replace(/\D/g, '').slice(0, 4) })} /></td>
              {kind === 'harta' && <td data-l="Nilai perolehan"><MoneyInput value={x.perolehan} onChange={(perolehan) => edit(i, { perolehan })} /></td>}
              <td data-l="Nilai akhir tahun"><MoneyInput value={x.nilai} onChange={(nilai) => edit(i, { nilai })} /></td>
              <td><button className="btn ghost sm icon-only" aria-label="Hapus baris" onClick={() => set(rows.filter((_, k) => k !== i))}><Trash2 size={14} /></button></td>
            </tr>))}</tbody>
        </table></div>
        <button className="btn sm mt-s" onClick={() => set([...rows, { key: `${kind[0]}${Date.now()}`, kode: '', nama: '', tahun: '', perolehan: 0, nilai: 0 }])}><Plus size={14} /> Tambah baris</button>
      </>
    );
  };
  const c = r.compare;
  return (
    <>
      <h3 className="mt">Impor SPT tahun lalu</h3>
      <div className="small muted">PDF dibaca di perangkat ini. Foto atau PDF hasil scan hanya dikirim ke Claude bila Anda menekan tombolnya. NIK/NPWP tidak disimpan.</div>
      <div className="row mt-s" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <label className="btn sm"><Upload size={14} /> Pilih PDF / foto<input type="file" accept="application/pdf,image/*" hidden aria-label="File SPT tahun lalu" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void read(f); }} /></label>
        <button className="btn ghost sm" onClick={() => setDraft(saved ? { ...saved } : emptyPrev(year - 1))}>{saved ? `Ubah SPT ${saved.year}` : 'Isi manual'}</button>
        {busy && <span className="small muted">{busy}</span>}
      </div>
      {aiFile && <div className="small mt-s">
        {aiFile.text ? 'Tabel tidak dikenali.' : 'File ini gambar.'} {aiFile.text ? 'Teksnya (nomor panjang disamarkan)' : 'Gambar utuh, termasuk NIK/NPWP yang terlihat,'} akan dikirim ke Claude.
        <button className="btn sm" style={{ marginLeft: 8 }} disabled={!!busy} onClick={askAi}>Baca dengan Claude</button></div>}
      {draft && <div className="mt-s">
        <div className="form">
          <Field label="Tahun pajak SPT ini"><input className="input" aria-label="Tahun SPT impor" inputMode="numeric" value={draft.year} onChange={(e) => setDraft({ ...draft, year: Number(e.target.value.replace(/\D/g, '').slice(0, 4)) })} /></Field>
          <Field label="Status PTKP"><select className="input" value={draft.status ?? ''} onChange={(e) => setDraft({ ...draft, status: (e.target.value || undefined) as PtkpStatus | undefined })}><option value="">—</option>{STATUS_OPTIONS}</select></Field>
          <Field label="Tanggungan"><input className="input" inputMode="numeric" value={draft.dependents ?? ''} onChange={(e) => setDraft({ ...draft, dependents: e.target.value ? Number(e.target.value.replace(/\D/g, '')) : undefined })} /></Field>
          <Field label="Penghasilan neto"><MoneyInput value={draft.neto || 0} onChange={(n) => setDraft({ ...draft, neto: n || undefined })} /></Field>
          <Field label="PPh terutang"><MoneyInput value={draft.pph || 0} onChange={(n) => setDraft({ ...draft, pph: n || undefined })} /></Field>
        </div>
        {editRows('harta')}{editRows('utang')}
        <div className="row mt-s" style={{ gap: 8 }}><button className="btn primary sm" onClick={save}>Simpan SPT {draft.year}</button><button className="btn ghost sm" onClick={() => setDraft(null)}>Batal</button></div>
      </div>}
      {c && <div className="mt-s">
        <button className="btn primary sm" onClick={carry}><ArrowRight size={14} /> Lanjutkan ke tahun berikutnya ({year})</button>
        <div className="small muted mt-xs">Membawa tahun dan nilai perolehan baris yang cocok. Sesuaikan bila ada pembelian atau penjualan.</div>
        <div className="scroll-x"><table className="table cardify" data-testid="spt-compare">
          <thead><tr><th>Harta / utang</th><th>{c.year}</th><th>{year}</th><th>Perubahan</th><th>Status</th></tr></thead>
          <tbody>{c.rows.map((x) => (
            <tr key={x.key}>
              <td data-l="Nama">{x.debt ? 'Utang: ' : ''}{x.nama}<div className="small muted">{x.kode}</div></td>
              <td data-l={String(c.year)} className="r">{money(x.prev)}</td><td data-l={String(year)} className="r">{money(x.now)}</td>
              <td data-l="Perubahan" className={`r ${(x.now - x.prev) * (x.debt ? -1 : 1) < 0 ? 'neg' : 'pos'}`}>{x.now >= x.prev ? '+' : '−'}{money(Math.abs(x.now - x.prev))}</td>
              <td data-l="Status">{x.status === 'cocok' || x.status === 'baru' ? x.status : <>
                <div className="small muted">harta tahun lalu yang belum ada di FinPlan</div>
                <button className={`btn sm ${x.status === 'disimpan' ? 'primary' : ''}`} onClick={() => pick(x.key, 'keep')}>Simpan</button>{' '}
                <button className={`btn sm ${x.status === 'dilepas' ? 'primary' : ''}`} onClick={() => pick(x.key, 'disposed')}>Sudah dilepas</button></>}</td>
            </tr>))}
            <tr className="group-row"><td><b>Harta bersih {c.hartaBersih >= c.hartaBersihPrev ? 'naik' : 'turun'}</b></td><td className="r">{money(c.hartaBersihPrev)}</td><td className="r">{money(c.hartaBersih)}</td><td className="r"><b>{money(Math.abs(c.hartaBersih - c.hartaBersihPrev))}</b></td><td /></tr>
          </tbody>
        </table></div>
      </div>}
    </>
  );
}

/** Rows kept from last year's SPT have no account to grow: they stay at their value. */
const kept = (rows: [Basis, number][]) => rows.reduce((t, [b, v]) => t + (b === 'sptLalu' ? v : 0), 0);

/** Estimate of 31 December of this or next year (method: lib/sptTax.projectSpt). */
function Projection({ data, owner, r }: { data: AppData; owner: string; r: SptResult }) {
  const now = new Date().getFullYear();
  const [year, setYear] = useState(now);
  const [shock, setShock] = useState(0);
  const s = data.settings, typed = s.sptInputs?.[sptKey(s, year, owner)] || s.sptInputs?.[sptKey(s, year - 1, owner)] || {};
  // without salary transactions or typed figures, last year's imported neto is the starting point
  const lastNeto = typed.neto || typed.bruto ? undefined : s.sptPrev?.[sptKey(s, year - 1, owner)]?.neto ?? s.sptPrev?.[sptKey(s, year - 2, owner)]?.neto;
  const input = { ...typed, ...(lastNeto ? { neto: lastNeto } : {}), status: typed.status ?? r.taxpayer.status, dependents: typed.dependents ?? r.tax?.dependents };
  const p = useMemo(() => projectSpt(data, year, owner, { shock: shock / 100, input }), [data, year, owner, shock, JSON.stringify(input)]);
  return (
    <>
      <h3 className="mt">Proyeksi 31 Desember {year} <span className="pill warn">estimasi</span></h3>
      <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <select className="input" style={{ width: 'auto' }} aria-label="Tahun proyeksi" value={year} onChange={(e) => setYear(Number(e.target.value))}><option value={now}>{now}</option><option value={now + 1}>{now + 1}</option></select>
        <label className="small">Skenario investasi {shock > 0 ? '+' : ''}{shock}% <input type="range" min={-10} max={10} step={1} value={shock} aria-label="Skenario investasi" onChange={(e) => setShock(Number(e.target.value))} /></label>
      </div>
      <table className="table mt-s" data-testid="spt-projection"><tbody>
        <Line label="Harta (estimasi)" value={money(p.harta + kept(r.harta.map((h) => [h.basis, h.nilaiSaatIni])))} />
        <Line label="Utang (estimasi)" value={money(p.utang + kept(r.utang.map((u) => [u.basis, u.saldo])))} />
        <Line label="Harta bersih (estimasi)" value={money(p.hartaBersih + kept(r.harta.map((h) => [h.basis, h.nilaiSaatIni])) - kept(r.utang.map((u) => [u.basis, u.saldo])))} bold />
        {!r.family.length && <><Line label={`Penghasilan neto setahun${p.monthlySalary ? ` (gaji ${money(p.monthlySalary)}/bln × 12)` : ''}`} value={money(p.tax.neto)} />
          <Line label="PPh Pasal 17 (estimasi)" value={money(p.tax.terutang)} /></>}
        <Line label="PPh final bunga / kupon (estimasi)" value={money(p.finalTax)} />
      </tbody></table>
      <details className="small"><summary>Per akun ({p.rows.length})</summary>
        <div className="scroll-x"><table className="table cardify"><thead><tr><th>Akun</th><th>Sekarang</th><th>Proyeksi</th></tr></thead>
          <tbody>{p.rows.map((x) => <tr key={x.accountId}><td data-l="Akun">{x.debt ? 'Utang: ' : ''}{x.nama}</td><td data-l="Sekarang" className="r">{money(x.now)}</td><td data-l="Proyeksi" className="r">{money(x.projected)}</td></tr>)}</tbody></table></div>
      </details>
      <div className="small muted">Tumbuh sesuai imbal hasil asumsi per jenis aset (bunga bersih untuk deposito), utang berkurang sebesar cicilan, tanpa tabungan baru.</div>
    </>
  );
}
