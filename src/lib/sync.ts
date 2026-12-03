/**
 * Older versions kept an end-to-end encrypted copy of each FinPlan account (one file per account) in FinPlan Cloud, or in
 * Claude's own storage. Those copies are still readable here, once, to bring their data to the server (views/BringData.tsx).
 * Encryption: key from the sync password (PBKDF2-SHA256 → AES-256-GCM, AAD "finplan-sync-v1").
 */
import type { AppData } from './types';
import { unb64, open, dec, importDataKey, type Box } from './cryptoBox';
import { migrate } from './store';
import { claudeStore, type CloudFile, type CloudStore } from './claudeCloud';
import * as Srv from './serverCloud';
import * as Con from './connectorCloud';

const AAD = 'finplan-sync-v1';
interface SyncFile { format: 'finplan-sync'; kdf: { iter: number; salt: string } & Record<string, unknown>; iv: string; ct: string }
export interface Copy { file: CloudFile; store: CloudStore; label: string }

/** Every encrypted copy this sign-in can see: FinPlan Cloud, and inside Claude also Claude's own storage. */
export async function listCopies(): Promise<Copy[]> {
  const stores: [CloudStore | null, string][] = [[claudeStore(), 'Claude storage'], [Srv.inClaude() ? Con.connectorStore : Srv.serverStoreImpl, 'FinPlan Cloud']];
  const out: Copy[] = [];
  for (const [store, label] of stores) {
    if (!store) continue;
    try { out.push(...(await store.list()).map((file) => ({ file, store, label }))); } catch (e) { if (label === 'FinPlan Cloud') throw e; }
  }
  return out.sort((a, z) => (z.file.modifiedTime || '').localeCompare(a.file.modifiedTime || ''));
}

/** Decrypt a copy with its sync password (throws "Wrong sync password" otherwise). */
export async function openCopy(c: Copy, password: string): Promise<AppData> {
  const f = JSON.parse(await c.store.download(c.file.id)) as SyncFile;
  if (f.format !== 'finplan-sync') throw new Error('Not a FinPlan sync file');
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const raw = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unb64(f.kdf.salt), iterations: f.kdf.iter }, base, 256)) as Uint8Array<ArrayBuffer>;
  const bytes = await open(await importDataKey(raw), { iv: f.iv, ct: f.ct } as Box, AAD).catch(() => { throw new Error('Wrong sync password'); });
  return migrate(JSON.parse(dec.decode(bytes)));
}
