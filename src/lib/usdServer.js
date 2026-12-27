// lib/usdServer.js — the dollar prices for pages and pictures drawn on the server (win pages, link previews).
// The browser's copy is lib/usd.js; both read GET /api/usd and both use lib/usdMath. SERVER ONLY.
import { EMPTY } from '@/lib/usdMath';

const STAGING = process.env.NEXT_PUBLIC_STAGING === 'true' || process.env.NEXT_PUBLIC_STAGING === '1';
const BASES = [...new Set([process.env.INTERNAL_API_URL, STAGING ? 'http://127.0.0.1:3012' : 'http://127.0.0.1:3002',
  process.env.NEXT_PUBLIC_API_URL].filter(Boolean))];

async function ask(path) {
  for (const base of BASES) {
    try {
      const r = await fetch(base + path, { cache: 'no-store', signal: AbortSignal.timeout(3000) });
      if (r.ok) return await r.json();
      if (r.status === 404 || r.status === 400) return null;
    } catch { /* the next address */ }
  }
  return null;
}

let kept = null;                                                    // { at, rates }
/** The prices, at most 20 seconds old. Never throws: without them the page simply shows coins. */
export async function fetchRates() {
  if (kept && Date.now() - kept.at < 20_000) return kept.rates;
  const j = await ask('/api/usd');
  kept = { at: Date.now(), rates: j && j.coins && j.ended ? j : EMPTY };
  return kept.rates;
}

const contracts = new Map();                                        // chain -> { at, answer }
/** The game contract a chain's games are on: the current one, or the earlier one numbered `v`. '' when unknown. */
export async function contractOf(chain, v = null) {
  let hit = contracts.get(chain);
  if (!hit || Date.now() - hit.at > 600_000) {
    const answer = await ask('/api/bnb/contracts?chain=' + chain);
    if (!answer) return '';
    hit = { at: Date.now(), answer };
    contracts.set(chain, hit);
  }
  if (!v) return hit.answer.current || '';
  const e = (hit.answer.earlier || []).find((x) => x.v === Number(v));
  return e ? e.game : '';
}
