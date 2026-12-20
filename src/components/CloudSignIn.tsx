import { useEffect, useState } from 'react';
import { LogIn, UserPlus } from 'lucide-react';
import * as Srv from '../lib/serverCloud';
import { PasskeyButton } from './PasskeyUi';
import { toast } from './ui';

/** An invite / reset link opened on this page: the sign-up form opens for it (email locked when the link names one). */
export interface InviteLink { code: string; email?: string; reset?: boolean }

/** Email + password sign-in to FinPlan Cloud (the website's sync server). With `invite`: create the account (or set a new password) with that link. */
export function CloudSignIn({ onDone, intro, invite, focusPasskey }: { onDone: (email: string) => void; intro?: React.ReactNode; invite?: InviteLink | null; focusPasskey?: boolean }) {
  const [mode, setMode] = useState<'in' | 'up' | 'rec'>(invite ? 'up' : 'in');
  const [code, setCode] = useState('');
  const [email, setEmail] = useState(invite?.email || Srv.session()?.email || Srv.lastEmail());
  const [pw, setPw] = useState(''); const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [canSignUp, setCanSignUp] = useState<boolean | null>(null);
  useEffect(() => { Srv.health().then((h) => setCanSignUp(h ? !!h.signup : null)); }, []);
  useEffect(() => { if (invite) { setMode('up'); if (invite.email) setEmail(invite.email); } }, [invite?.code]);
  const locked = !!invite?.email, reset = !!invite?.reset;

  const go = async () => {
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) { toast('Enter your email address'); return; }
    if (mode === 'rec') { if (!code.trim()) return; } else if (mode === 'up') {
      if (pw.length < 10) { toast('Use at least 10 characters for the password'); return; }
      if (pw !== pw2) { toast('The two passwords are different'); return; }
    } else if (!pw) return;
    setBusy(true);
    try { const e = mode === 'rec' ? await Srv.recoverySignIn(email, code) : await Srv.signIn(email, pw, mode === 'up', mode === 'up' ? invite?.code : undefined); toast(reset && mode === 'up' ? 'New password set' : mode === 'up' ? 'FinPlan Cloud account created' : 'Signed in'); onDone(e); }
    catch (e: any) { toast(e?.message || 'Sign-in failed'); }
    setBusy(false);
  };

  return (
    <div>
      {intro}
      {mode === 'in' && <PasskeyButton focus={focusPasskey} onDone={(e) => { toast('Signed in'); onDone(e); }} />}
      <div className="seg" style={{ marginBottom: 10 }}>
        <button className={mode !== 'up' ? 'on' : ''} onClick={() => setMode('in')}>Sign in</button>
        <button className={mode === 'up' ? 'on' : ''} onClick={() => setMode('up')}>{reset ? 'New password' : 'Create account'}</button>
      </div>
      <label className="field">Email<input className="input" type="email" autoComplete={mode === 'in' ? 'username webauthn' : 'username'} readOnly={locked && mode === 'up'} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" /></label>
      {mode === 'rec' ? <label className="field">Recovery code<input className="input" autoComplete="one-time-code" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && go()} placeholder="XXXX-XXXX-XXXX-XXXX" /></label>
        : <label className="field">Password<input className="input" type="password" autoComplete={mode === 'up' ? 'new-password' : 'current-password'} value={pw} onChange={(e) => setPw(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && mode === 'in' && go()} /></label>}
      {mode === 'up' && <label className="field">Repeat password<input className="input" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && go()} /></label>}
      {mode === 'up' && canSignUp === false && !invite && <p className="small" style={{ color: 'var(--warn, #b45309)' }}>New accounts need an invite link from the owner.</p>}
      <button className="btn primary mt-s" style={{ width: '100%' }} disabled={busy || !email || !(mode === 'rec' ? code : pw)} onClick={go}>
        {mode === 'up' ? <UserPlus size={16} /> : <LogIn size={16} />} {busy ? 'Please wait…' : mode === 'up' ? (reset ? 'Set new password' : 'Create account') : mode === 'rec' ? 'Sign in with recovery code' : 'Sign in'}
      </button>
      {mode !== 'up' && <button className="btn ghost sm" style={{ width: '100%', marginTop: 6 }} onClick={() => setMode(mode === 'rec' ? 'in' : 'rec')}>{mode === 'rec' ? 'Back to password' : 'Use a recovery code'}</button>}
      <p className="small muted" style={{ marginBottom: 0 }}>Your password never leaves this device in readable form (only a derived key is sent). Your data is stored on your FinPlan server, which can read it, so keep that server and its backups private.</p>
    </div>
  );
}
