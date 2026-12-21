import { useCallback, useEffect, useRef, useState } from 'react';
import App from '../App';
import BringData, { type Local } from './BringData';
import { clearVault, cloudSession, removeLocalUser, type Session } from '../lib/auth';
import { copySecrets, setSecretNamespace } from '../lib/secure';
import * as Srv from '../lib/serverCloud';
import { identify, loadServerData, saveServerData, ServerSync, type ServerData } from '../lib/serverData';
import { ACTIVITY_EVENTS, useAutoLock } from '../lib/useAutoLock';
import { idleMin, idleMsg, useIdleMin } from '../lib/security';
import { SessionExtras } from '../components/PasskeyUi';
import { CloudSignIn, type InviteLink } from '../components/CloudSignIn';
import { ConnectorHelp } from '../components/YourData';
import { Logo, ToastHost } from '../components/ui';
import type { AppData } from '../lib/types';

const K_ACTIVE = 'finplan.lastActive';
const lastActive = () => Number(localStorage.getItem(K_ACTIVE)) || Date.now();
const touch = () => { try { localStorage.setItem(K_ACTIVE, String(Date.now())); } catch { /* */ } };
const ping = () => { Srv.call('/me').catch(() => {}); }; // a real (non-polling) request: the server's last_used moves forward
const WARN_SEC = 60;

/** One minute before the idle sign-out: tap anywhere on it (or use the app) to stay signed in. */
function IdleWarning({ since, onStay }: { since: number; onStay: () => void }) {
  const [left, setLeft] = useState(WARN_SEC);
  useEffect(() => { const f = () => setLeft(Math.max(0, WARN_SEC - Math.floor((Date.now() - since) / 1000))); f(); const i = window.setInterval(f, 1000); return () => clearInterval(i); }, [since]);
  return <button className="idle-warn" role="alert" onClick={onStay}>Signing out in {left} s — tap to stay</button>;
}

/** ?invite=… in the address: the code, then (once looked up) what it is good for. The code is removed from the address as soon as it has been used or found useless. */
const inviteCode = () => new URLSearchParams(location.search).get('invite');
const stripInvite = () => { const u = new URL(location.href); u.searchParams.delete('invite'); history.replaceState(null, '', u.pathname + u.search + u.hash); };

interface Live { sync: ServerSync; session: Session; initial: AppData | null }
const Frame = ({ children }: { children: React.ReactNode }) => (
  <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 16 }}>
    <div className="card" style={{ width: 'min(440px, 100%)', padding: 26 }}>
      <div className="row" style={{ marginBottom: 18 }}><Logo size={36} /><div><div style={{ fontWeight: 800, fontSize: 20 }}>FinPlan</div><div className="small muted">Your data lives on your FinPlan server</div></div></div>
      {children}
    </div><ToastHost />
  </div>
);

