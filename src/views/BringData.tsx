import { useEffect, useState } from 'react';
import { ArrowLeft, Cloud, FileUp, HardDrive, Lock, Sparkles } from 'lucide-react';
import { listUsers, loadVault, login, type Session, type UserRec } from '../lib/auth';
import { listCopies, openCopy, type Copy } from '../lib/sync';
import { emptyData } from '../lib/store';
import { demoData } from '../lib/demo';
import { RestoreBackupButton } from '../components/Backup';
import { Logo } from '../components/ui';
import { Avatar, PwInput } from './Login';
import type { AppData } from '../lib/types';

export interface Local { user: UserRec; session: Session }
type Step = 'menu' | 'device' | 'cloud';

/** The server has no FinPlan data for this account yet: bring it from this device, a backup file or an older cloud copy, or start new. */
export default function BringData({ email, onData, onSignOut }: { email: string; onData: (d: AppData, from?: Local) => Promise<void>; onSignOut: () => void }) {
  const [step, setStep] = useState<Step>('menu');
  const [pw, setPw] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [user, setUser] = useState<UserRec>();
  const [copies, setCopies] = useState<Copy[] | null>(null); const [copy, setCopy] = useState<Copy>();
  const users = listUsers();
  const run = async (fn: () => Promise<void>) => { setBusy(true); setErr(''); try { await fn(); } catch (e: any) { setErr(e?.message || String(e)); } setBusy(false); };
  const go = (s: Step) => { setStep(s); setPw(''); setErr(''); };
  useEffect(() => { if (step === 'cloud' && !copies) run(async () => setCopies(await listCopies())); }, [step]);

  const fromDevice = () => run(async () => {
    const session = await login(user!.id, pw);
    const d = await loadVault(session); if (!d) throw new Error(`${user!.name} has no data on this device`);
    await onData(d, { user: session.user, session });
  });
  const fromCopy = () => run(async () => onData(await openCopy(copy!, pw)));
  const Back = () => <button className="btn ghost mt-s" style={{ width: '100%' }} onClick={() => go('menu')}><ArrowLeft size={16} /> Back</button>;
  const Opt = ({ icon: I, title, sub, onClick }: { icon: typeof Cloud; title: string; sub: string; onClick: () => void }) => (
    <button className="item btn ghost" disabled={busy} style={{ width: '100%', justifyContent: 'flex-start', border: '1px solid var(--line)', marginBottom: 8, padding: 10 }} onClick={onClick}>
      <I size={20} /><div style={{ textAlign: 'left' }}><div style={{ fontWeight: 700 }}>{title}</div><div className="small muted">{sub}</div></div></button>);

  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 16 }}>
      <div className="card" style={{ width: 'min(480px, 100%)', padding: 26 }}>
        <div className="row" style={{ marginBottom: 14 }}><Logo size={36} /><div><div style={{ fontWeight: 800, fontSize: 20 }}>Bring your data</div><div className="small muted">{email} · nothing on the server yet</div></div></div>

        {step === 'menu' && (<>
          <p className="small muted" style={{ marginTop: 0 }}>FinPlan keeps your data on your server, so every device sees the same thing. Where is your data now?</p>
          {users.length > 0 && <Opt icon={HardDrive} title="From this device" sub={`${users.length} FinPlan user${users.length > 1 ? 's' : ''} found in this browser`} onClick={() => { setUser(users.length === 1 ? users[0] : undefined); go('device'); }} />}
          <Opt icon={Cloud} title="From my FinPlan Cloud copy" sub="The encrypted copy older versions synced; needs its sync password" onClick={() => go('cloud')} />
          <div className="row" style={{ marginBottom: 8 }}><FileUp size={18} /><div className="grow small">From a backup file (finplan-backup-….json or .fpbak)</div>
            <RestoreBackupButton className="btn sm" onRestore={(d) => run(() => onData(d))} /></div>
          <hr style={{ border: 0, borderTop: '1px solid var(--line)', margin: '12px 0' }} />
          <div className="row">
            <button className="btn primary" disabled={busy} onClick={() => run(() => onData(emptyData()))}>Start fresh</button>
            <button className="btn" disabled={busy} onClick={() => run(() => onData(demoData()))}><Sparkles size={16} /> Explore with demo data</button>
          </div>
        </>)}

        {step === 'device' && (<>
          {!user ? users.map((u) => (
            <button key={u.id} className="item btn ghost" style={{ width: '100%', justifyContent: 'flex-start', border: '1px solid var(--line)', marginBottom: 8, padding: 10 }} onClick={() => setUser(u)}>
              <Avatar u={u} /><div style={{ textAlign: 'left' }}><div style={{ fontWeight: 700 }}>{u.name}</div><div className="small muted">{u.email || ''}</div></div></button>
          )) : (<>
            <div className="row" style={{ marginBottom: 10 }}><Avatar u={user} /><div><div style={{ fontWeight: 700 }}>{user.name}</div><div className="small muted">Enter this user's password on this device</div></div></div>
            <PwInput value={pw} onChange={setPw} placeholder="Password" autoFocus onEnter={() => !busy && pw && fromDevice()} />
            <button className="btn primary mt" style={{ width: '100%' }} disabled={busy || !pw} onClick={fromDevice}><Lock size={16} /> {busy ? 'Uploading…' : 'Unlock and upload to my server'}</button>
          </>)}
          <Back />
        </>)}

        {step === 'cloud' && (<>
          {!copies ? <div className="small muted">{busy ? 'Looking for copies…' : 'Could not list copies.'}</div>
            : !copies.length ? <div className="small muted">No encrypted copy found for this sign-in.</div>
            : copies.map((c) => (
              <button key={c.file.id} className="item btn ghost" style={{ width: '100%', justifyContent: 'flex-start', border: `1px solid ${copy?.file.id === c.file.id ? 'var(--brand)' : 'var(--line)'}`, marginBottom: 8, padding: 10 }} onClick={() => { setCopy(c); setErr(''); }}>
                <Avatar u={{ name: c.file.appProperties.accountName || 'FinPlan', color: '#0f766e' }} />
                <div style={{ textAlign: 'left' }}><div style={{ fontWeight: 700 }}>{c.file.appProperties.accountName || 'FinPlan (older copy)'}</div>
                  <div className="small muted">{c.label} · last saved by {c.file.appProperties.device || 'another device'} · {new Date(c.file.modifiedTime).toLocaleDateString()}</div></div></button>))}
          {copy && (<>
            <label className="field">Sync password<PwInput value={pw} onChange={setPw} placeholder="The sync password you chose when turning sync on" autoFocus onEnter={() => !busy && pw && fromCopy()} /></label>
            <button className="btn primary mt-s" style={{ width: '100%' }} disabled={busy || !pw} onClick={fromCopy}><Lock size={16} /> {busy ? 'Decrypting…' : 'Decrypt and upload to my server'}</button>
          </>)}
          <Back />
        </>)}

        {err && <div className="small neg mt-s">{err}</div>}
        <div className="small muted mt"><a href="#" onClick={(e) => { e.preventDefault(); onSignOut(); }}>Use another account</a></div>
      </div>
    </div>
  );
}
