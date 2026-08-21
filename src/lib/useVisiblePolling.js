import { useEffect, useRef } from 'react';

/**
 * Poll `fn` every `ms`, but ONLY while the tab is actually visible.
 *
 * ⛔ WHY. Every poller here ran forever in background tabs. Measured 2026-08-21: three game pages
 * left open in one browser produced 19,411 requests in 95 minutes — 79% of all site traffic — and
 * blew through Cloudflare's 100k/day Worker limit. Nobody was looking at any of them. The chat
 * poller alone fired every 3s per tab.
 *
 * ⭐ Hidden tabs poll ZERO times, and become current the instant they are focused again: the
 * visibility handler fetches immediately before restarting the interval, so switching back never
 * shows stale data. That is why this is better than simply lengthening the interval — a slower
 * poll still costs requests nobody reads, and makes the focused tab worse at the same time.
 *
 * ⚠️ Always fetches once on mount regardless, so first paint has data even if the tab starts hidden.
 */
export function useVisiblePolling(fn, ms, deps = []) {
  const saved = useRef(fn);
  saved.current = fn;

  useEffect(() => {
    saved.current();
    let id = null;
    const start = () => { if (id === null) id = setInterval(() => saved.current(), ms); };
    const stop = () => { if (id !== null) { clearInterval(id); id = null; } };
    const onVis = () => {
      if (document.hidden) stop();
      else { saved.current(); start(); }   // refresh first, then resume
    };
    if (!document.hidden) start();
    document.addEventListener('visibilitychange', onVis);
    return () => { stop(); document.removeEventListener('visibilitychange', onVis); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ms, ...deps]);
}
