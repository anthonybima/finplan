/**
 * "Go there and do this": a tiny hand-off from the spotlight search (or any other place) to a view that owns local state,
 * e.g. open the edit form of an account in Portfolio, or prefill the search box in Transactions.
 * The sender posts an intent and navigates; the view that handles that kind of intent picks it up as soon as it is mounted
 * (or right away when it already is). An intent nobody picked up within a few seconds is dropped.
 */
import { useEffect, useRef } from 'react';
import type { AccountKind } from './types';

export type Intent =
  | { t: 'account'; id: string }                                              // Portfolio: open this account's edit form
  | { t: 'loan'; id: string }                                                 // Portfolio: Loans tab with this loan opened
  | { t: 'newAccount'; kind?: AccountKind; loan?: 'from' | 'to' }              // Portfolio: add form (a loan form for `loan`)
  | { t: 'wealthTab'; tab: string }                                           // Portfolio: show this tab
  | { t: 'wealthDo'; what: 'estatement' | 'newPortfolio' }                    // Portfolio: open the e-statement import / the new-portfolio form
  | { t: 'txnScan' }                                                          // Transactions: open Scan receipt
  | { t: 'txnSearch'; q: string }                                             // Transactions: prefill the search box
  | { t: 'market'; symbol: string }                                           // Markets: open this symbol
  | { t: 'viz'; id: string }                                                  // Visualize: show this chart
  | { t: 'inviteUser' }                                                       // Settings: open the owner's invite form
  | { t: 'security'; add?: boolean };                                         // Settings: scroll to Sign-in security (and add a passkey)

export type IntentKind = Intent['t'];
const TTL = 5000;
interface Waiting { i: Intent; at: number; seen: Set<object> } // `seen`: the handlers that already took it (several views can handle one kind)
let pending: Waiting | null = null;
const listeners = new Set<{ id: object; kinds: string[]; run: (i: Intent) => void }>();
const deliver = (l: { id: object; kinds: string[]; run: (i: Intent) => void }, w: Waiting) => {
  if (w.seen.has(l.id) || !l.kinds.includes(w.i.t) || Date.now() - w.at > TTL) return;
  w.seen.add(l.id); l.run(w.i);
};

/** Post an intent: every mounted handler of its kind runs now; a view that mounts within a few seconds (after navigation) runs it then. */
export function sendIntent(i: Intent) {
  pending = { i, at: Date.now(), seen: new Set() };
  for (const l of [...listeners]) deliver(l, pending);
}

/** A view's code is about to load: call the returned function once it has, so a slow download does not expire the waiting intent. */
export function holdIntent() {
  const w = pending && Date.now() - pending.at <= TTL ? pending : null;
  return () => { if (w && !w.seen.size) w.at = Date.now(); };
}

/** Handle intents of these kinds while mounted (also one that was sent just before mounting). The handler may be a new function every render. */
export function useIntent(kinds: IntentKind[], handler: (i: Intent) => void) {
  const h = useRef(handler); h.current = handler;
  const id = useRef({}); const k = kinds.join('|');
  useEffect(() => {
    const l = { id: id.current, kinds: k.split('|'), run: (i: Intent) => h.current(i) };
    listeners.add(l);
    if (pending) deliver(l, pending);
    return () => { listeners.delete(l); };
  }, [k]);
}

/** Test helper: forget any waiting intent. */
export const clearIntent = () => { pending = null; };
