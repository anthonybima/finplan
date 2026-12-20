/** The passkey pieces that sit around the app: sign-in button, step-up prompt, "use Face ID next time" offer, new-device notice. Server: server/server.mjs (passkeys). */
import { useEffect, useRef, useState } from 'react';
import { Fingerprint, KeyRound } from 'lucide-react';
import * as Srv from '../lib/serverCloud';
import { abortPasskey, biometricLabel, conditionalAvailable, declinePrompt, hasPasskeyHere, listPasskeys, passkeyError, passkeyLogin, passkeySupported, promptDeclined, registerPasskey, stepUpWithPasskey, stepUpWithPassword, usePasskeySupport } from '../lib/passkey';
import { ackSignIns, getSecurity, setIdleMin, type SignInRec } from '../lib/security';
import { Modal, toast } from './ui';

/** "Sign in with Face ID / Touch ID" (only where passkeys work). `focus` = the keyboard lands here (after an idle sign-out: one tap to get back in). */
export function PasskeyButton({ onDone, focus }: { onDone: (email: string) => void; focus?: boolean }) {
  const ok = usePasskeySupport(), ref = useRef<HTMLButtonElement>(null), [busy, setBusy] = useState(false);
  useEffect(() => { if (ok && focus) ref.current?.focus(); }, [ok, focus]);
  // the email field's autofill also offers the passkey (conditional mediation); leaving the screen cancels the wait
  useEffect(() => {
    let off = false;
    conditionalAvailable().then((c) => { if (c && !off) passkeyLogin(true).then((e) => !off && onDone(e), () => { /* cancelled or not used */ }); });
    return () => { off = true; abortPasskey(); };
  }, []);
  if (!ok) return null;
  const go = async () => { setBusy(true); try { onDone(await passkeyLogin()); } catch (e) { const m = passkeyError(e); if (m) toast(m); } setBusy(false); };
  return (
    <>
      <button ref={ref} className="btn primary" style={{ width: '100%' }} disabled={busy} onClick={go}><Fingerprint size={16} /> {busy ? 'Waiting for your device…' : `Sign in with ${biometricLabel()}`}</button>
      <div className="small muted" style={{ textAlign: 'center', margin: '10px 0' }}>or use your password</div>
    </>
  );
}

/** "Confirm it's you": biometrics when the account has a passkey, else the password. Resolves the 403 'stepup' that Srv.call gets back. */
function StepUpModal({ done }: { done: (ok: boolean) => void }) {
  const [info, setInfo] = useState<{ passkeys: number; only: boolean } | null>(null);
  const [pw, setPw] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  useEffect(() => { getSecurity().then((s) => setInfo({ passkeys: s.passkeys, only: s.rules.passkeyOnly }), () => setInfo({ passkeys: 0, only: false })); }, []);
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); setErr(''); try { await fn(); done(true); } catch (e: any) { setErr(passkeyError(e) || e?.message || 'Could not confirm'); setBusy(false); } };
  const bio = !!info?.passkeys && !!window.PublicKeyCredential;
  return (
    <Modal title="Confirm it’s you" onClose={() => done(false)}>
      <p className="small" style={{ marginTop: 0 }}>This action is protected. Confirm with {bio ? biometricLabel() : 'your password'} to continue.</p>
      {!info ? <div className="small muted">Checking…</div> : <>
        {bio && <button className="btn primary" style={{ width: '100%' }} autoFocus disabled={busy} onClick={() => run(stepUpWithPasskey)}><Fingerprint size={16} /> Confirm with {biometricLabel()}</button>}
        {!info.only && <form onSubmit={(e) => { e.preventDefault(); if (pw) run(() => stepUpWithPassword(pw)); }}>
          <label className="field" style={{ marginTop: bio ? 12 : 0 }}>{bio ? 'Or your password' : 'Password'}<input className="input" type="password" autoComplete="current-password" autoFocus={!bio} value={pw} onChange={(e) => setPw(e.target.value)} /></label>
          <button className={`btn ${bio ? '' : 'primary'}`} style={{ width: '100%' }} disabled={busy || !pw}><KeyRound size={16} /> Confirm with password</button>
        </form>}
        {info.only && !bio && <p className="small neg">This account is passkey-only, but no passkey can be used in this browser. Sign in on a device that has one, or with a recovery code.</p>}
      </>}
      {err && <div className="small neg" style={{ marginTop: 8 }}>{err}</div>}
      <button className="btn ghost mt-s" style={{ width: '100%' }} onClick={() => done(false)}>Cancel</button>
    </Modal>
  );
}
/** Mounted once while signed in: answers every 'stepup' request of Srv.call with the modal (several at once share one prompt). */
function StepUpHost() {
  const [req, setReq] = useState<((ok: boolean) => void) | null>(null), shared = useRef<Promise<boolean> | null>(null);
  useEffect(() => Srv.onStepUp(() => shared.current ??= new Promise<boolean>((res) => setReq(() => (ok: boolean) => { shared.current = null; setReq(null); res(ok); }))), []);
  return req ? <StepUpModal done={req} /> : null;
}

