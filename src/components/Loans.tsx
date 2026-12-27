import { Table } from './layout';
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronRight, FileText, HandCoins, Plus, Trash2 } from 'lucide-react';
import type { ViewProps } from '../App';
import type { Account, AppData } from '../lib/types';
import { fmtDate, money, today } from '../lib/format';
import { fmtFx, isFx } from '../lib/fx';
import { dueLabel, loansOf, recordPayment, type Direction, type LoanRow } from '../lib/loans';
import { Card, Field, Modal, MoneyInput, Progress, toast } from './ui';
import { useSelection } from '../lib/useSelection';
import { exportActions, PickModal, SelBox, SelectionBar, SelScope, TableTools, type BarAction } from './SelectionBar';
import { loansSpec } from '../lib/tableSpecs';
import { assignPortfolio, portfolioList } from '../lib/portfolios';
import { downloadLoanDoc, loanDocModel, loanSeq, type DocKind, type DocLang } from '../lib/loanDocs';

/** An amount in the loan's own currency. */
const amt = (a: Account, n: number) => (isFx(a) ? fmtFx(n, a.currency) : money(n));
const OwnerTag = ({ a }: { a: Account }) => (a.owner ? <> <span className="ccy-tag" title="Pemilik">{a.owner}</span></> : null);

