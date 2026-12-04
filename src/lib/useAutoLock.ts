import { useEffect } from 'react';
import { autoLockMinutes } from './auth';

/** Calls `lock` after the idle time (default: the auto-lock setting) (also when a background tab comes back later than that). */
export function useAutoLock(active: boolean, lock: () => void, minutes = autoLockMinutes()) {
  useEffect(() => {
    if (!active) return;
    const mins = minutes; if (!mins) return;
    let t = window.setTimeout(lock, mins * 60_000);
    const reset = () => { window.clearTimeout(t); t = window.setTimeout(lock, mins * 60_000); };
    const ev = ['mousemove', 'keydown', 'touchstart', 'scroll', 'click'];
    ev.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    let hiddenAt = 0;
    const vis = () => { if (document.hidden) hiddenAt = Date.now(); else if (hiddenAt && Date.now() - hiddenAt > mins * 60_000) lock(); else reset(); };
    document.addEventListener('visibilitychange', vis);
    return () => { window.clearTimeout(t); ev.forEach((e) => window.removeEventListener(e, reset)); document.removeEventListener('visibilitychange', vis); };
  }, [active, lock, minutes]);
}
