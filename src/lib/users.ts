/** FinPlan Cloud user administration (owner only): who has an account, invite links, password-reset links. Server: /api/admin/* in server/server.mjs. */
import { useEffect, useState } from 'react';
import * as Srv from './serverCloud';

export interface CloudUser { id: string; email: string; role: 'owner' | 'member'; created_at: string; last_seen: number | null; rows: number; bytes: number; passkeys: number }
export interface CloudInvite { id: string; kind: 'invite' | 'reset'; email: string | null; created_at: number; expires_at: number; used_at: number | null; used_by: string | null; status: 'pending' | 'expired' | 'used' }
export interface Link { id: string; url: string; expiresAt: number }

const admin = async <T,>(path: string, method = 'GET', body?: object): Promise<T> => (await Srv.call(`/admin${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) })).json();
export const listUsers = () => admin<CloudUser[]>('/users');
export const listInvites = () => admin<CloudInvite[]>('/invites');
export const createInvite = (email: string, days: number) => admin<Link>('/invites', 'POST', { ...(email.trim() ? { email: email.trim() } : {}), days });
export const revokeInvite = (id: string) => admin<{ ok: true }>(`/invites/${id}`, 'DELETE');
export const resetLink = (uid: string) => admin<Link>(`/users/${uid}/reset`, 'POST', {});
export const removeUser = (uid: string, confirm: string) => admin<{ ok: true }>(`/users/${uid}`, 'DELETE', { confirm });

/** Is the signed-in account the server's owner? (false until known, and in Claude / on the phone and desktop builds) */
export function useIsOwner(): boolean {
  const [owner, setOwner] = useState(false);
  useEffect(() => {
    if (!Srv.serverAvailable() || !Srv.session()) return;
    let off = false;
    Srv.call('/me').then((r) => r.json()).then((j) => { if (!off) setOwner(j.role === 'owner'); }, () => { /* not signed in */ });
    return () => { off = true; };
  }, []);
  return owner;
}
