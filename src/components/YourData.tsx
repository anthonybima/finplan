import { useState } from 'react';
import { Cloud, CloudOff, Download, Trash2 } from 'lucide-react';
import { Card, toast } from './ui';
import { serverMode } from '../lib/serverCloud';
import { downloadBackup, syncNow, useSaveStatus, type SaveStatus } from '../lib/serverData';
import * as Con from '../lib/connectorCloud';

const hhmm = (t?: number) => new Date(t || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
export const statusText = (s: SaveStatus) =>
  s.kind === 'saving' ? 'Saving…' : s.kind === 'offline' ? 'Offline — will save when back online' : s.kind === 'error' ? 'Not saved — retrying' : `Saved to server · ${hhmm(s.at)}`;

/** Save status in the sidebar / mobile header (server mode only); tap = save and check for changes now. */
export function SaveChip() {
  const s = useSaveStatus();
  if (!serverMode()) return null;
  const bad = s.kind === 'offline' || s.kind === 'error';
  return (
    <button className={`sync-chip ${bad ? 'warn' : ''}`} onClick={() => syncNow()} title={s.msg || 'Save and check for changes now'}>
      {bad ? <CloudOff size={14} /> : <Cloud size={14} />}{statusText(s)}
    </button>
  );
}

/** Settings card (server mode): where the data lives, backup, delete. */
export function YourDataCard({ onDelete }: { onDelete: () => void }) {
  const s = useSaveStatus(); const [arm, setArm] = useState(false); const [busy, setBusy] = useState(false);
  if (!serverMode()) return null;
  return (
    <Card title={<><Cloud size={17} style={{ verticalAlign: -3 }} /> Your data</>}>
      <p className="small muted" style={{ marginTop: 0 }}>Stored on your FinPlan server (SQLite), not on this device. Every phone and computer that signs in to your FinPlan Cloud account sees the same data.</p>
      <div className="row small" style={{ marginBottom: 10 }}>
        <span className={`pill ${s.kind === 'saved' ? 'good' : s.kind === 'saving' ? '' : 'bad'}`}>{s.kind === 'saved' ? 'Up to date' : s.kind === 'saving' ? 'Saving…' : 'Not saved'}</span>
        <span className="muted">{statusText(s)}</span>
      </div>
      <div className="row">
        <button className="btn primary sm" disabled={busy} onClick={async () => { setBusy(true); try { await downloadBackup(); } catch (e: any) { toast(e?.message || 'Could not download'); } setBusy(false); }}><Download size={14} /> Download backup</button>
        <button className="btn sm danger" onClick={() => { if (!arm) { setArm(true); setTimeout(() => setArm(false), 4000); return; } setArm(false); onDelete(); }}>
          <Trash2 size={14} /> {arm ? 'Tap again to delete everything on the server' : 'Delete all my data'}</button>
      </div>
    </Card>
  );
}

export function ConnectorHelp() {
  return (
    <details className="small" style={{ marginBottom: 10 }}>
      <summary style={{ cursor: 'pointer' }}>First time: add the <b>{Con.CONNECTOR}</b> connector to Claude</summary>
      <ol style={{ paddingLeft: 18 }}>
        <li>claude.ai → <b>Settings → Connectors → Add custom connector</b>.</li>
        <li>Name: <b>{Con.CONNECTOR}</b> · URL: <code style={{ userSelect: 'all' }}>{Con.CONNECTOR_URL}</code> → Add → <b>Connect</b>.</li>
        <li>Sign in with your FinPlan Cloud email + password (the website account) and allow.</li>
        <li>Back here, tap Try again and allow FinPlan to use the connector.</li>
      </ol>
    </details>
  );
}
