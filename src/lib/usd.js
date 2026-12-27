'use client';
// lib/usd.js — the page's one copy of the dollar prices (GET /api/usd), shared by every card on it.
//
// ⭐ ONE REQUEST A MINUTE PER TAB, however many cards are on the page, and none while nobody is looking at the tab
//    (lib/useVisiblePolling says what forever-polling tabs cost us).
import { useSyncExternalStore } from 'react';
import { EMPTY } from '@/lib/usdMath';

const API = process.env.NEXT_PUBLIC_API_URL || '';
const EVERY_MS = 60 * 1000;

let rates = EMPTY;
let readAt = 0;
let busy = false;
let timer = null;
const listeners = new Set();

async function refresh() {
  if (busy || document.hidden || Date.now() - readAt < EVERY_MS - 1000) return;
  busy = true;
  try {
    const r = await fetch(API + '/api/usd');
    const j = r.ok ? await r.json() : null;
    if (j && j.coins && j.ended) { rates = j; listeners.forEach((f) => f()); }
  } catch { /* coins only until the next try */ }
  readAt = Date.now();
  busy = false;
}

function subscribe(redraw) {
  listeners.add(redraw);
  if (!timer) {
    timer = setInterval(refresh, EVERY_MS);
    document.addEventListener('visibilitychange', refresh);
  }
  refresh();
  return () => {
    listeners.delete(redraw);
    if (listeners.size || !timer) return;
    clearInterval(timer); timer = null;
    document.removeEventListener('visibilitychange', refresh);
  };
}
const current = () => rates;
const onServer = () => EMPTY;

/** The prices, for rateOf() and gameRate() in lib/usdMath. Empty until they arrive; the component redraws when they do. */
export function useRates() {
  return useSyncExternalStore(subscribe, current, onServer);
}