/** Website and Claude: sign in (FinPlan Cloud) → load the data from the server → app. Nothing is stored on this device. */
export default function ServerGate() {
  const claude = Srv.inClaude();
  const [who, setWho] = useState<string | null | undefined>(undefined); // undefined = checking
  const [note, setNote] = useState('');
  const [boot, setBoot] = useState<{ rev: number; session: Session } | null>(null); // signed in, server has no data
  const [uploaded, setUploaded] = useState<{ start: ServerData; session: Session; from: Local } | null>(null);
  const [live, setLive] = useState<Live | null>(null);
  const [invite, setInvite] = useState<InviteLink | null>(null);
  const liveRef = useRef(live); liveRef.current = live;

  const check = useCallback(() => { setWho(undefined); identify().then(setWho, (e) => { setNote(claude || !(e instanceof Srv.CloudAuthError) ? e.message : ''); setWho(null); }); }, [claude]);
  useEffect(() => { // website: a session left idle for over an hour is ended before anything loads
    if (!claude && Srv.session() && Date.now() - lastActive() > idleMin() * 60_000) Srv.signOut().then(() => { setNote(idleMsg()); setWho(null); }); else check();
  }, []);

  useEffect(() => { // an invite link: look it up and open the sign-up form for it
    const code = inviteCode(); if (!code || claude) return;
    Srv.inviteInfo(code).then((i) => {
      if (i.valid) setInvite({ code, email: i.email, reset: i.reset });
      else { setNote('This invite link is invalid, expired or already used. Ask the owner for a new one.'); stripInvite(); }
    }, (e) => setNote(e.message));
  }, []);

  const leave = useCallback(async (msg = '', quiet = false) => {
    const a = liveRef.current;
    if (a) { if (!quiet) await a.sync.flush(); a.sync.stop(); }
    setLive(null); setBoot(null); setUploaded(null); setSecretNamespace('');
    if (!quiet && !claude) await Srv.signOut();
    setNote(msg); setWho(null);
  }, [claude]);
  const authLost = useCallback((msg: string) => leave(msg, true), [leave]);

  const enter = useCallback((session: Session, start: ServerData) => {
    setSecretNamespace(session.user.id, session.key);
    const sync = new ServerSync(start, (d) => setLive((l) => l && { ...l, initial: d }), authLost);
    setBoot(null); setUploaded(null); setLive({ sync, session, initial: start.data });
  }, [authLost]);

  // signed in → load this account's data from the server
  useEffect(() => {
    if (!who) return;
    let off = false;
    (async () => {
      const [start, session] = await Promise.all([loadServerData(), cloudSession(who)]);
      if (off) return;
      if (start.data) enter(session, start); else setBoot({ rev: start.rev, session });
    })().catch((e) => { if (!off) { setNote(e instanceof Srv.CloudAuthError ? e.message : `Could not load your data: ${e?.message || e}`); setWho(null); } });
    return () => { off = true; };
  }, [who]);

  // upload what the user brought, then continue (after an upload from this device's vault: offer to remove the old copy)
  const adopt = async (d: AppData, from?: Local) => {
    const rev = await saveServerData(null, d, boot!.rev);
    const start = { rev, data: d };
    if (!from) return enter(boot!.session, start);
    await copySecrets([from.user.id, from.session.key], [boot!.session.user.id, boot!.session.key]);
    setUploaded({ start, session: boot!.session, from });
  };

  const lock = useCallback(() => leave('FinPlan is locked. Sign in to continue.'), [leave]);
  const idle = useIdleMin(); // this account's idle sign-out time (Settings → Security; the server enforces it)
  const idleOut = useCallback(() => leave(idleMsg(idle)), [leave, idle]); // leave() flushes the pending save first
  const [warnAt, setWarnAt] = useState(0); // set while the "signing out in 60 s" notice shows
  const onWarn = useCallback(() => setWarnAt(Date.now()), []);
  const stay = useCallback(() => { setWarnAt(0); touch(); ping(); }, []);
  useAutoLock(!!live && !claude, idleOut, idle, { warnSec: WARN_SEC, onWarn, onActive: stay });
  useEffect(() => { // remember the last input (about every 15 s) so a reopened tab can tell it sat idle, and tell the server (its own idle clock ignores background polling)
    if (!live || claude) return;
    touch(); let at = Date.now();
    const h = () => { if (Date.now() - at > 15_000) { at = Date.now(); touch(); ping(); } };
    ACTIVITY_EVENTS.forEach((e) => window.addEventListener(e, h, { passive: true }));
    return () => ACTIVITY_EVENTS.forEach((e) => window.removeEventListener(e, h));
  }, [!!live, claude]);
  useEffect(() => { const h = () => { liveRef.current?.sync.flush(); }; window.addEventListener('beforeunload', h); return () => window.removeEventListener('beforeunload', h); }, []);
  useEffect(() => () => liveRef.current?.sync.stop(), []);

  if (live) return <><App key={live.session.user.id} session={live.session} initial={live.initial} persist={live.sync.persist} onLock={lock} onSignOut={() => leave()} />{!claude && <SessionExtras />}{warnAt > 0 && <IdleWarning since={warnAt} onStay={stay} />}</>;
  if (uploaded) return (
    <Frame>
      <h2 style={{ marginTop: 0 }}>Your data is on the server</h2>
      <p className="small">Everything from <b>{uploaded.from.user.name}</b> on this device was uploaded. The old encrypted copy in this browser is no longer needed.</p>
      <button className="btn primary" style={{ width: '100%' }} onClick={() => { clearVault(uploaded.from.session); removeLocalUser(uploaded.from.user.id); enter(uploaded.session, uploaded.start); }}>Remove the old copy from this device</button>
      <button className="btn ghost mt-s" style={{ width: '100%' }} onClick={() => enter(uploaded.session, uploaded.start)}>Keep it and continue</button>
    </Frame>
  );
  if (boot) return <BringData email={boot.session.user.email!} onData={adopt} onSignOut={() => leave()} />;
  if (who === undefined || who) return <Frame><div className="small muted">{who ? 'Loading your data…' : 'Checking your sign-in…'}</div></Frame>;
  return (
    <Frame>
      {claude ? (<>
        {note && <div className="small neg" style={{ marginBottom: 10 }}>{note}</div>}
        <ConnectorHelp />
        <p className="small muted">Inside Claude, FinPlan signs in through the <b>FinPlan Cloud</b> connector, with no password here.</p>
        <button className="btn primary" style={{ width: '100%' }} onClick={() => { setNote(''); check(); }}>Try again</button>
      </>) : (
        <CloudSignIn intro={note ? <p className="small" style={{ marginTop: 0 }}>{note}</p> : invite ? <p className="small" style={{ marginTop: 0 }}>{invite.reset ? <>The owner sent you a link to set a <b>new password</b>.</> : <>You were invited to <b>FinPlan</b>. Choose a password to create your account.</>}</p> : <p className="small" style={{ marginTop: 0 }}>Sign in with your <b>FinPlan Cloud</b> email and password.</p>} invite={invite} focusPasskey={!!note && !invite} onDone={(e) => { if (invite) { stripInvite(); setInvite(null); } setNote(''); setWho(e); }} />
      )}
    </Frame>
  );
}
