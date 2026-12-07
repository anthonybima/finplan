import { useMemo, useState } from 'react';
import { ExportMenu } from './SelectionBar';
import { sptSpec } from '../lib/tableSpecs';
import { Download, FileSpreadsheet, FileText, Plus, RotateCcw, Trash2 } from 'lucide-react';
import type { Account, AppData, Taxpayer } from '../lib/types';
import type { ViewProps } from '../App';
import { Card, Field, MoneyInput, toast } from './ui';
import { money } from '../lib/format';
import { mainOwner, ownerList } from '../lib/portfolios';
import { PTKP_STATUS, buildSpt, defaultTaxYear, sptCodeOf, DISCLAIMER } from '../lib/spt';
import { CODE_NOTE, codeLabel, codesFor, findCode } from '../lib/sptCodes';
import { downloadSpt } from '../lib/sptExport';

/** Code picker: "Otomatis" (guessed from the account) or one code from the table. Used here and in the account form. */
export function SptCodeSelect({ account, onChange }: { account: Account; onChange: (code?: string) => void }) {
  const auto = sptCodeOf({ ...account, sptCode: undefined });
  const autoC = findCode(auto.code, auto.debt);
  return (
    <select className="input" aria-label="Kode SPT" value={account.sptCode ?? ''} onChange={(e) => onChange(e.target.value || undefined)}>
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
  /** the value on 31 Dec for one account (0 / empty = use the current balance again) */
  const setYearEnd = (id: string, v?: number) => update((d) => {
    const all = { ...(d.settings.sptYearEnd || {}) }, yr = { ...(all[String(year)] || {}) };
    if (v) yr[id] = v; else delete yr[id];
    return { ...d, settings: { ...d.settings, sptYearEnd: { ...all, [String(year)]: yr } } };
  });
  const deps = tp.dependents || [];
  const setDep = (i: number, p: Partial<NonNullable<Taxpayer['dependents']>[number]>) => setTp({ dependents: deps.map((x, k) => (k === i ? { ...x, ...p } : x)) });
  const byId = new Map(data.accounts.map((a) => [a.id, a]));
  const make = async (kind: 'xlsx' | 'pdf') => { setBusy(kind); try { toast(`${await downloadSpt(r, kind)} dibuat`); } catch (e: any) { toast(e?.message || 'Gagal membuat file'); } setBusy(null); };

  /** one row of the preview: code, name, owner, year, value on 31 Dec */
  const row = (accountId: string, kode: string, nama: string, thn: string, nilai: number, basis: '31des' | 'saatIni') => {
    const a = byId.get(accountId)!;
    return (
      <tr key={accountId}>
        <td data-l="Kode" style={{ minWidth: 150 }}><SptCodeSelect account={a} onChange={(sptCode) => setAcc(a.id, { sptCode })} /></td>
        <td data-l="Nama">{nama}<div className="small muted">{kode}</div></td>
        <td data-l="Pemilik"><input className="input" list="spt-owners" aria-label={`Pemilik ${nama}`} style={{ width: 110 }} placeholder={mainOwner(s)} value={a.owner ?? ''} onChange={(e) => setAcc(a.id, { owner: e.target.value || undefined })} /></td>
        <td data-l="Tahun" style={tabular}>{thn || <span className="pill warn">kosong</span>}</td>
        <td data-l={`Nilai 31 Des ${year}`} style={{ minWidth: 150 }}>
          <div className="row" style={{ gap: 4, alignItems: 'center' }}><MoneyInput value={nilai} onChange={(n) => setYearEnd(a.id, n)} />
            {basis === '31des' && <button className="btn ghost sm icon-only" title="Pakai saldo saat ini" aria-label="Pakai saldo saat ini" onClick={() => setYearEnd(a.id)}><RotateCcw size={13} /></button>}</div>
          {basis === 'saatIni' && <div className="small muted">saldo saat ini (bukan per 31 Des)</div>}
        </td>
      </tr>
    );
  };
  const head = (c1: string) => <thead><tr><th>Kode</th><th>{c1}</th><th>Pemilik</th><th>Tahun</th><th>Nilai 31 Des {year} (Rp)</th></tr></thead>;

  return (
    <Card title={<><FileText size={17} style={{ verticalAlign: -3 }} /> SPT Tahunan PPh Orang Pribadi</>} className="mt">
      <div className="small" style={{ background: 'var(--warn-bg, #fef3c7)', padding: '6px 10px', borderRadius: 8 }}><b>{DISCLAIMER}.</b> {CODE_NOTE}</div>
      <datalist id="spt-owners">{owners.map((o) => <option key={o} value={o} />)}</datalist>
      <div className="form mt-s">
        <Field label="Tahun pajak"><select className="input" aria-label="Tahun pajak" value={year} onChange={(e) => setYear(Number(e.target.value))}>
          {[...new Set([now, last, last - 1])].sort((a, z) => z - a).map((y) => <option key={y} value={y}>{y}{y === last ? ' (tahun terakhir)' : y >= now ? ' (berjalan)' : ''}</option>)}</select></Field>
        <Field label="Pemilik rekening"><select className="input" aria-label="Pemilik rekening" value={owner} onChange={(e) => setOwner(e.target.value)}>
          <option value="all">Semua pemilik</option>{owners.map((o) => <option key={o} value={o}>{o}{o === mainOwner(s) ? ' (utama)' : ''}</option>)}</select></Field>
      </div>

      <h3 className="mt">Identitas wajib pajak <span className="small muted">(pemilik utama · NIK/NPWP tidak dikirim ke Claude)</span></h3>
      <div className="form">
        <Field label="Nama"><input className="input" autoComplete="off" value={tp.name ?? ''} placeholder={s.name} onChange={(e) => setTp({ name: e.target.value || undefined })} /></Field>
        <Field label="Status PTKP"><select className="input" value={tp.status ?? ''} onChange={(e) => setTp({ status: (e.target.value || undefined) as Taxpayer['status'] })}><option value="">—</option>{Object.entries(PTKP_STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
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
        {head('Nama harta')}
        <tbody>
          {r.harta.map((h) => row(h.accountId, `${h.kode} (lama ${h.kodeLegacy}) · ${h.kategori}`, h.nama, h.tahunPerolehan, h.nilaiSaatIni, h.basis))}
          {!r.harta.length && <tr><td colSpan={5} className="small muted">Belum ada harta untuk pemilik ini.</td></tr>}
          <tr className="group-row"><td colSpan={4}><b>Jumlah harta</b></td><td className="r"><b>{money(r.totals.harta)}</b></td></tr>
        </tbody>
      </table></div>

      <div className="row between mt" style={{ alignItems: 'center' }}><h3 style={{ margin: 0 }}>L-1 B — Utang per 31 Desember {year}</h3><ExportMenu build={() => sptSpec(r, 'utang')} /></div>
      <div className="scroll-x"><table className="table cardify">
        {head('Utang / pemberi utang')}
        <tbody>
          {r.utang.map((u) => row(u.accountId, `${u.kode} · ${u.pemberiUtang}`, u.deskripsi, u.tahun, u.saldo, u.basis))}
          {!r.utang.length && <tr><td colSpan={5} className="small muted">Tidak ada utang.</td></tr>}
          <tr className="group-row"><td colSpan={4}><b>Jumlah utang</b></td><td className="r"><b>{money(r.totals.utang)}</b></td></tr>
          <tr className="group-row"><td colSpan={4}><b>Harta bersih (harta − utang)</b></td><td className={`r ${r.totals.hartaBersih < 0 ? 'neg' : ''}`}><b>{money(r.totals.hartaBersih)}</b></td></tr>
        </tbody>
      </table></div>
      <div className="small muted mt-xs">Rekening bersaldo nol tidak dimasukkan. Nilai perolehan tidak tercatat di FinPlan: isi di Coretax bila perlu.</div>

      {r.warnings.length > 0 && <div className="mt"><b className="small">Perlu dicek ({r.warnings.length})</b>
        <ul className="small" style={{ margin: '4px 0 0', paddingLeft: 18 }}>{r.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></div>}

      <div className="row mt" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="btn primary" disabled={!!busy} onClick={() => make('xlsx')}><FileSpreadsheet size={16} /> {busy === 'xlsx' ? 'Membuat…' : 'Unduh Excel'}</button>
        <button className="btn primary" disabled={!!busy} onClick={() => make('pdf')}><Download size={16} /> {busy === 'pdf' ? 'Membuat…' : 'Unduh PDF'}</button>
      </div>
    </Card>
  );
}
