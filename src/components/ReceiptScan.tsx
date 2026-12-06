import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Camera, Cpu, FileUp, KeyRound, Sparkles, Trash2 } from 'lucide-react';
import { Field, Modal, Seg, toast } from './ui';
import CameraCapture from './CameraCapture';
import { KeySetup, NumIn, Thumb } from './SmartScan';
import type { Account, AppData } from '../lib/types';
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES } from '../lib/types';
import { askVision, availableEngines, DEFAULT_MODEL, downscale, type Engines } from '../lib/smartScan';
import { findDuplicate, guessAccount, ocrToReceipt, parseReceiptJson, receiptPrompt, toTxns, type Receipt } from '../lib/receipt';
import { ocrAvailable, ocrImages } from '../lib/ocr';
import { PdfPasswordError, pdfText } from '../lib/pdfText';
import { flatPages } from '../lib/estatement';
import { CURRENCIES, fmtFx } from '../lib/fx';
import { money, today } from '../lib/format';
import { addedMessage, withTxns } from '../lib/importer';

type Eng = 'claude' | 'api' | 'ocr';
const isPdf = (f: File) => /pdf/i.test(f.type) || /\.pdf$/i.test(f.name);
const asFile = (b: Blob, name: string) => (b instanceof File ? b : new File([b], name, { type: b.type }));

/** Read the pages with the chosen engine → a Receipt. Images are re-encoded (EXIF stripped) first; text is masked before it goes to Claude. */
export async function readReceipt(files: File[], engine: Eng, o: { signal?: AbortSignal; onProgress?: (s: string) => void; claudeImages?: boolean } = {}): Promise<Receipt> {
  const imgs = files.filter((f) => !isPdf(f)), pdfs = files.filter(isPdf);
  const noText: File[] = []; let text = '';
  for (const f of pdfs) {
    o.onProgress?.(`Reading ${f.name}…`);
    try { const t = flatPages((await pdfText(f)).pages).join('\n'); if (t.trim().length > 20) text += t + '\n'; else noText.push(f); }
    catch (e) { throw e instanceof PdfPasswordError ? new Error('This PDF is password protected. Open it, then upload a screenshot or photo of it.') : e; }
  }
  if (engine === 'ocr') {
    if (noText.length) throw new Error('This PDF is a scan without text. Upload a photo or screenshot of it instead.');
    if (imgs.length) text += await ocrImages(await Promise.all(imgs.map((f) => downscale(f, 2200, 0.85, true))), o.onProgress, o.signal);
    if (!text.trim()) throw new Error('No text could be read from the photo. Try a sharper, well-lit photo, or use Claude.');
    return ocrToReceipt(text);
  }
  if (imgs.length && engine === 'claude' && o.claudeImages === false) throw new Error('Claude here cannot read images. Use your own Claude API key or the on-device reader.');
  const send = [...await Promise.all(imgs.map(async (f, i) => asFile(await downscale(f, 1600, 0.8, true), `page-${i + 1}.jpg`))), ...(engine === 'api' ? noText : [])];
  if (!send.length && !text.trim()) throw new Error('This PDF has no readable text. Upload a photo of it instead.');
  return parseReceiptJson(await askVision(receiptPrompt(text.trim() || undefined), send, engine, o.signal, o.onProgress, 'the receipt', true));
}

