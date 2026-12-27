import { useEffect, useRef, useState } from 'react';
import { FileUp, Sparkles, Check, X, Lock } from 'lucide-react';
import { Modal, Field, toast } from './ui';
import type { Account, AccountKind, AppData, Txn } from '../lib/types';
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES } from '../lib/types';
import { autoCategory, withTxns } from '../lib/importer';
import { assess, aiPrompt, detectStatement, flatPages, fromAI, isDuplicate, last4, parseAccounts, parseStatement, statementDate, sums, type AccKind, type StAccount, type StDetection, type StRow } from '../lib/estatement';
import { ACC_KINDS, defaultAccountName, matchStAccount, upsertAccount } from '../lib/statementAccounts';
import { PdfPasswordError, pdfText } from '../lib/pdfText';
import { askVision, availableEngines, type Engines } from '../lib/smartScan';
import { groupOf } from '../lib/institutions';
import { refOf } from '../lib/accountNo';
import { cleanAccountName } from '../lib/dataImport';
import { fmtFx, amountIdr } from '../lib/fx';
import { money, today } from '../lib/format';
import { uid, type Update } from '../lib/store';
import { syncAccounts } from '../lib/holdings';
import { MAIN } from '../lib/portfolios';
import { fmtTenor } from '../lib/tenor';

