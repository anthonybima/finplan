import { useEffect } from 'react';
import { autoLockMinutes } from './auth';

/** Real user input only: background polling (fetch) never fires any of these. */
export const ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'mousemove', 'keydown', 'touchstart', 'wheel', 'scroll', 'click'] as const;

export interface IdleHooks { warnSec?: number; onWarn?: () => void; onActive?: () => void }

/** Calls `lock` after the idle time (default: the auto-lock setting), also when a background tab comes back later than that.
 *  `hooks.onWarn` fires `warnSec` before the lock; `hooks.onActive` fires on input after a warning. */
export function useAutoLock(active: boolean, lock: () => void, minutes = autoLockMinutes(), hooks: IdleHooks = {}) {
  const { warnSec = 60, onWarn, onActive } = hooks;
  useEffect(() => {
    if (!active) return;
    const mins = minutes; if (!mins) return;
    const ms = mins * 60_000, warnMs = onWarn && ms > warnSec * 1000 ? ms - warnSec * 1000 : 0;
    let t = 0, w = 0, warned = false;
    const arm = () => {
      window.clearTimeout(t); window.clearTimeout(w);
      t = window.setTimeout(lock, ms);
      if (warnMs) w = window.setTimeout(() => { warned = true; onWarn!(); }, warnMs);
    };
    const reset = () => { if (warned) { warned = false; onActive?.(); } arm(); };
    arm();
    ACTIVITY_EVENTS.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    let hiddenAt = 0;
    const vis = () => { if (document.hidden) hiddenAt = Date.now(); else if (hiddenAt && Date.now() - hiddenAt > ms) lock(); else if (!document.hidden) reset(); };
    document.addEventListener('visibilitychange', vis);
    return () => { window.clearTimeout(t); window.clearTimeout(w); ACTIVITY_EVENTS.forEach((e) => window.removeEventListener(e, reset)); document.removeEventListener('visibilitychange', vis); };
  }, [active, lock, minutes, warnSec, onWarn, onActive]);
}