export default function ReceiptScan({ data, update, onClose, start }: { data: AppData; update: (fn: (d: AppData) => AppData) => void; onClose: () => void; start?: 'camera' }) {
  const [eng, setEng] = useState<Engines | null>(null);
  const [engine, setEngine] = useState<Eng | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [cam, setCam] = useState(start === 'camera');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [r, setR] = useState<Receipt | null>(null);
  const ctl = useRef<AbortController | null>(null), pick = useRef<HTMLInputElement>(null);
  const refresh = () => availableEngines().then(setEng);
  useEffect(() => { refresh(); return () => ctl.current?.abort(); }, []);
  const ai: Eng | null = eng?.claude ? 'claude' : eng?.api ? 'api' : null;
  useEffect(() => { if (eng && !engine) setEngine(ai ?? (ocrAvailable() ? 'ocr' : null)); }, [eng]);

  const run = async (fs: File[], e: Eng | null = engine) => {
    if (!e || !fs.length) return;
    setErr(''); setBusy('Preparing…'); ctl.current = new AbortController();
    try {
      const rc = await readReceipt(fs, e, { signal: ctl.current.signal, onProgress: setBusy, claudeImages: eng?.claudeImages });
      if (!rc.total && !rc.items.length) throw new Error('No amount found on this receipt. Try a clearer photo or another reader.');
      setR({ ...rc, date: rc.date || today() }); setFiles(fs);
    } catch (x: any) { setErr(x?.message || 'Could not read the receipt'); } finally { setBusy(''); }
  };
  const add = (list: FileList | File[] | null) => {
    const ok = [...(list || [])].filter((f) => /^image\//.test(f.type) || isPdf(f)).slice(0, 8);
    if (!ok.length) return toast('Choose a photo (JPG, PNG, WebP) or a PDF');
    setFiles(ok); run(ok);
  };

  const close = () => { ctl.current?.abort(); onClose(); };
  return (
    <>
      <Modal title="Scan receipt / invoice" onClose={close} wide>
        {!r ? <>
          <p className="small muted" style={{ marginTop: 0 }}>Take a photo of a receipt, bill or invoice, or upload a photo or PDF. FinPlan reads the merchant, date and total and fills in the transaction; you check it before saving.
            <b> The photo is never saved.</b> It is read once and then discarded.</p>
          <div className="small" style={{ fontWeight: 700, marginBottom: 6 }}>Reader</div>
          <div className="scan-engines">
            {eng?.claude && <button className={`scan-eng ${engine === 'claude' ? 'on' : ''}`} onClick={() => setEngine('claude')}><Sparkles size={16} /><b>Claude</b><span>The photo is sent to Claude to be read. Most accurate.</span></button>}
            {!eng?.claude && <button className={`scan-eng ${engine === 'api' ? 'on' : ''}`} onClick={() => { setEngine('api'); if (!eng?.api) setShowKey(true); }}><KeyRound size={16} /><b>Claude API</b>
              <span>{eng?.api ? `Your key · Haiku · the photo is sent to Claude` : 'Add your own Claude API key'}</span></button>}
            {ocrAvailable() && <button className={`scan-eng ${engine === 'ocr' ? 'on' : ''}`} onClick={() => setEngine('ocr')}><Cpu size={16} /><b>On-device</b><span>Free; nothing leaves this device. Clear printed receipts work best.</span></button>}
          </div>
          {(showKey || (engine === 'api' && !eng?.api)) && <KeySetup onSaved={() => { setShowKey(false); refresh().then(() => setEngine('api')); }} hasKey={!!eng?.api} model={eng?.apiModel || DEFAULT_MODEL} />}
          {eng && !ai && !ocrAvailable() && <div className="small mt-s" style={{ color: 'var(--warn)' }}>Add an Anthropic API key (above) to scan receipts here. On-device reading is available on the FinPlan website.</div>}

          <div className="row mt" style={{ gap: 10 }}>
            <button className="btn primary" disabled={!engine || !!busy} onClick={() => setCam(true)}><Camera size={16} /> Take photo</button>
            <button className="btn" disabled={!engine || !!busy} onClick={() => pick.current?.click()}><FileUp size={16} /> Upload image or PDF</button>
          </div>
          <input ref={pick} type="file" accept="image/*,application/pdf,.pdf" multiple hidden aria-label="Upload receipt images or PDF" onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
          <div className="card mt" style={{ borderStyle: 'dashed', textAlign: 'center', padding: 18 }} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); if (engine && !busy) add(e.dataTransfer.files); }}>
            <div className="small muted">…or drop photos / a PDF here. Several files = several pages of one invoice.</div>
          </div>
          {files.length > 0 && <div className="thumbs">{files.map((f, i) => <Thumb key={f.name + i} f={f} onRemove={() => setFiles((l) => l.filter((_, j) => j !== i))} />)}</div>}
          {busy && <div className="row mt-s" role="status"><span className="small muted">{busy}</span><button className="btn sm" onClick={() => ctl.current?.abort()}>Stop</button></div>}
          {err && <div className="small neg mt-s" role="alert">{err}{files.length > 0 && ai && engine === 'ocr' && <> <button className="btn sm" onClick={() => { setEngine(ai); run(files, ai); }}><Sparkles size={13} /> Try Claude</button></>}</div>}
        </> : <Review data={data} update={update} r={r} setR={setR} files={files} engine={engine!} ai={ai} reread={(e) => { setEngine(e); setR(null); run(files, e); }} onBack={() => { setR(null); setFiles([]); }} onClose={onClose} />}
      </Modal>
      {cam && <CameraCapture onClose={() => setCam(false)} onDone={(f) => { setCam(false); setFiles(f); run(f); }} />}
    </>
  );
}