/** Portfolio → Loans: money I lent (piutang) and money I borrowed (utang), with repayment progress, due dates and "Record payment". */
export function LoansCard({ data, update, focusId, onEdit, onNew }: { data: AppData; update: ViewProps['update']; focusId?: string; onEdit: (a: Account) => void; onNew: (d: Direction) => void }) {
  const L = useMemo(() => loansOf(data.accounts), [data.accounts]);
  const [open, setOpen] = useState<Set<string>>(() => new Set(focusId ? [focusId] : []));
  const [pay, setPay] = useState<string | null>(null);
  useEffect(() => {
    if (!focusId) return;
    setOpen((o) => new Set(o).add(focusId));
    setTimeout(() => document.querySelector(`[data-loan-id="${focusId}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 50);
  }, [focusId]);
  const toggle = (id: string) => setOpen((o) => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const payRow = [...L.to.rows, ...L.from.rows, ...L.cards.rows].find((r) => r.id === pay);
  const any = L.to.rows.length + L.from.rows.length + L.cards.rows.length > 0;
  const sel = useSelection(useMemo(() => [...L.to.rows, ...L.from.rows, ...L.cards.rows].map((r) => r.id), [L]));
  const [ask, setAsk] = useState(false);
  const [doc, setDoc] = useState<DocRequest | null>(null);
  const build = (ids: Set<string> | null) => loansSpec(data, ids);
  const del = () => {
    if (!confirm(`Delete ${sel.count} loan${sel.count === 1 ? '' : 's'} (and their payment history)? This cannot be undone.`)) return;
    const ids = new Set(sel.selected); update((d) => ({ ...d, accounts: d.accounts.filter((a) => !ids.has(a.id)) })); toast(`Deleted ${ids.size} loan${ids.size === 1 ? '' : 's'}`); sel.clear();
  };
  const actions: BarAction[] = [{ key: 'pf', label: 'Move to portfolio…', onClick: () => setAsk(true) }, ...exportActions(sel, build), { key: 'del', label: 'Delete', icon: <Trash2 size={14} />, danger: true, onClick: del }];

  const section = ({ title, hint, rows, total, dir, tone }: { title: string; hint: string; rows: LoanRow[]; total: number; dir?: Direction; tone: 'pos' | 'neg' }) => (
    <div className="mt">
      <div className="row between" style={{ alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
        <div><b>{title}</b> <span className="muted small">{rows.length}</span><div className="small muted">{hint}</div></div>
        <div className="row" style={{ gap: 8, alignItems: 'center' }}>
          <b className={tone}>{tone === 'neg' && total ? '−' : ''}{money(total)}</b>
          {dir && <button className="btn sm" onClick={() => onNew(dir)}><Plus size={14} /> Loan {dir === 'to' ? 'to someone' : 'from someone'}</button>}
        </div>
      </div>
      {rows.length ? (
        <div className="scroll-x"><Table primary={3} className="table loans">
          <thead><tr><th className="sel-col"><input type="checkbox" className="sel-box" aria-label={`Select all ${title}`} ref={(el) => { if (el) el.indeterminate = rows.some((r) => sel.isSel(r.id)) && !rows.every((r) => sel.isSel(r.id)); }} checked={rows.every((r) => sel.isSel(r.id))} onChange={() => sel.toggleGroup(rows.map((r) => r.id))} /></th><th>{dir === 'to' ? 'Borrower' : 'Lender'}</th><th className="r hide-m">Principal</th><th className="r">Outstanding</th><th className="r hide-m">Rate</th><th className="hide-m">Start</th><th>Due</th><th>Repaid</th><th /></tr></thead>
          <tbody>{rows.map((r) => {
            const a = r.account, isOpen = open.has(r.id), st = r.due$.status;
            return (
              <Fragment key={r.id}>
                <tr className={`loan-row ${sel.isSel(r.id) ? 'picked' : ''}`} data-loan-id={r.id} aria-expanded={isOpen} style={{ cursor: 'pointer' }} onClick={() => toggle(r.id)} {...sel.press(r.id)}>
                  <td className="sel-col"><SelBox sel={sel} id={r.id} label={r.counterparty} /></td>
                  <td><ChevronRight size={13} style={isOpen ? { transform: 'rotate(90deg)' } : undefined} /> <b>{r.counterparty}</b><OwnerTag a={a} />{r.counterparty !== a.name && <div className="small muted" style={{ paddingLeft: 17 }}>{a.name}</div>}</td>
                  <td className="r hide-m" style={{ whiteSpace: 'nowrap' }}>{r.principal != null ? amt(a, r.principal) : <span className="muted">—</span>}</td>
                  <td className={`r ${tone}`} style={{ whiteSpace: 'nowrap' }}><b>{amt(a, r.outstanding)}</b>{isFx(a) && <div className="small muted">≈ {money(a.balance)}</div>}</td>
                  <td className="r hide-m">{r.rate ? `${r.rate}%` : <span className="muted">—</span>}</td>
                  <td className="small hide-m" style={{ whiteSpace: 'nowrap' }}>{r.start ? fmtDate(r.start) : <span className="muted">—</span>}</td>
                  <td className="small" style={{ whiteSpace: 'nowrap' }}>{r.due ? <span className={st === 'overdue' ? 'neg' : st === 'soon' ? 'warn-text' : ''} style={st === 'overdue' || st === 'soon' ? { fontWeight: 600 } : undefined}>{fmtDate(r.due)}{dueLabel(r) && <div className="small">{dueLabel(r)}</div>}</span> : <span className="muted">—</span>}</td>
                  <td style={{ minWidth: 70 }}>{r.repaid != null ? <><Progress value={r.repaid} tone="none" /><div className="small muted">{Math.round(r.repaid * 100)}%</div></> : <span className="muted small">—</span>}</td>
                  <td className="r" style={{ whiteSpace: 'nowrap' }}>
                    <button className="btn sm" disabled={r.outstanding <= 0} onClick={(e) => { e.stopPropagation(); setPay(r.id); }}>Record payment</button>
                    {!r.card && <> <DocMenu label="Perjanjian" aria={`Perjanjian ${r.counterparty}`} items={FORMATS.map(([kind, l]) => [l, () => setDoc({ kind, account: a, direction: r.direction })])} /></>}
                  </td>
                </tr>
                {isOpen && <tr className="loan-detail"><td colSpan={9} style={{ background: 'var(--bg)' }}>
                  <div className="row between" style={{ alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
                    <div className="small" style={{ minWidth: 200 }}>
                      {a.loan?.note && <div style={{ marginBottom: 4 }}>{a.loan.note}</div>}
                      <div className="muted">{[r.principal != null ? `Principal ${amt(a, r.principal)}` : '', r.repaid != null ? `repaid ${amt(a, r.principal! - r.outstanding)}` : '', r.rate ? `${r.rate}%/yr` : ''].filter(Boolean).join(' · ') || 'No principal recorded: edit the loan to track progress.'}</div>
                    </div>
                    <button className="btn sm" onClick={() => onEdit(a)}>Edit loan</button>
                  </div>
                  <div className="small" style={{ fontWeight: 700, margin: '8px 0 2px' }}>Payment history</div>
                  {r.payments.length ? r.payments.map((p) => (
                    <div key={p.id} className="row between small" style={{ padding: '2px 0' }}><span>{fmtDate(p.date)}{p.note ? ` · ${p.note}` : ''}</span><b className={r.direction === 'to' ? 'pos' : ''}>{r.direction === 'to' ? '+' : '−'}{amt(a, p.amount)}</b></div>
                  )) : <div className="small muted">No payments recorded yet.</div>}
                </td></tr>}
              </Fragment>
            );
          })}</tbody>
        </Table></div>
      ) : <div className="empty small">{dir === 'to' ? 'Nobody owes you money yet.' : dir === 'from' ? 'No loans recorded.' : ''}</div>}
    </div>
  );

  return (
    <Card title={<span className="row" style={{ gap: 6, alignItems: 'center' }}><HandCoins size={17} /> Loans</span>} className="mt"
      action={<span className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}><TableTools sel={sel} build={build} /><DocMenu label="Template kosong" items={(['to', 'from'] as const).flatMap((d) => FORMATS.map(([kind, l]): DocItem => [`Loan ${d === 'to' ? 'given' : 'taken'} · ${l}`, () => setDoc({ kind, account: null, direction: d })]))} /><span className="small"><span className="muted">Lent</span> <b className="pos">{money(L.to.total, true)}</b> · <span className="muted">Borrowed</span> <b className="neg">{money(L.borrowed, true)}</b> · <span className="muted">Net</span> <b className={L.net < 0 ? 'neg' : 'pos'}>{L.net < 0 ? '−' : ''}{money(Math.abs(L.net), true)}</b></span></span>}>
      <SelScope sel={sel}>
      <SelectionBar sel={sel} noun="Loans" actions={actions} />
      <div className="small muted" style={{ marginTop: -6 }}>Money you lent (piutang) counts as an asset, money you borrowed (utang) as a debt. Net = lent − borrowed{L.cards.rows.length ? ' (credit cards included)' : ''}. Record each repayment and the outstanding balance follows.</div>
      {section({ title: 'Loans to others (piutang)', hint: 'They owe you', rows: L.to.rows, total: L.to.total, dir: 'to', tone: 'pos' })}
      {section({ title: 'Loans from others (utang)', hint: 'You owe them: banks, leasing, people', rows: L.from.rows, total: L.from.total, dir: 'from', tone: 'neg' })}
      {L.cards.rows.length > 0 && section({ title: 'Cards & paylater', hint: 'Credit cards and pay-later lines', rows: L.cards.rows, total: L.cards.total, tone: 'neg' })}
      {!any && <div className="empty mt">Record money you lent to someone (piutang) or borrowed (utang). Existing debts from Portfolio show up here too.</div>}
      </SelScope>
      {doc && <LoanDocModal req={doc} data={data} update={update} onClose={() => setDoc(null)} />}
      {ask && <PickModal title="Move to portfolio" label="Portfolio" options={portfolioList(data.settings).map((p) => [p.id, p.name])} confirm="Move" onClose={() => setAsk(false)} onApply={(pid) => { const ids = new Set(sel.selected); update((d) => ({ ...d, accounts: assignPortfolio(d.accounts, ids, pid) })); toast(`Moved ${ids.size} loan${ids.size === 1 ? '' : 's'}`); sel.clear(); }} />}
      {payRow && <PaymentModal row={payRow} data={data} update={update} onClose={() => setPay(null)} />}
    </Card>
  );
}

/** "Record payment": amount + date; reduces the outstanding balance and keeps the history. Optionally also adds a transaction. */
function PaymentModal({ row, data, update, onClose }: { row: LoanRow; data: AppData; update: ViewProps['update']; onClose: () => void }) {
  const a = row.account, to = row.direction === 'to';
  const [amount, setAmount] = useState(!to && a.monthlyPayment && !isFx(a) ? Math.min(a.monthlyPayment, row.outstanding) : 0);
  const [date, setDate] = useState(today());
  const [note, setNote] = useState('');
  const accts = data.accounts.filter((x) => ['bank', 'ewallet', 'cash'].includes(x.kind) && !x.synced);
  const [addTxn, setAddTxn] = useState(false);
  const [acct, setAcct] = useState(accts[0]?.id || '');
  const left = Math.max(0, row.outstanding - amount);
  const save = () => {
    if (!(amount > 0)) return toast('Enter the amount');
    update((d) => recordPayment(d, a.id, { amount, date, note, ...(addTxn && acct ? { txn: { account: acct } } : {}) }));
    toast(`${to ? 'Payment received' : 'Payment made'}: ${amt(a, amount)} · outstanding ${amt(a, left)}${addTxn && acct ? ' · added to Transactions' : ''}`);
    onClose();
  };
  return (
    <Modal title={`Record payment · ${row.counterparty}`} onClose={onClose}>
      <div className="form">
        <Field label={`${to ? 'Amount received' : 'Amount paid'}${isFx(a) ? ` (${a.currency})` : ''}`} full>
          {isFx(a)
            ? <input className="input" inputMode="decimal" autoFocus aria-label="Amount" value={amount || ''} onChange={(e) => setAmount(Number(e.target.value.replace(/[^\d.]/g, '')) || 0)} />
            : <MoneyInput value={amount} onChange={setAmount} autoFocus />}
          <div className="small muted mt-xs">Outstanding now {amt(a, row.outstanding)} → after this {amt(a, left)}{left === 0 ? ' (fully repaid)' : ''}</div></Field>
        <Field label="Date"><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Note"><input className="input" value={note} placeholder="optional" onChange={(e) => setNote(e.target.value)} /></Field>
        {accts.length > 0 && <div className="full">
          <label className="row small" style={{ gap: 8, cursor: 'pointer', alignItems: 'center' }}><input type="checkbox" checked={addTxn} onChange={(e) => setAddTxn(e.target.checked)} /> Also add to Transactions</label>
          {addTxn && <Field label={to ? 'Received into' : 'Paid from'}><select className="input" value={acct} onChange={(e) => setAcct(e.target.value)}>{accts.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>}
          {addTxn && <div className="small muted">{to ? 'Added as a transfer (repaying a loan is not income).' : 'Added as a “Debt Payment” expense.'} Balances are not changed by transactions: update the bank account yourself.</div>}
        </div>}
      </div>
      <div className="row between mt"><span /><div className="row"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Save payment</button></div></div>
    </Modal>
  );
}

const FORMATS: [DocKind, string][] = [['docx', 'Word (.docx)'], ['pdf', 'PDF'], ['xlsx', 'Excel']];
type DocItem = [string, () => void];
type DocRequest = { kind: DocKind; account: Account | null; direction: Direction };

/** A small drop-down. Drawn on the page body so the scrolling table does not clip it; its clicks never reach the row. */
function DocMenu({ label, aria, items }: { label: string; aria?: string; items: DocItem[] }) {
  const [at, setAt] = useState<{ top?: number; bottom?: number; right: number } | null>(null);
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  const open = (el: HTMLElement) => {
    const b = el.getBoundingClientRect(), up = b.bottom + 44 * items.length + 24 > window.innerHeight && b.top > window.innerHeight / 2;
    setAt({ right: Math.max(8, Math.min(window.innerWidth - b.right, window.innerWidth - 240)), ...(up ? { bottom: window.innerHeight - b.top + 6 } : { top: b.bottom + 6 }) });
  };
  const overlay: ReactNode = at && (
    <span onClick={stop} onPointerDown={stop} onKeyDown={(e) => { if (e.key === 'Escape') setAt(null); }}>
      <div className="menu-backdrop" onClick={() => setAt(null)} />
      <div className="menu" role="menu" style={{ position: 'fixed', top: at.top ?? 'auto', bottom: at.bottom, right: at.right, maxHeight: '70vh', overflowY: 'auto' }}>
        {items.map(([l, run]) => <button key={l} role="menuitem" onClick={() => { setAt(null); run(); }}><FileText size={15} /> {l}</button>)}
      </div>
    </span>
  );
  return (
    <span onClick={stop} onPointerDown={stop}>
      <button className="btn sm" aria-label={aria} aria-haspopup="menu" aria-expanded={!!at} onClick={(e) => (at ? setAt(null) : open(e.currentTarget))}>{label} <ChevronDown size={13} /></button>
      {overlay && createPortal(overlay, document.body)}
    </span>
  );
}

/** Check or fill in the details before a loan agreement is made. */
function LoanDocModal({ req, data, update, onClose }: { req: DocRequest; data: AppData; update: ViewProps['update']; onClose: () => void }) {
  const { account, direction, kind } = req;
  const [f, setF] = useState(() => {
    const m = loanDocModel(account, data.settings, { direction });
    return {
      lang: 'id' as DocLang, place: m.place, date: m.date ?? '',
      lenderName: m.lender.name ?? '', lenderAddress: m.lender.address ?? '', borrowerName: m.borrower.name ?? '', borrowerAddress: m.borrower.address ?? '',
      interest: m.rate == null ? '' : String(m.rate), installments: m.installments == null ? '' : String(m.installments), penalty: '', collateral: '',
    };
  });
  const [busy, setBusy] = useState(false);
  const input = (key: keyof typeof f, label: string, o: { type?: string; full?: boolean; placeholder?: string; mode?: 'decimal' | 'numeric' } = {}) => (
    <Field label={label} full={o.full}><input className="input" aria-label={label} type={o.type} inputMode={o.mode} placeholder={o.placeholder} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })} /></Field>
  );
  const num = (s: string) => (s.trim() && isFinite(Number(s.replace(',', '.'))) ? Number(s.replace(',', '.')) : undefined);
  const make = async () => {
    setBusy(true);
    try {
      const m = loanDocModel(account, data.settings, {
        lang: f.lang, direction, seq: account ? loanSeq(data, account.id) : undefined, place: f.place, date: f.date,
        lender: { name: f.lenderName, address: f.lenderAddress }, borrower: { name: f.borrowerName, address: f.borrowerAddress },
        interest: num(f.interest), installments: num(f.installments), penalty: f.penalty, collateral: f.collateral,
      });
      const name = await downloadLoanDoc(m, kind);
      // remember the place and your own address for next time (never an identity number)
      const address = (direction === 'to' ? f.lenderAddress : f.borrowerAddress).trim();
      update((d) => ({ ...d, settings: { ...d.settings, loanDoc: { place: f.place.trim() || d.settings.loanDoc?.place, address: address || d.settings.loanDoc?.address } } }));
      toast(`Saved ${name}`); onClose();
    } catch (e) { console.error(e); toast('Could not make the file'); setBusy(false); }
  };
  return (
    <Modal title={`Perjanjian · ${account ? (account.loan?.counterparty || account.name) : `blank, loan ${direction === 'to' ? 'given' : 'taken'}`}`} onClose={onClose}>
      <div className="form">
        <Field label="Language"><select className="input" aria-label="Language" value={f.lang} onChange={(e) => setF({ ...f, lang: e.target.value as DocLang })}><option value="id">Bahasa Indonesia</option><option value="en">English</option></select></Field>
        {input('date', 'Date', { type: 'date' })}
        {input('place', 'Place', { full: true, placeholder: 'e.g. Surabaya' })}
        {input('lenderName', `Pihak Pertama (lender${direction === 'to' ? ', you' : ''})`)}
        {input('lenderAddress', 'Lender address')}
        {input('borrowerName', `Pihak Kedua (borrower${direction === 'from' ? ', you' : ''})`)}
        {input('borrowerAddress', 'Borrower address')}
        {input('interest', 'Interest % per year', { mode: 'decimal', placeholder: '0 = no interest' })}
        {input('installments', 'Instalments', { mode: 'numeric', placeholder: '1 = one payment' })}
        {input('penalty', 'Late penalty % per day', { mode: 'decimal', placeholder: 'blank line' })}
        {input('collateral', 'Jaminan (collateral)', { placeholder: 'optional' })}
      </div>
      <div className="small muted mt-s">NIK stays a blank line to write by hand. Template only: have a notary or legal expert check it before signing.</div>
      <div className="row between mt"><span /><div className="row" style={{ gap: 8 }}><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={make}>{busy ? 'Making…' : `Download ${FORMATS.find(([k]) => k === kind)![1]}`}</button></div></div>
    </Modal>
  );
}
