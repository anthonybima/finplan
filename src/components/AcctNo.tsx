import { useState } from 'react';
import type { Account } from '../lib/types';
import { cleanNo, showNo } from '../lib/accountNo';
import { toast } from './ui';

const KEY = 'finplan.hideNumbers'; // a display preference only (not data)
/** Show/hide full account numbers, shared by every page that lists accounts. Shown by default (the app is protected at sign-in). */
export function useRevealNumbers() {
  const [reveal, setS] = useState(() => { try { return localStorage.getItem(KEY) !== '1'; } catch { return true; } });
  const setReveal = (f: (v: boolean) => boolean) => setS((v) => { const n = f(v); try { localStorage.setItem(KEY, n ? '0' : '1'); } catch { /* */ } return n; });
  return [reveal, setReveal] as const;
}

/** Account number: masked (···9990) or, when revealed, the full number; click to copy. */
export function AcctNo({ a, reveal }: { a: Account; reveal: boolean }) {
  const t = showNo(a, reveal); if (!t) return null;
  if (!reveal || !a.accountNo) return <span className="acct-no" title="Account number (Show numbers to see it)">{t}</span>;
  return <button className="acct-no btnlike" title="Copy account number" onClick={(e) => { e.stopPropagation(); navigator.clipboard?.writeText(cleanNo(a.accountNo!)).then(() => toast('Account number copied')).catch(() => {}); }}>{t}</button>;
}