interface R { r: StRow; inc: boolean; dup: boolean; cat: string }
/** An account found in the statement, with what to do with it. account '' = create. */
interface AR { a: StAccount; inc: boolean; account: string; kind: AccKind; name: string; group: string; owner: string }
interface Item {
  id: string; file: File; status: 'reading' | 'password' | 'ready' | 'error'; pw: string; wrong?: boolean; err?: string; lines: string[];
  det?: StDetection; check?: { ok: boolean | null; diff: number }; rows: R[]; accts: AR[]; account: string; name: string; kind: AccountKind; upd: boolean; ai?: boolean; busy?: string;
}
const fmtMonth = (iso?: string) => (iso ? new Date(iso + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : '');
const isCard = (d?: StDetection) => d?.kind === 'credit_card';
const isValue = (d?: StDetection) => d?.kind === 'broker' || d?.kind === 'fund';
const isCons = (d?: StDetection) => d?.kind === 'consolidated';
const noTxn = (d?: StDetection) => isValue(d) || isCons(d);
const tag = (d: StDetection) => `${d.bank}${last4(d.accountNo) ? ' ··' + last4(d.accountNo) : ''}`;

/** Existing account by account-number tail, else by bank name (cards → debts, funds → investments). */
function matchAccount(d: StDetection, accounts: Account[]): string {
  const fit = accounts.filter((a) => (isCard(d) ? a.kind === 'debt' : isValue(d) ? a.kind === 'investment' : a.kind === 'bank' || a.kind === 'ewallet'));
  const l4 = last4(d.accountNo);
  const byNo = l4 && fit.find((a) => last4(a.accountNo || '') === l4 || (a.ref || '').endsWith(l4));
  if (byNo) return byNo.id;
  const bank = d.bank.toLowerCase().split(' ')[0];
  const same = fit.filter((a) => groupOf(a).toLowerCase().includes(bank));
  return same.length === 1 ? same[0].id : '';
}
const mkAccts = (list: StAccount[], det: StDetection, data: AppData): AR[] => list.map((a) => {
  const account = matchStAccount(a, det.bank, data.accounts), ex = data.accounts.find((x) => x.id === account);
  return { a, inc: true, account, kind: a.kind, name: defaultAccountName(a, det.bank), group: ex ? ex.group || (det.bank !== 'Unknown' ? det.bank : '') : det.bank !== 'Unknown' ? det.bank : '', owner: ex?.owner || (a.holder ? cleanAccountName(a.holder) : '') };
});
const mkRows = (rows: StRow[], account: string, data: AppData): R[] => rows.map((r) => {
  const dup = !!account && isDuplicate(r, account, data.txns);
  return { r, inc: !dup, dup, cat: autoCategory(r.description, r.direction === 'in' ? 'income' : 'expense', data.settings.rules) };
});

export default function StatementImport({ data, update, onClose, portfolio = 'all' }: { data: AppData; update: Update; onClose: () => void; portfolio?: string }) {
  const [items, setItems] = useState<Item[]>([]);
  const [eng, setEng] = useState<Engines | null>(null);
  const fileIn = useRef<HTMLInputElement>(null);
  useEffect(() => { availableEngines().then(setEng); }, []);
  const patch = (id: string, p: Partial<Item> | ((i: Item) => Partial<Item>)) => setItems((l) => l.map((i) => (i.id === id ? { ...i, ...(typeof p === 'function' ? p(i) : p) } : i)));

  /** Detect + parse text lines into the item (also used after the AI fallback). */
  const analyse = (lines: string[], ai?: { det: StDetection; rows: StRow[]; accounts: StAccount[] }): Partial<Item> => {
    const base = detectStatement(lines);
    const a = ai ? assess({ ...ai.det, bank: ai.det.bank === 'Unknown' ? base.bank : ai.det.bank, accountNo: base.accountNo && last4(base.accountNo) === ai.det.accountNo ? base.accountNo : ai.det.accountNo }, ai.rows) : assess(base, parseStatement(lines, base));
    const rows = ai ? ai.rows : parseStatement(lines, base);
    const account = isCons(a.det) ? '' : matchAccount(a.det, data.accounts);
    const local = parseAccounts(lines, base); // from the text: full numbers. Claude's accounts carry the last 4 only: upgraded when one local account has the same last 4
    const found = (ai ? ai.accounts.map((x) => { const f = local.filter((l) => last4(l.accountNo) === x.accountNo); return f.length === 1 ? { ...x, accountNo: f[0].accountNo, holder: base.holder } : x; }) : local)
      .filter((x) => isCons(a.det) || x.kind === 'time_deposit' || !last4(a.det.accountNo) || last4(x.accountNo) !== last4(a.det.accountNo)); // the statement's own account is handled by "Into account"
    return { det: a.det, check: a.check, account, accts: mkAccts(found, a.det, data), rows: mkRows(rows, account, data), name: `${a.det.bank} ··${last4(a.det.accountNo) || '----'}`, kind: isCard(a.det) ? 'debt' : isValue(a.det) ? 'investment' : 'bank', upd: a.det.closing != null, ai: !!ai };
  };
  const load = async (id: string, file: File, pw?: string) => {
    patch(id, { status: 'reading', err: undefined });
    try {
      const { pages } = await pdfText(file, pw); const lines = flatPages(pages);
      if (!lines.length) throw new Error('No text found: this looks like a scanned PDF. Try a statement downloaded from internet banking.');
      patch(id, { status: 'ready', lines, wrong: false, ...analyse(lines) });
    } catch (e: any) {
      if (e instanceof PdfPasswordError) patch(id, { status: 'password', wrong: e.kind === 'wrong' });
      else patch(id, { status: 'error', err: e?.message || 'Could not read this PDF' });
    }
  };
  const add = (list: FileList | File[] | null) => {
    const pdfs = [...(list || [])].filter((f) => /pdf/i.test(f.type) || /\.pdf$/i.test(f.name)).slice(0, 12);
    if (!pdfs.length) return toast('Choose PDF e-statements');
    const its: Item[] = pdfs.map((file) => ({ id: uid(), file, status: 'reading', pw: '', lines: [], rows: [], accts: [], account: '', name: '', kind: 'bank', upd: false }));
    setItems((l) => [...l, ...its]); its.forEach((i) => load(i.id, i.file));
  };
  const setAccount = (i: Item, account: string) => patch(i.id, { account, rows: mkRows(i.rows.map((x) => x.r), account, data).map((n, k) => ({ ...n, cat: i.rows[k].cat })) });
  const readAI = async (i: Item) => {
    const engine = eng?.claude ? 'claude' : eng?.api ? 'api' : null;
    if (!engine) return toast('Reading with Claude needs Claude (open FinPlan inside Claude) or your Claude API key in Smart scan');
    patch(i.id, { busy: 'Claude is reading the statement…' });
    try { patch(i.id, { busy: undefined, ...analyse(i.lines, fromAI(await askVision(aiPrompt(i.lines), [], engine, undefined, undefined, 'the statement', true))) }); }
    catch (e: any) { patch(i.id, { busy: undefined, err: e?.message || 'Claude could not read it' }); }
  };

  const ready = items.filter((i) => i.status === 'ready' && i.det);
  const willDo = (i: Item) => (noTxn(i.det) ? 0 : i.rows.filter((x) => x.inc).length) + (i.upd && i.det?.closing != null ? 1 : 0) + i.accts.filter((x) => x.inc).length;
  const doImport = () => {
    const todo = ready.filter((i) => willDo(i));
    const n = todo.reduce((s, i) => s + (noTxn(i.det) ? 0 : i.rows.filter((x) => x.inc).length), 0);
    const names = todo.map((i) => `${tag(i.det!)}${i.det!.period.to ? ` (${fmtMonth(i.det!.period.to)})` : ''}`);
    const sel = todo.flatMap((i) => i.accts.filter((x) => x.inc)), created = sel.filter((x) => !x.account).length, updated = sel.length - created;
    update((d0) => {
      let d = d0;
      for (const i of todo) {
        const det = i.det!, asOf = statementDate(i.lines, det) || today(), ccy = det.currency;
        let id = i.account;
        if (!isCons(det)) {
          const closeBal = det.closing == null || !i.upd ? undefined : isCard(det) ? (i.kind === 'debt' ? det.closing : -det.closing) : det.closing;
          const own = d.accounts.find((a) => a.id === id), owner = det.holder && !own?.owner ? cleanAccountName(det.holder) : undefined; // an account without an owner gets the statement's holder
          ({ d, id } = upsertAccount(d, { id: id || undefined, name: i.name.trim() || tag(det), kind: i.kind, currency: ccy, amount: closeBal, asOf, accountNo: det.accountNo, owner, ...(id ? {} : { group: det.bank !== 'Unknown' ? det.bank : undefined, portfolio: portfolio !== 'all' && portfolio !== MAIN ? portfolio : undefined }) }));
          const txns: Txn[] = noTxn(det) ? [] : i.rows.filter((x) => x.inc).map(({ r, cat }) => ({ id: uid(), date: r.date, amount: r.amount, type: r.direction === 'in' ? 'income' : 'expense', category: cat, account: id, note: r.description, source: 'estatement' }));
          d = withTxns(d, txns);
        }
        for (const r of i.accts.filter((x) => x.inc)) {
          const k = ACC_KINDS[r.kind], a = r.a;
          ({ d } = upsertAccount(d, { id: r.account || undefined, name: r.name.trim() || defaultAccountName(a, det.bank), kind: k.kind, assetClass: k.assetClass, retype: true, currency: a.currency, amount: a.balance, avgRate: a.avgRate, asOf, accountNo: a.accountNo,
            group: r.group.trim() || undefined, owner: r.owner.trim() || undefined, portfolio: portfolio !== 'all' && portfolio !== MAIN ? portfolio : undefined, interestRate: a.rate, tenorMonths: a.tenorMonths, maturity: a.maturity, opened: a.issued?.slice(0, 4) }));
        }
        d = syncAccounts(d);
      }
      return d;
    }, 'statement');
    const acc = created + updated ? `${created ? `${created} account${created > 1 ? 's' : ''} created` : ''}${created && updated ? ', ' : ''}${updated ? `${updated} updated` : ''}` : '';
    toast([n ? `Imported ${n} transactions from ${names.length === 1 ? names[0] : `${names.length} statements`}` : '', acc, !n && !acc ? `Updated ${names.join(', ')}` : ''].filter(Boolean).join(' · '));
    onClose();
  };
  const total = ready.reduce((s, i) => s + willDo(i), 0);

  return (
    <Modal title="Import e-statement (PDF)" onClose={onClose} wide>
      <div className="card" style={{ borderStyle: 'dashed', textAlign: 'center', padding: items.length ? 14 : 28, cursor: 'pointer' }} role="button" tabIndex={0}
        onClick={() => fileIn.current?.click()} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); add(e.dataTransfer.files); }}>
        <FileUp size={items.length ? 22 : 30} color="var(--brand)" />
        <div style={{ fontWeight: 700, marginTop: 6 }}>Drop e-statement PDFs, or tap to choose</div>
        {!items.length && <div className="small muted mt-s">BCA, Mandiri, BRI, BNI, BSI, CIMB, Permata, Danamon, OCBC, DBS, Jenius, Jago, SeaBank, Mayapada, Panin, Maybank, Mega, UOB, HSBC, Citibank and credit cards. The PDF is read on this device (password-protected files are fine); nothing is uploaded.</div>}
      </div>
      <input ref={fileIn} type="file" accept=".pdf,application/pdf" multiple hidden onChange={(e) => { add(e.target.files); e.target.value = ''; }} />

      {items.map((i) => <div key={i.id} className="card mt" style={{ padding: 14 }}>
        <div className="row between"><b style={{ wordBreak: 'break-all' }}>{i.file.name}</b>
          <button className="btn ghost sm" aria-label="Remove file" onClick={() => setItems((l) => l.filter((x) => x.id !== i.id))}><X size={16} /></button></div>
        {i.status === 'reading' && <div className="small muted mt-s">Reading…</div>}
        {i.status === 'error' && <div className="small neg mt-s">{i.err}</div>}
        {i.status === 'password' && (
          <form className="row mt-s" onSubmit={(e) => { e.preventDefault(); load(i.id, i.file, i.pw); }}>
            <Lock size={16} /><input className="input" style={{ flex: '1 1 160px' }} type="password" autoFocus placeholder="PDF password (often your date of birth, e.g. 010190)" aria-label="PDF password" value={i.pw} onChange={(e) => patch(i.id, { pw: e.target.value })} />
            <button className="btn primary" type="submit" disabled={!i.pw}>Unlock</button>
            {i.wrong && <span className="small neg" style={{ flexBasis: '100%' }}>Wrong password, try again.</span>}
          </form>)}
        {i.status === 'ready' && i.det && <Review i={i} data={data} patch={(p) => patch(i.id, p)} setAccount={(a) => setAccount(i, a)} readAI={() => readAI(i)} canAI={!!(eng?.claude || eng?.api)} />}
      </div>)}

      {ready.length > 0 && <div className="row between mt">
        <div className="small muted">{total ? `${total} change${total > 1 ? 's' : ''} ready` : 'Nothing selected'}</div>
        <div className="row"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!total} onClick={doImport}>Import</button></div>
      </div>}
    </Modal>
  );
}

