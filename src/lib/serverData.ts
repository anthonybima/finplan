/**
 * FinPlan data on the server (SQLite, see server/server.mjs): the only place FinPlan data lives on the website and inside Claude.
 * Website: fetch /api/data with the FinPlan Cloud session token (serverCloud.ts). Inside Claude: the "FinPlan Cloud"
 * connector tools data_get / data_put / data_rev (connectorCloud.ts). Saves send only what changed (a per-row diff).
 */
import { useSyncExternalStore } from 'react';
import type { AppData } from './types';
import * as Srv from './serverCloud';
import * as Con from './connectorCloud';
import { downloadText } from './holdings';
import { today } from './format';

export interface ServerData { rev: number; data: AppData | null }
/** Collections and the field that keys a row (the server uses the same map). */
const KEYS = { accounts: 'id', txns: 'id', holdings: 'id', goals: 'id', devices: 'id', policies: 'id', allocations: 'id', budgets: 'category', snapshots: 'date' } as const;

/** Who is signed in: the FinPlan Cloud email (website) or the connector's identity (inside Claude). Throws when neither. */
export async function identify(): Promise<string> {
  if (Srv.inClaude()) { const e = (await Con.call('whoami', {}))?.email; if (!e) throw new Con.ConnectorMissing(); return e; }
  const s = Srv.session(); if (!s) throw new Srv.CloudAuthError(); return s.email;
}

export async function loadServerData(): Promise<ServerData> {
  return Srv.inClaude() ? JSON.parse(await Con.readParts('data_get')) : (await Srv.call('/data')).json();
}
export async function pollRev(): Promise<number> {
  return (Srv.inClaude() ? await Con.call('data_rev', {}) : await (await Srv.call('/data/rev')).json()).rev;
}
const put = async (body: object): Promise<number> =>
  (Srv.inClaude() ? await Con.writeParts('data_put', JSON.stringify(body)) : await (await Srv.call('/data', { method: 'PUT', body: JSON.stringify(body) })).json()).rev;

/** The server's whole copy as a JSON file (website: /api/data/export). */
export async function downloadBackup() {
  const text = Srv.inClaude() ? JSON.stringify((await loadServerData()).data, null, 2) : await (await Srv.call('/data/export')).text();
  await downloadText(`finplan-${today()}.json`, text, 'application/json');
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
/** What changed between two states, as a PUT body; null when nothing. `prev` null = the server has nothing: send everything. */
export function diffData(prev: AppData | null, next: AppData): object | null {
  const body: Record<string, any> = prev ? {} : { replace: true };
  if (!prev || !same(prev.settings, next.settings)) body.settings = next.settings;
  const upsert: Record<string, unknown[]> = {}, del: Record<string, string[]> = {};
  for (const [c, k] of Object.entries(KEYS)) {
    const old = new Map<string, unknown>(((prev as any)?.[c] ?? []).map((r: any) => [r[k], r]));
    const up = ((next as any)[c] ?? []).filter((r: any) => { const o = old.get(r[k]); old.delete(r[k]); return !same(o, r); });
    if (up.length) upsert[c] = up;
    if (old.size) del[c] = [...old.keys()] as string[];
  }
  if (Object.keys(upsert).length) body.upsert = upsert;
  if (Object.keys(del).length) body.delete = del;
  return Object.keys(body).some((k) => k !== 'replace') || body.replace ? body : null;
}

/** Save `next` (null = delete everything) over `prev`, the state the server already has. Returns the new revision. */
export async function saveServerData(prev: AppData | null, next: AppData | null, rev: number): Promise<number> {
  if (!next) return Srv.inClaude() ? put({ replace: true, wipe: true }) : (await (await Srv.call('/data', { method: 'DELETE' })).json()).rev;
  const body = diffData(prev, next);
  return body ? put({ baseRev: rev, ...body }) : rev;
}

/* ---------- save status + background sync (one per signed-in session) ---------- */
export interface SaveStatus { kind: 'saved' | 'saving' | 'offline' | 'error'; at?: number; msg?: string }
let status: SaveStatus = { kind: 'saved' };
const subs = new Set<() => void>();
const setStatus = (s: SaveStatus) => { status = s; subs.forEach((f) => f()); };
export const useSaveStatus = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => status);
let active: ServerSync | null = null;
/** Save what is pending and pick up changes from other devices, now. */
export const syncNow = () => active?.pull();

/**
 * Debounced saving of the app's data (`persist`) plus change pickup (`pull`: every 30 s, on focus, when back online).
 * Pending changes live in memory only; failed saves retry with backoff. A server copy newer than ours replaces ours unless
 * there are unsaved changes (those are saved first).
 */
export class ServerSync {
  private base: AppData | null; private rev: number;
  private pending: AppData | null | undefined; private busy: Promise<void> | null = null;
  private timer = 0; private fails = 0; private off: (() => void)[] = [];
  constructor(start: ServerData, private onRemote: (d: AppData | null) => void, private onAuthLost: (msg: string) => void) {
    this.base = start.data; this.rev = start.rev; active = this;
    setStatus({ kind: 'saved', at: Date.now() });
    const poll = () => { if (!document.hidden) this.pull(); };
    const t = window.setInterval(poll, 30_000);
    for (const [target, ev] of [[document, 'visibilitychange'], [window, 'focus'], [window, 'online']] as const) { target.addEventListener(ev, poll); this.off.push(() => target.removeEventListener(ev, poll)); }
    this.off.push(() => clearInterval(t));
  }
  persist = (d: AppData | null) => {
    this.pending = d; clearTimeout(this.timer); setStatus({ kind: 'saving' });
    this.timer = window.setTimeout(this.flush, 800);
  };
  flush = (): Promise<void> => {
    clearTimeout(this.timer);
    if (this.busy || this.pending === undefined) return this.busy ?? Promise.resolve();
    return (this.busy = this.run());
  };
  private run = async () => {
    try {
      let others = false;
      while (this.pending !== undefined) {
        const d = this.pending; setStatus({ kind: 'saving' });
        const r = await saveServerData(this.base, d, this.rev);
        others ||= r !== this.rev + 1 && r !== this.rev; // a revision we did not write: another device saved meanwhile
        this.rev = r; this.base = d; this.fails = 0;
        if (this.pending === d) this.pending = undefined;
      }
      setStatus({ kind: 'saved', at: Date.now() });
      if (others) setTimeout(this.pull, 0);
    } catch (e: any) {
      if (e instanceof Srv.CloudAuthError) return this.onAuthLost(e.message);
      const offline = !navigator.onLine || /reach|ConnectorMissing/i.test(`${e?.name} ${e?.message}`);
      setStatus({ kind: offline ? 'offline' : 'error', msg: e?.message });
      this.timer = window.setTimeout(this.flush, Math.min(60_000, 2000 * 2 ** this.fails++));
    } finally { this.busy = null; }
  };
  pull = async () => {
    try {
      if (this.pending !== undefined || this.busy) await this.flush();
      if (this.pending !== undefined || (await pollRev()) === this.rev) return;
      const s = await loadServerData();
      if (this.pending !== undefined || s.rev === this.rev) return; // new edits arrived meanwhile: they save first
      this.base = s.data; this.rev = s.rev; this.onRemote(s.data);
    } catch (e) { if (e instanceof Srv.CloudAuthError) this.onAuthLost(e.message); }
  };
  stop() { clearTimeout(this.timer); this.off.forEach((f) => f()); if (active === this) active = null; }
}