function Review({ data, update, r, setR, files, engine, ai, reread, onBack, onClose }: {
  data: AppData; update: (fn: (d: AppData) => AppData) => void; r: Receipt; setR: (r: Receipt) => void; files: File[]; engine: Eng; ai: Eng | null; reread: (e: Eng) => void; onBack: () => void; onClose: () => void;
}) {
  const set = (p: Partial<Receipt>) => setR({ ...r, ...p });
  const [account, setAccount] = useState(() => guessAccount(r, data.accounts, data.txns));
  const [split, setSplit] = useState(false);
  const [cat, setCat] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const acc: Account | undefined = data.accounts.find((a) => a.id === account);
  const txns = useMemo(() => toTxns(r, { account: acc, settings: data.settings, split, category: cat ?? undefined, note: note ?? undefined }), [r, acc, data.settings, split, cat, note]);
  const total = txns.reduce((s, t) => s + t.amount, 0), accCcy = acc?.currency || 'IDR';
  const dup = useMemo(() => findDuplicate({ date: r.date, amount: total, type: r.kind, note: txns[0]?.note || r.merchant }, data.txns), [r.date, total, r.kind, txns, data.txns]);
  const cats = r.kind === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
  const items = r.items, canSplit = items.length > 1;
  const setItem = (i: number, p: Partial<Receipt['items'][number]>) => set({ items: items.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const fmt = (n: number, c: string) => (c === 'IDR' ? money(n) : fmtFx(n, c));
  const thumb = files.find((f) => /^image\//.test(f.type));
  const sum = items.reduce((s, i) => s + i.amount, 0);

  const save = () => {
    if (!total) return toast('Enter the amount');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date)) return toast('Enter the date');
    const out = txns.map((t) => ({ ...t, account }));
    update((d) => withTxns(d, out));
    toast(addedMessage(data.settings, out, out.length > 1 ? `${out.length} transactions added from the receipt` : 'Transaction added from the receipt'));
    onClose();
  };
  return <div>
    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
      <span className={`pill ${r.confidence >= 0.75 ? 'good' : r.confidence >= 0.5 ? 'warn' : 'bad'}`}>Confidence {Math.round(r.confidence * 100)}%</span>
      <span className="pill">{engine === 'ocr' ? 'Read on this device' : 'Read by Claude'}</span>
      {r.invoiceNo && <span className="pill">{r.invoiceNo}</span>}
      {r.paymentMethod && <span className="pill">{r.paymentMethod}{r.cardLast4 ? ` ··${r.cardLast4}` : ''}</span>}
      {r.dueDate && <span className="pill warn">Due {r.dueDate}</span>}
    </div>
    {r.confidence < 0.6 && <div className="small mt-s" style={{ color: 'var(--warn)' }}>Some fields may be wrong. Check the amount and date.{ai && engine === 'ocr' && <> <button className="btn sm" onClick={() => reread(ai)}><Sparkles size={13} /> Read with Claude</button></>}</div>}
    <div className="row mt" style={{ alignItems: 'flex-start', gap: 14 }}>
      {thumb && <div style={{ flex: '0 0 auto' }}><Thumb f={thumb} onRemove={onBack} /><div className="small muted" style={{ width: 74, fontSize: 10 }}>Not saved</div></div>}
      <div className="form grow" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' }}>
        <div className="full"><Seg value={r.kind} onChange={(kind) => { set({ kind }); setCat(null); }} options={[{ v: 'expense', l: 'Expense (receipt / bill)' }, { v: 'income', l: 'Income (invoice I issued)' }]} /></div>
        <Field label="Merchant"><input className="input" value={r.merchant} onChange={(e) => set({ merchant: e.target.value })} /></Field>
        <Field label="Date"><input className="input" type="date" value={r.date} onChange={(e) => set({ date: e.target.value })} /></Field>
        <Field label="Total"><NumIn v={r.total} on={(total) => set({ total })} w={140} /></Field>
        <Field label="Currency"><select className="input" value={r.currency} onChange={(e) => set({ currency: e.target.value })}>
          {[...new Set([...CURRENCIES.map((c) => c.code), r.currency])].map((c) => <option key={c}>{c}</option>)}</select></Field>
        <Field label="Account"><select className="input" value={account} onChange={(e) => setAccount(e.target.value)}>
          <option value="">—</option>{data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
        {!split && <Field label="Category"><select className="input" value={cat ?? txns[0]?.category ?? 'Other'} onChange={(e) => setCat(e.target.value)}>
          {[...new Set([...cats, txns[0]?.category || 'Other'])].map((c) => <option key={c}>{c}</option>)}</select></Field>}
        {!split && <Field label="Note"><input className="input" value={note ?? txns[0]?.note ?? ''} onChange={(e) => setNote(e.target.value)} /></Field>}
      </div>
    </div>
    {(r.tax || r.serviceCharge || r.discount) && <div className="small muted mt-s">Included in the total: {[r.tax && `tax ${fmt(r.tax, r.currency)}`, r.serviceCharge && `service ${fmt(r.serviceCharge, r.currency)}`, r.discount && `discount −${fmt(r.discount, r.currency)}`].filter(Boolean).join(' · ')}</div>}
    {r.currency !== accCcy && <div className="small muted mt-s">{r.currency} {r.total.toLocaleString('en-US')} is converted to {accCcy} at the current rate: {fmt(total, accCcy)}. The original amount is kept in the note.</div>}
    {dup && <div className="small mt-s" role="alert" style={{ color: 'var(--warn)' }}><AlertTriangle size={14} style={{ verticalAlign: -2 }} /> Possible duplicate: “{dup.note}” on {dup.date} for {money(dup.amount)} is already in Transactions.</div>}

    {canSplit && <label className="row small mt" style={{ gap: 8, cursor: 'pointer' }}><input type="checkbox" checked={split} onChange={(e) => setSplit(e.target.checked)} /> Split into {items.length} transactions, one per item (tax, service and discount are spread over the items)</label>}
    {items.length > 0 && <div className="scroll-x mt-s" style={{ maxHeight: 240, overflowY: 'auto' }}>
      <table><thead><tr><th>Item</th><th className="r">Qty</th><th className="r">Amount</th>{split && <th>Category</th>}<th></th></tr></thead>
        <tbody>{items.map((it, i) => <tr key={i}>
          <td><input className="input" style={{ padding: '3px 6px', minWidth: 150 }} aria-label="Item name" value={it.name} onChange={(e) => setItem(i, { name: e.target.value })} /></td>
          <td className="r">{it.qty ?? ''}</td>
          <td className="r"><NumIn v={it.amount} on={(amount) => setItem(i, { amount })} /></td>
          {split && <td>{txns.find((t) => t.note.includes(it.name))?.category}</td>}
          <td><button className="btn ghost sm" aria-label="Remove item" onClick={() => set({ items: items.filter((_, j) => j !== i) })}><Trash2 size={14} /></button></td>
        </tr>)}</tbody></table>
      <div className="small muted mt-s">Items add up to {fmt(sum, r.currency)}{sum && r.total && Math.abs(sum - r.total) > 1 ? ` · total ${fmt(r.total, r.currency)}` : ''}</div>
    </div>}

    <div className="row between mt">
      <button className="btn" onClick={onBack}>Scan another</button>
      <div className="row"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!total} onClick={save}>{split && txns.length > 1 ? `Add ${txns.length} transactions` : 'Add transaction'}</button></div>
    </div>
    <div className="small muted mt-s">Your balances are not changed by transactions: update the account balance in the monthly update. The photo is not stored.</div>
  </div>;
}