function Review({ i, data, patch, setAccount, readAI, canAI }: { i: Item; data: AppData; patch: (p: Partial<Item>) => void; setAccount: (id: string) => void; readAI: () => void; canAI: boolean }) {
  const d = i.det!, card = isCard(d), value = isValue(d), s = sums(i.rows.map((x) => x.r));
  const fmt = (n: number) => (d.currency === 'IDR' ? money(n) : `${d.currency} ${n.toLocaleString('en-US', { minimumFractionDigits: 2 })}`);
  const sel = i.rows.filter((x) => x.inc);
  const accts = data.accounts.filter((a) => (card ? a.kind === 'debt' : value ? a.kind === 'investment' : ['bank', 'ewallet', 'cash'].includes(a.kind)));
  const cons = isCons(d), lowConf = d.confidence === 'low' || (!i.rows.length && !i.accts.length);
  const setRow = (k: number, p: Partial<R>) => patch({ rows: i.rows.map((x, j) => (j === k ? { ...x, ...p } : x)) });
  const asOf = statementDate(i.lines, d) || today();
  const setAcct = (k: number, p: Partial<AR>) => patch({ accts: i.accts.map((x, j) => (j === k ? { ...x, ...p } : x)) });
  return <div className="mt-s">
    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
      <span className="pill info">{d.bank}</span><span className="pill">{{ savings: 'Savings / current', credit_card: 'Credit card', broker: 'Broker', fund: 'Mutual fund', consolidated: 'Consolidated statement', unknown: 'Unknown type' }[d.kind]}</span>
      {last4(d.accountNo) && <span className="pill">··{last4(d.accountNo)}</span>}<span className="pill">{d.currency}</span>
      {d.period.from && <span className="pill">{d.period.from} → {d.period.to}</span>}
      <span className={`pill ${d.confidence === 'high' ? 'good' : d.confidence === 'medium' ? 'warn' : 'bad'}`}>Confidence: {d.confidence}</span>
      {i.check?.ok != null && <span className={`pill ${i.check.ok ? 'good' : 'bad'}`}>{i.check.ok ? <><Check size={12} /> balances check</> : `balances do not match (${fmt(Math.abs(i.check.diff))} off)`}</span>}
      {i.ai && <span className="pill tip"><Sparkles size={12} /> read by Claude</span>}
    </div>
    <div className="small muted mt-s">{d.opening != null && <>{card ? 'Previous' : 'Opening'} {fmt(d.opening)} · </>}{d.closing != null && <>{value ? 'Value' : card ? 'New balance' : 'Closing'} {fmt(d.closing)}</>}{d.holder ? ` · ${d.holder}` : ''}</div>
    {lowConf && <div className="small mt-s" style={{ color: 'var(--warn)' }}>{i.rows.length || i.accts.length ? 'Some numbers could not be confirmed. Check the rows below' : cons ? 'No accounts were found.' : value ? '' : 'No transactions were found.'}{canAI && !value ? <> <button className="btn sm" onClick={readAI} disabled={!!i.busy}><Sparkles size={13} /> Read with Claude</button></> : null}</div>}
    {!lowConf && !value && canAI && <button className="btn sm mt-s" onClick={readAI} disabled={!!i.busy}><Sparkles size={13} /> Re-read with Claude</button>}
    {i.busy && <div className="small muted mt-s">{i.busy}</div>}{i.err && <div className="small neg mt-s">{i.err}</div>}

    {!cons && <div className="form mt" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
      <Field label={value ? 'Update account' : 'Into account'}>
        <select className="input" value={i.account} onChange={(e) => setAccount(e.target.value)}>
          <option value="">+ Create account</option>{accts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
      {!i.account && <Field label="New account name"><input className="input" value={i.name} onChange={(e) => patch({ name: e.target.value })} /></Field>}
      {!i.account && <Field label="New account type"><select className="input" value={i.kind} onChange={(e) => patch({ kind: e.target.value as AccountKind })}>
        <option value="bank">Bank</option><option value="debt">Credit card (debt)</option><option value="ewallet">E-wallet</option><option value="investment">Investment</option></select></Field>}
    </div>}
    {!cons && d.closing != null && <label className="row small mt-s" style={{ gap: 8, cursor: 'pointer' }}>
      <input type="checkbox" checked={i.upd} onChange={(e) => patch({ upd: e.target.checked })} />
      {value ? 'Update account value' : card ? 'Update outstanding balance' : 'Update account balance'} to {fmt(d.closing)} (as of {asOf})</label>}
    {value && <div className="small muted mt-s">Holdings are not read from broker statements yet: use Smart scan on a screenshot of the portfolio to import positions.</div>}

    {i.accts.length > 0 && <>
      <div className="small muted mt">Accounts found: {i.accts.filter((x) => x.inc).length} of {i.accts.length} selected{cons && ' · transactions in a consolidated statement are not imported (import each account\'s own e-statement for those)'}</div>
      <div className="scroll-x" style={{ maxHeight: 360, overflowY: 'auto' }}>
        <table><thead><tr><th></th><th>Account</th><th>Type</th><th>Ccy</th><th className="r">Balance</th><th className="r">Rate</th><th>Maturity</th><th>Bank / group</th><th>Owner</th><th>Action</th></tr></thead>
          <tbody>{i.accts.map((x, k) => {
            const a = x.a, ex = data.accounts.find((y) => y.id === x.account), fx = a.currency !== 'IDR';
            return <tr key={k} style={x.inc ? undefined : { opacity: 0.55 }}>
              <td><input type="checkbox" aria-label="Include account" checked={x.inc} onChange={(e) => setAcct(k, { inc: e.target.checked })} /></td>
              <td style={{ whiteSpace: 'nowrap' }}>{refOf(a.accountNo)}{a.branch && <div className="small muted">{a.branch}</div>}</td>
              <td><select className="input" style={{ padding: '3px 6px' }} aria-label="Account type" value={x.kind} onChange={(e) => setAcct(k, { kind: e.target.value as AccKind })}>
                {Object.entries(ACC_KINDS).map(([v, o]) => <option key={v} value={v}>{o.label}</option>)}</select>
                {a.tenorMonths != null && <div className="small muted">{fmtTenor(a.tenorMonths)}{a.autoRenew ? ' · auto-renew' : ''}</div>}</td>
              <td>{a.currency}</td>
              <td className="r" style={{ whiteSpace: 'nowrap' }}>{fx ? fmtFx(a.balance, a.currency) : money(a.balance)}{fx && <div className="small muted">{money(amountIdr({ currency: a.currency, rate: ex?.currency === a.currency ? ex.rate : undefined }, data.settings, a.balance))}</div>}</td>
              <td className="r">{a.rate != null ? `${a.rate}%` : ''}</td>
              <td style={{ whiteSpace: 'nowrap' }}>{a.maturity || ''}</td>
              <td><input className="input" style={{ padding: '3px 6px', minWidth: 90 }} aria-label="Bank / group" value={x.group} onChange={(e) => setAcct(k, { group: e.target.value })} /></td>
              <td><input className="input" style={{ padding: '3px 6px', minWidth: 80 }} aria-label="Owner" value={x.owner} onChange={(e) => setAcct(k, { owner: e.target.value })} /></td>
              <td style={{ minWidth: 150 }}>{ex ? <span className="pill good">Update {ex.name}</span> : <><span className="pill info">Create new</span>
                <input className="input" style={{ padding: '3px 6px', marginTop: 4 }} aria-label="New account name" value={x.name} onChange={(e) => setAcct(k, { name: e.target.value })} /></>}</td>
            </tr>; })}</tbody></table>
      </div></>}

    {!noTxn(d) && i.rows.length > 0 && <>
      <div className="small muted mt">{sel.length} of {i.rows.length} selected · in {fmt(s.in)} · out {fmt(s.out)}{i.rows.some((x) => x.dup) && ' · possible duplicates are unticked'}</div>
      <div className="scroll-x" style={{ maxHeight: 280, overflowY: 'auto' }}>
        <table><thead><tr><th></th><th>Date</th><th>Description</th><th>Category</th><th className="r">Amount</th></tr></thead>
          <tbody>{i.rows.map((x, k) => (
            <tr key={k} style={x.inc ? undefined : { opacity: 0.55 }}>
              <td><input type="checkbox" aria-label="Include" checked={x.inc} onChange={(e) => setRow(k, { inc: e.target.checked })} /></td>
              <td style={{ whiteSpace: 'nowrap' }}>{x.r.date}</td>
              <td style={{ minWidth: 180 }}>{x.r.description}{x.dup && <span className="pill warn" style={{ marginLeft: 6 }}>duplicate?</span>}</td>
              <td><select className="input" style={{ padding: '3px 6px', minWidth: 120 }} value={x.cat} onChange={(e) => setRow(k, { cat: e.target.value })}>
                {[...new Set([...(x.r.direction === 'in' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES), x.cat])].map((c) => <option key={c}>{c}</option>)}</select></td>
              <td className={`r ${x.r.direction === 'in' ? 'pos' : 'neg'}`} style={{ whiteSpace: 'nowrap' }}>{x.r.direction === 'in' ? '+' : '−'}{fmt(x.r.amount)}</td>
            </tr>))}</tbody></table>
      </div></>}
  </div>;
}
