import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, KeyRound, Trash2, UserPlus, Users } from 'lucide-react';
import { Card, toast } from './ui';
import { useIntent } from '../lib/intent';
import { createInvite, listInvites, listUsers, removeUser, resetLink, revokeInvite, useIsOwner, type CloudInvite, type CloudUser, type Link } from '../lib/users';

const day = (t: number | string | null) => (t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const when = (t: number | null) => (t ? `${day(t)} ${new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'never');
const size = (b: number) => (b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);

/** A link to hand over, with a Copy button. */
function LinkBox({ link, what, onClose }: { link: Link; what: string; onClose: () => void }) {
  const copy = () => navigator.clipboard.writeText(link.url).then(() => toast('Link copied'), () => toast('Select the link and copy it'));
  return (
    <div className="card" style={{ padding: 12, margin: '10px 0' }}>
      <div className="small" style={{ marginBottom: 6 }}><b>{what}</b></div>
      <div className="row"><input className="input" readOnly value={link.url} onFocus={(e) => e.target.select()} style={{ flex: 1, minWidth: 0 }} />
        <button className="btn primary sm" onClick={copy}><Copy size={14} /> Copy</button><button className="btn sm" onClick={onClose}>Done</button></div>
      <div className="small muted" style={{ marginTop: 6 }}>Single use, expires {day(link.expiresAt)}. Anyone with this link can use it once, so send it privately.</div>
    </div>
  );
}

/** Settings card for the server's owner: people with an account, invite links, password-reset links, removal. Members never see it. */
export function UsersCard() {
  const owner = useIsOwner();
  const [users, setUsers] = useState<CloudUser[]>([]); const [invites, setInvites] = useState<CloudInvite[]>([]);
  const [open, setOpen] = useState(false); const [email, setEmail] = useState(''); const [days, setDays] = useState(7);
  const [link, setLink] = useState<{ link: Link; what: string } | null>(null);
  const [rm, setRm] = useState<{ u: CloudUser; typed: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const top = useRef<HTMLDivElement>(null);

  const load = useCallback(() => Promise.all([listUsers(), listInvites()]).then(([u, i]) => { setUsers(u); setInvites(i); }, (e) => toast(e?.message || 'Could not load users')), []);
  useEffect(() => { if (owner) load(); }, [owner, load]);
  useIntent(['inviteUser'], () => { setOpen(true); top.current?.scrollIntoView({ block: 'center' }); }); // spotlight: "Invite a user"
  if (!owner) return null;

  const act = async (fn: () => Promise<unknown>, fail: string) => { setBusy(true); try { await fn(); await load(); } catch (e: any) { toast(e?.message || fail); } setBusy(false); };
  const invite = () => act(async () => { setLink({ link: await createInvite(email, days), what: `Invite link${email.trim() ? ` for ${email.trim()}` : ''}` }); setEmail(''); setOpen(false); }, 'Could not create the invite');
  const reset = (u: CloudUser) => act(async () => setLink({ link: await resetLink(u.id), what: `Password reset link for ${u.email}` }), 'Could not create the link');
  const remove = () => act(async () => { await removeUser(rm!.u.id, rm!.typed); toast(`${rm!.u.email} removed`); setRm(null); }, 'Could not remove the user');
  const pending = invites.filter((i) => i.status === 'pending');

  return (
    <Card title={<><Users size={17} style={{ verticalAlign: -3 }} /> Users</>} action={<button className="btn sm primary" onClick={() => setOpen(!open)}><UserPlus size={14} /> Invite someone</button>}>
      <div ref={top} />
      <p className="small muted" style={{ marginTop: 0 }}>You are the owner of this server. Each person has their own separate data. Only you see this card.</p>
      {open && (
        <div className="form" style={{ marginBottom: 10 }}>
          <label className="field">Their email (optional: the link then only works for it)<input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" /></label>
          <label className="field">Link valid for<select className="input" value={days} onChange={(e) => setDays(Number(e.target.value))}>{[1, 3, 7, 14, 30].map((d) => <option key={d} value={d}>{d} day{d > 1 ? 's' : ''}</option>)}</select></label>
          <button className="btn primary" disabled={busy} onClick={invite}>Create invite link</button>
        </div>
      )}
      {link && <LinkBox {...link} onClose={() => setLink(null)} />}
      {users.map((u) => (
        <div key={u.id} style={{ padding: '8px 0', borderTop: '1px solid var(--line)' }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div style={{ minWidth: 0 }}><b style={{ overflowWrap: 'anywhere' }}>{u.email}</b> <span className={`pill ${u.role === 'owner' ? 'good' : ''}`}>{u.role}</span>
              <div className="small muted">Last active {when(u.last_seen)} · {u.rows} records · {size(u.bytes)} · {u.passkeys ? `${u.passkeys} passkey${u.passkeys > 1 ? 's' : ''}` : 'no passkey'}</div></div>
            {u.role === 'member' && <div className="row">
              <button className="btn sm" disabled={busy} onClick={() => reset(u)}><KeyRound size={14} /> Reset password link</button>
              <button className="btn sm danger" onClick={() => setRm({ u, typed: '' })}><Trash2 size={14} /> Remove</button></div>}
          </div>
          {rm?.u.id === u.id && (
            <div className="small" style={{ marginTop: 8 }}>
              <p style={{ margin: '0 0 6px' }}>This permanently deletes <b>{u.email}</b> and <b>all their data</b>. Type their email to confirm.</p>
              <div className="row"><input className="input" value={rm.typed} onChange={(e) => setRm({ u, typed: e.target.value })} placeholder={u.email} style={{ flex: 1, minWidth: 0 }} />
                <button className="btn danger sm" disabled={busy || rm.typed.trim().toLowerCase() !== u.email} onClick={remove}>Delete user and data</button><button className="btn sm" onClick={() => setRm(null)}>Cancel</button></div>
            </div>
          )}
        </div>
      ))}
      {pending.length > 0 && <>
        <div className="small muted" style={{ margin: '12px 0 4px' }}>Pending links</div>
        {pending.map((i) => (
          <div key={i.id} className="row small" style={{ justifyContent: 'space-between', padding: '4px 0' }}>
            <span>{i.kind === 'reset' ? 'Password reset' : 'Invite'}{i.email ? ` · ${i.email}` : ''} <span className="muted">· expires {day(i.expires_at)}</span></span>
            <button className="btn sm" disabled={busy} onClick={() => act(() => revokeInvite(i.id), 'Could not revoke')}>Revoke</button>
          </div>
        ))}
      </>}
    </Card>
  );
}