/** After a password sign-in on a device without a passkey: "Use Face ID next time?" (skippable; "don't ask again on this device"). After a recovery code: add a new passkey. */
function PasskeyOffer() {
  const [how, setHow] = useState<'password' | 'recovery' | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => {
    const h = Srv.signedInHow(), email = Srv.session()?.email || ''; Srv.clearHow();
    if (h !== 'password' && h !== 'recovery') return;
    (async () => {
      if (!(await passkeySupported())) return;
      if (h === 'recovery') return setHow(h);
      const s = await getSecurity();
      if (s.rules.passkeyPrompt && !promptDeclined() && !hasPasskeyHere(email)) setHow(h);
    })().catch(() => { /* not signed in any more */ });
  }, []);
  if (!how) return null;
  const add = async () => { setBusy(true); try { await registerPasskey(); toast(`${biometricLabel()} sign-in is on`); setHow(null); } catch (e) { const m = passkeyError(e); if (m) toast(m); setBusy(false); } };
  return (
    <Modal title={how === 'recovery' ? 'Add a new passkey' : `Use ${biometricLabel()} next time?`} onClose={() => setHow(null)}>
      <p className="small" style={{ marginTop: 0 }}>{how === 'recovery' ? 'You signed in with a recovery code. Add a passkey on this device so you can sign in with your face or fingerprint again.' : 'Skip typing your password: sign in with your face, fingerprint or screen lock. Your biometrics never leave this device.'}</p>
      <button className="btn primary" style={{ width: '100%' }} autoFocus disabled={busy} onClick={add}><Fingerprint size={16} /> {busy ? 'Waiting for your device…' : `Turn on ${biometricLabel()}`}</button>
      <button className="btn ghost mt-s" style={{ width: '100%' }} onClick={() => setHow(null)}>Not now</button>
      {how === 'password' && <button className="btn ghost sm" style={{ width: '100%' }} onClick={() => { declinePrompt(); setHow(null); }}>Don’t ask on this device</button>}
    </Modal>
  );
}

const when = (t: number) => new Date(t).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
/** "New sign-in from …" for sign-ins from devices not seen before, shown once on the next visit. */
function NewSignInNotice({ alerts, onClose }: { alerts: SignInRec[]; onClose: () => void }) {
  return (
    <div className="card" role="alert" style={{ position: 'fixed', top: 12, left: '50%', transform: 'translateX(-50%)', zIndex: 60, width: 'min(520px, 94vw)', padding: 14, borderColor: 'var(--warn, #b45309)' }}>
      <b>New sign-in{alerts.length > 1 ? 's' : ''} from a device you haven’t used before</b>
      {alerts.map((a) => <div key={a.at} className="small">{a.device} · {when(a.at)} · {a.method === 'passkey' ? 'passkey' : a.method === 'recovery' ? 'recovery code' : 'password'}</div>)}
      <div className="small muted" style={{ margin: '6px 0' }}>If this wasn’t you: change your password, remove unknown passkeys and sign out other sessions in Settings → Security.</div>
      <button className="btn sm" onClick={onClose}>It was me</button>
    </div>
  );
}

/** Everything that rides along with a signed-in website session: step-up prompt, passkey offer, new-device notice, this account's idle time. */
export function SessionExtras() {
  const [alerts, setAlerts] = useState<SignInRec[]>([]);
  useEffect(() => { getSecurity().then((s) => { setIdleMin(s.idleEffective); setAlerts(s.alerts); }, () => { /* offline */ }); }, []);
  return <><StepUpHost /><PasskeyOffer />{alerts.length > 0 && <NewSignInNotice alerts={alerts} onClose={() => { setAlerts([]); ackSignIns().catch(() => {}); }} />}</>;
}
