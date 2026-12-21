/** Settings → Security: this account's passkeys, security rules (with the secure defaults), recovery codes and recent sign-ins. Server: /api/passkey, /api/security, /api/recovery/*. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Fingerprint, Plus, ShieldCheck } from 'lucide-react';
import { Card, toast } from './ui';
import { useIntent } from '../lib/intent';
import { downloadText } from '../lib/holdings';
import { biometricLabel, listPasskeys, passkeyError, registerPasskey, removePasskey, renamePasskey, usePasskeySupport, type PasskeyInfo } from '../lib/passkey';
import { getSecurity, newRecoveryCodes, putSecurity, RULE_TEXT, setIdleMin, type Rules, type SecurityInfo } from '../lib/security';

const day = (t: number | null) => (t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : 'never');
const when = (t: number) => `${day(t)} ${new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
const METHOD: Record<string, string> = { password: 'password', passkey: 'passkey', recovery: 'recovery code' };

export function PasskeyCard() {
  const supported = usePasskeySupport(), top = useRef<HTMLDivElement>(null);
  const [keys, setKeys] = useState<PasskeyInfo[]>([]); const [sec, setSec] = useState<SecurityInfo | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null); const [busy, setBusy] = useState(false);
  const [rename, setRename] = useState<{ id: string; name: string } | null>(null);

  const load = useCallback(() => Promise.all([listPasskeys(), getSecurity()]).then(([k, s]) => { setKeys(k); setSec(s); setIdleMin(s.idleEffective); }, (e) => toast(e?.message || 'Could not load security settings')), []);
  useEffect(() => { load(); }, [load]);
  const act = async (fn: () => Promise<unknown>, ok?: string) => { setBusy(true); try { await fn(); if (ok) toast(ok); await load(); } catch (e: any) { const m = passkeyError(e); if (m) toast(m); } setBusy(false); };
  const add = () => act(() => registerPasskey(), 'Passkey added');
  useIntent(['security'], (i) => { top.current?.scrollIntoView({ block: 'start' }); if (i.t === 'security' && i.add && supported) add(); }); // spotlight: "Security settings", "Add passkey"

  const setRule = (p: Partial<Rules>) => act(async () => { const r = await putSecurity(p); setIdleMin(r.idleEffective); });
  const makeCodes = () => act(async () => setCodes((await newRecoveryCodes()).codes));
  const saveCodes = () => downloadText('finplan-recovery-codes.txt', `FinPlan recovery codes (${new Date().toISOString().slice(0, 10)})\nEach code works once. Keep this file private.\n\n${codes!.join('\n')}\n`, 'text/plain');
  if (!sec) return <Card title={<><ShieldCheck size={17} style={{ verticalAlign: -3 }} /> Sign-in security</>}><div ref={top} /><div className="small muted">Loading…</div></Card>;
  const r = sec.rules;

  return (
    <Card title={<><ShieldCheck size={17} style={{ verticalAlign: -3 }} /> Sign-in security</>} action={supported ? <button className="btn sm primary" disabled={busy} onClick={add}><Plus size={14} /> Add passkey</button> : undefined}>
      <div ref={top} />
      <div className="small muted" style={{ margin: '0 0 6px' }}>Passkeys</div>
      {keys.length === 0 && <p className="small" style={{ marginTop: 0 }}>No passkey yet. {supported ? `Add one to sign in with ${biometricLabel()} instead of typing your password.` : 'This browser has no Face ID / fingerprint / screen-lock sign-in available.'}</p>}
      {keys.map((k) => (
        <div key={k.id} className="row" style={{ justifyContent: 'space-between', padding: '6px 0', borderTop: '1px solid var(--line)' }}>
          <div style={{ minWidth: 0 }}>
            {rename?.id === k.id ? <input className="input" autoFocus value={rename.name} onChange={(e) => setRename({ id: k.id, name: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') act(async () => { await renamePasskey(k.id, rename.name); setRename(null); }); if (e.key === 'Escape') setRename(null); }} />
              : <b style={{ overflowWrap: 'anywhere' }}><Fingerprint size={14} style={{ verticalAlign: -2 }} /> {k.name}</b>} <span className={`pill ${k.backed_up ? 'good' : ''}`}>{k.backed_up ? 'synced' : 'this device only'}</span>
            <div className="small muted">Added {day(k.created_at)} · last used {day(k.last_used)}</div>
          </div>
          <div className="row">
            <button className="btn sm" disabled={busy} onClick={() => (rename?.id === k.id ? act(async () => { await renamePasskey(k.id, rename.name); setRename(null); }) : setRename({ id: k.id, name: k.name }))}>{rename?.id === k.id ? 'Save' : 'Rename'}</button>
            <button className="btn sm danger" disabled={busy} onClick={() => confirm(`Remove “${k.name}”? You will no longer be able to sign in with it.`) && act(() => removePasskey(k.id), 'Passkey removed')}>Remove</button>
          </div>
        </div>
      ))}

      <div className="small muted" style={{ margin: '14px 0 4px' }}>Rules <span className="muted">(secure defaults are on)</span></div>
      {RULE_TEXT.map((x) => (
        <label key={x.key} className="row" style={{ alignItems: 'flex-start', gap: 10, padding: '5px 0', flexWrap: 'nowrap' }}>
          <input type="checkbox" checked={r[x.key]} disabled={busy} onChange={(e) => setRule({ [x.key]: e.target.checked })} style={{ marginTop: 3 }} />
          <span><b style={{ fontWeight: 600 }}>{x.label}</b>{r[x.key] === sec.defaults[x.key] ? '' : ' · changed'}<div className="small muted">{x.hint}</div></span>
        </label>
      ))}
      <label className="field" style={{ marginTop: 6 }}>Sign out after being idle for
        <select className="input" value={r.idleMinutes} disabled={busy} onChange={(e) => setRule({ idleMinutes: Number(e.target.value) })}>{sec.idleChoices.map((m) => <option key={m} value={m}>{m} minutes</option>)}</select>
        <span className="small muted">{sec.idleEffective < r.idleMinutes ? `This server allows at most ${sec.idleMax} minutes, so ${sec.idleEffective} applies.` : `Currently ${sec.idleEffective} minutes (default ${sec.defaults.idleMinutes}).`}</span></label>

      <div className="small muted" style={{ margin: '14px 0 4px' }}>Recovery codes</div>
      <p className="small" style={{ marginTop: 0 }}>{sec.recoveryLeft ? `${sec.recoveryLeft} of 10 codes left.` : 'No codes yet.'} Each code signs you in once if you lose your device. Generating new codes cancels the old ones.</p>
      {codes && (
        <div className="card" style={{ padding: 12, margin: '8px 0' }}>
          <div className="small" style={{ marginBottom: 6 }}><b>Save these now. They are shown only once.</b></div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 4, fontFamily: 'ui-monospace, monospace' }}>{codes.map((c) => <span key={c}>{c}</span>)}</div>
          <div className="row mt-s"><button className="btn sm primary" onClick={saveCodes}><Download size={14} /> Download .txt</button><button className="btn sm" onClick={() => setCodes(null)}>I saved them</button></div>
        </div>
      )}
      <button className="btn sm" disabled={busy} onClick={makeCodes}>{sec.recoveryLeft ? 'Generate new codes' : 'Generate recovery codes'}</button>

      <div className="small muted" style={{ margin: '14px 0 4px' }}>Recent sign-ins</div>
      {sec.recent.map((s) => (
        <div key={s.at} className="small row" style={{ justifyContent: 'space-between', padding: '2px 0' }}>
          <span>{s.device}{s.current ? ' · this session' : ''}{s.isNew ? ' · new device' : ''}</span><span className="muted">{METHOD[s.method] || s.method} · {when(s.at)}</span>
        </div>
      ))}
    </Card>
  );
}
