/**
 * Passkeys (WebAuthn): sign in with Face ID / Touch ID / Windows Hello / the Android fingerprint on the website.
 * No library: base64url helpers, converters between the server's JSON and the browser's binary API, and the calls to /api/passkey*.
 * Only the website (FinPlan server over https) can use them: not inside Claude (iframe), not in the desktop / phone builds with a local vault.
 */
import { useEffect, useState } from 'react';
import * as Srv from './serverCloud';
import { platform } from './net';

/* ------------------------------------------------------------------ base64url + JSON ⇄ binary converters */
export const b64uEnc = (b: ArrayBuffer | Uint8Array): string => {
  let s = ''; new Uint8Array(b instanceof Uint8Array ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : b).forEach((x) => { s += String.fromCharCode(x); });
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const b64uDec = (s: string): ArrayBuffer => {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u.buffer;
};
const cred = (c: { id: string; transports?: string[] }) => ({ ...c, id: b64uDec(c.id) });
/** Server options (base64url strings) → what navigator.credentials.create() wants. */
export const toCreateOptions = (j: any): PublicKeyCredentialCreationOptions => ({ ...j, challenge: b64uDec(j.challenge), user: { ...j.user, id: b64uDec(j.user.id) }, excludeCredentials: (j.excludeCredentials || []).map(cred) });
/** … and navigator.credentials.get(). */
export const toRequestOptions = (j: any): PublicKeyCredentialRequestOptions => ({ ...j, challenge: b64uDec(j.challenge), allowCredentials: (j.allowCredentials || []).map(cred) });
const RESPONSE_FIELDS = ['clientDataJSON', 'attestationObject', 'authenticatorData', 'signature', 'userHandle'];
/** The browser's credential → JSON for the server. */
export function fromCredential(c: PublicKeyCredential) {
  const r = c.response as any, response: Record<string, unknown> = {};
  for (const k of RESPONSE_FIELDS) if (r[k]) response[k] = b64uEnc(r[k]);
  if (r.getTransports) response.transports = r.getTransports();
  return { id: c.id, rawId: b64uEnc(c.rawId), type: c.type, authenticatorAttachment: c.authenticatorAttachment, response };
}

/* ------------------------------------------------------------------ what this device can do */
const framed = () => { try { return window.top !== window.self; } catch { return true; } };
/** The FinPlan website (not Claude's iframe, not the desktop / phone shells): the sign-in security settings exist here. */
export const securityEnv = () => Srv.serverAvailable() && !Srv.inClaude() && platform() === 'web';
/** … and this browser can also do WebAuthn (a normal tab, not framed). */
export const passkeyEnv = () => securityEnv() && !framed() && !!window.PublicKeyCredential;
let supportP: Promise<boolean> | null = null;
/** Passkeys are usable here AND this device has a built-in biometric / screen-lock authenticator. */
export const passkeySupported = () => supportP ??= (async () => { try { return passkeyEnv() && !!(await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); } catch { return false; } })();
export function usePasskeySupport(): boolean { const [ok, setOk] = useState(false); useEffect(() => { let off = false; passkeySupported().then((v) => !off && setOk(v)); return () => { off = true; }; }, []); return ok; }
/** "Face ID / Touch ID", "fingerprint", "Windows Hello", else "a passkey". */
export function biometricLabel(): string {
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod|Macintosh|Mac OS X/.test(ua) ? 'Face ID / Touch ID' : /Android/.test(ua) ? 'fingerprint' : /Windows/.test(ua) ? 'Windows Hello' : 'a passkey';
}

/** Friendly text for a failed ceremony (the user cancelled, already registered, …). */
export function passkeyError(e: any): string {
  const n = e?.name;
  return n === 'NotAllowedError' ? 'Cancelled or timed out. Try again.' : n === 'InvalidStateError' ? 'This device already has a passkey for FinPlan.' : n === 'AbortError' ? '' : e?.message || 'Passkey failed';
}

/* ------------------------------------------------------------------ calls */
const K_HERE = 'finplan.passkey.here', K_NO_PROMPT = 'finplan.noPasskeyPrompt';
const hereKey = (email: string) => `${K_HERE}:${email.trim().toLowerCase()}`;
export const hasPasskeyHere = (email: string) => { try { return !!localStorage.getItem(hereKey(email)); } catch { return false; } };
const markHere = (email: string) => { try { localStorage.setItem(hereKey(email), '1'); } catch { /* */ } };
export const promptDeclined = () => { try { return !!localStorage.getItem(K_NO_PROMPT); } catch { return false; } };
export const declinePrompt = () => { try { localStorage.setItem(K_NO_PROMPT, '1'); } catch { /* */ } };

export interface PasskeyInfo { id: string; name: string; created_at: number; last_used: number | null; backed_up: boolean; transports: string[] }
export const listPasskeys = (): Promise<PasskeyInfo[]> => Srv.call('/passkey').then((r) => r.json());
export const renamePasskey = (id: string, name: string) => Srv.call(`/passkey/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) });
export const removePasskey = (id: string) => Srv.call(`/passkey/${id}`, { method: 'DELETE' });

const get = async (opts: any, extra: CredentialRequestOptions = {}) => {
  const c = await navigator.credentials.get({ publicKey: toRequestOptions(opts), ...extra });
  if (!c) throw new DOMException('No passkey', 'NotAllowedError');
  return fromCredential(c as PublicKeyCredential);
};
/** Adds a passkey for the signed-in user on this device (asks for Face ID / fingerprint). `name` defaults to the device ("iPhone · Safari"). */
export async function registerPasskey(name?: string): Promise<PasskeyInfo> {
  const c = await navigator.credentials.create({ publicKey: toCreateOptions(await Srv.post('/passkey/register/options')) });
  if (!c) throw new DOMException('No passkey', 'NotAllowedError');
  const out = await Srv.post('/passkey/register/verify', { credential: fromCredential(c as PublicKeyCredential), name });
  markHere(Srv.session()?.email || '');
  return out;
}

let pending: AbortController | null = null;
export const abortPasskey = () => { pending?.abort(); pending = null; };
/** Sign in with a passkey (no password). `conditional` = wait quietly behind the email field's autofill; a newer request cancels the older one. Returns the email. */
export async function passkeyLogin(conditional = false): Promise<string> {
  abortPasskey(); const ctl = pending = new AbortController();
  const assertion = await get(await Srv.post('/passkey/login/options', {}, false), { signal: ctl.signal, ...(conditional ? { mediation: 'conditional' as CredentialMediationRequirement } : {}) });
  const email = Srv.startSession(await Srv.post('/passkey/login/verify', { credential: assertion }, false), 'passkey');
  markHere(email);
  return email;
}
export const conditionalAvailable = async () => { try { return passkeyEnv() && !!(await (PublicKeyCredential as any).isConditionalMediationAvailable?.()); } catch { return false; } };

/** Step-up: confirm the signed-in user with a passkey (≤5 min fresh for sensitive actions) or with the password. */
export const stepUpWithPasskey = async () => { await Srv.post('/stepup/passkey/verify', { credential: await get(await Srv.post('/stepup/passkey/options')) }); };
export const stepUpWithPassword = async (password: string) => { await Srv.post('/stepup/password', { key: await Srv.loginKey(Srv.session()!.email, password) }); };
