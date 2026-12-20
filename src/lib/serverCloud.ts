/**
 * FinPlan Cloud (the website's own sync server, server/server.mjs): sign in with email + password.
 *
 * The password never leaves the device: the browser derives a login key from it
 * (PBKDF2-SHA256, 310k, salt "finplan-cloud-login:<email>") and sends only that; the server hashes it again (scrypt).
 * The FinPlan data itself is stored by serverData.ts; the legacy end-to-end encrypted copies (sync.ts) stay readable.
 * The session token is kept on this device (localStorage) for 30 days, renewed while in use.
 */
import type { CloudFile, CloudStore } from './claudeCloud';

const K_SESSION = 'finplan.cloud.session';
const API = '/api';
const K_LAST = 'finplan.cloud.lastEmail';
export const lastEmail = () => { try { return localStorage.getItem(K_LAST) || ''; } catch { return ''; } };
interface Session { token: string; email: string }

export class CloudAuthError extends Error { constructor(m = 'Sign in to FinPlan Cloud') { super(m); this.name = 'CloudAuthError'; } }

/** How this tab signed in: 'password' (also sign-up) | 'recovery' | 'passkey'. The passkey offer after sign-in reads it once. */
const K_HOW = 'finplan.signedInHow';
export type SignInHow = 'password' | 'recovery' | 'passkey';
export const signedInHow = (): SignInHow | '' => { try { return (sessionStorage.getItem(K_HOW) as SignInHow) || ''; } catch { return ''; } };
export const clearHow = () => { try { sessionStorage.removeItem(K_HOW); } catch { /* */ } };

/** Sensitive actions answer 403 {error:'stepup'}: the UI registers one handler that asks for a biometric / password confirmation (true = confirmed), then `call` retries once. */
let stepUp: (() => Promise<boolean>) | null = null;
export const onStepUp = (fn: () => Promise<boolean>) => { stepUp = fn; return () => { if (stepUp === fn) stepUp = null; }; };
const SERVER_MSG: Record<string, string> = { passkey_required: 'This account signs in with a passkey (Face ID / fingerprint) or a recovery code, not a password.' };

export function session(): Session | null { try { const s = JSON.parse(localStorage.getItem(K_SESSION) || 'null'); return s?.token ? s : null; } catch { return null; } }
function setSession(s: Session | null) { try { s ? localStorage.setItem(K_SESSION, JSON.stringify(s)) : localStorage.removeItem(K_SESSION); } catch { /* */ } }

/** The website (https) has the server; the desktop/phone builds and file:// pages don't. */
export function serverAvailable(): boolean {
  try {
    if ((window as any).claude || (window as any).finplanNative) return false;
    return location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  } catch { return false; }
}

/** Inside Claude (artifact): no network, FinPlan reaches the server through the FinPlan Cloud connector. */
export const inClaude = () => { try { return !!(window as any).claude?.use; } catch { return false; } };
/** FinPlan data lives on the server: on the website and inside Claude. Desktop/phone builds keep the local vault. */
export const serverMode = () => serverAvailable() || inClaude();

const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
export async function loginKey(email: string, password: string): Promise<string> {
  const e = email.trim().toLowerCase();
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(`finplan-cloud-login:${e}`), iterations: 310_000 }, base, 256));
}

export async function call(path: string, init: RequestInit = {}, authed = true, retried = false): Promise<Response> {
  const s = session();
  if (authed && !s) throw new CloudAuthError();
  let r: Response;
  try {
    r = await fetch(API + path, { ...init, credentials: 'omit', cache: 'no-store', headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(authed ? { Authorization: `Bearer ${s!.token}` } : {}), ...(init.headers || {}) } });
  } catch { throw new Error('Can’t reach FinPlan Cloud. Check your internet connection.'); }
  if (r.status === 401 && authed) { setSession(null); throw new CloudAuthError((await r.json().catch(() => null))?.error || 'Signed out of FinPlan Cloud. Sign in again.'); }
  if (r.status === 403 && authed && !retried && stepUp && (await r.clone().json().catch(() => null))?.error === 'stepup') {
    if (await stepUp()) return call(path, init, authed, true);
    throw new Error('Confirmation cancelled');
  }
  if (!r.ok) { let m = `FinPlan Cloud error ${r.status}`; try { const e = (await r.json())?.error; m = SERVER_MSG[e] || e || m; } catch { /* */ } throw new Error(m); }
  return r;
}

export async function health(): Promise<{ ok: boolean; signup: boolean; invite?: boolean } | null> {
  try { const r = await fetch(`${API}/health`, { cache: 'no-store' }); return r.ok ? await r.json() : null; } catch { return null; }
}
/** What an invite or password-reset link (?invite=…) is good for: {valid, email?: locked to this email, reset?: sets a new password for an existing account}. */
export interface InviteInfo { valid: boolean; email?: string; reset?: boolean }
export async function inviteInfo(code: string): Promise<InviteInfo> {
  try { const r = await fetch(`${API}/invite/${encodeURIComponent(code)}`, { cache: 'no-store' }); return r.ok ? await r.json() : { valid: false }; } catch { throw new Error('Can’t reach FinPlan Cloud. Check your internet connection.'); }
}
/** Keeps a new session ({token, email} from the server) on this device. Returns the email. */
export function startSession(j: Session, how: SignInHow): string {
  setSession({ token: j.token, email: j.email });
  try { localStorage.setItem(K_LAST, j.email); sessionStorage.setItem(K_HOW, how); } catch { /* */ }
  return j.email;
}
/** POST JSON, parse the answer. `authed` = with the session token. */
export const post = async (path: string, body: object = {}, authed = true) => (await call(path, { method: 'POST', body: JSON.stringify(body) }, authed)).json();
/** Sign in, or (create) sign up; `invite` = the code from an invite / reset link. */
export async function signIn(email: string, password: string, create = false, invite?: string): Promise<string> {
  return startSession(await post(create ? '/signup' : '/login', { email: email.trim(), key: await loginKey(email, password), ...(invite ? { invite } : {}) }, false), 'password');
}
/** One of the 10 recovery codes instead of a password (the account is then asked to add a new passkey). */
export const recoverySignIn = async (email: string, code: string) => startSession(await post('/recovery/login', { email: email.trim(), code: code.trim() }, false), 'recovery');
export async function signOut() { try { await call('/logout', { method: 'POST' }); } catch { /* */ } setSession(null); }
export async function changePassword(oldPw: string, newPw: string) {
  const s = session(); if (!s) throw new CloudAuthError();
  const j = await (await call('/password', { method: 'POST', body: JSON.stringify({ key: await loginKey(s.email, oldPw), newKey: await loginKey(s.email, newPw) }) })).json();
  setSession({ token: j.token, email: s.email });
}

/** CloudStore over the server, same shape as the Claude store (claudeCloud.ts). */
export const serverStoreImpl: CloudStore = {
  async list(): Promise<CloudFile[]> { return (await call('/files')).json(); },
  async download(id: string) { return (await call(`/files/${encodeURIComponent(id)}`)).text(); },
  async upload(body, meta, id) {
    return (await call(id ? `/files/${encodeURIComponent(id)}` : '/files', { method: id ? 'PUT' : 'POST', body: JSON.stringify({ ...meta, body }) })).json();
  },
  async remove(id) { await call(`/files/${encodeURIComponent(id)}`, { method: 'DELETE' }); },
};
