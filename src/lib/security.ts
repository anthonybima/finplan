/** Per-user security rules, recovery codes and sign-in history (server: /api/security, /api/recovery/generate). Defaults are applied by the server. */
import { useSyncExternalStore } from 'react';
import * as Srv from './serverCloud';

export interface Rules { passkeyPrompt: boolean; stepUp: boolean; passkeyOnly: boolean; idleMinutes: number; newDeviceAlert: boolean }
export interface SignInRec { at: number; device: string; method: string; isNew?: boolean; current?: boolean }
export interface SecurityInfo { rules: Rules; defaults: Rules; idleChoices: number[]; idleMax: number; idleEffective: number; passkeys: number; recoveryLeft: number; recent: SignInRec[]; alerts: SignInRec[] }

export const getSecurity = (): Promise<SecurityInfo> => Srv.call('/security').then((r) => r.json());
export const putSecurity = (p: Partial<Rules>): Promise<{ rules: Rules; idleEffective: number }> => Srv.call('/security', { method: 'PUT', body: JSON.stringify(p) }).then((r) => r.json());
export const ackSignIns = () => Srv.post('/security/ack');
export const newRecoveryCodes = (): Promise<{ codes: string[] }> => Srv.post('/recovery/generate');

/** What each rule does, in plain words (Settings → Security). */
export const RULE_TEXT: { key: Exclude<keyof Rules, 'idleMinutes'>; label: string; hint: string }[] = [
  { key: 'passkeyPrompt', label: 'Offer Face ID / fingerprint sign-in', hint: 'After a password sign-in on a device without a passkey, ask once whether to use biometrics next time.' },
  { key: 'stepUp', label: 'Confirm sensitive actions', hint: 'Export all data, delete data, invite or remove users, connect Pluang: ask for Face ID / fingerprint (or the password) first.' },
  { key: 'passkeyOnly', label: 'Passkey only (no password sign-in)', hint: 'Turn the password off for sign-in. You need two passkeys or recovery codes first.' },
  { key: 'newDeviceAlert', label: 'Tell me about new devices', hint: 'Show a notice the next time you open FinPlan after a sign-in from a device you have not used before.' },
];

/** The idle sign-out time (minutes) this account uses; the server enforces it, the screen locks at the same moment. */
const K_IDLE = 'finplan.idleMin', EV = 'finplan:idle';
export const DEFAULT_IDLE_MIN = 15; // secure default; the server's per-user rule (and SESSION_IDLE_MIN cap) overrides it once known
export const idleMin = (): number => { try { return Number(localStorage.getItem(K_IDLE)) || DEFAULT_IDLE_MIN; } catch { return DEFAULT_IDLE_MIN; } };
export function setIdleMin(n: number) { try { localStorage.setItem(K_IDLE, String(n)); } catch { /* */ } window.dispatchEvent(new Event(EV)); }
export const useIdleMin = () => useSyncExternalStore((cb) => { window.addEventListener(EV, cb); return () => window.removeEventListener(EV, cb); }, idleMin);
export const idleMsg = (m = idleMin()) => `Signed out after ${m} minutes without activity. Sign in again.`;
