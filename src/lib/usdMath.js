// lib/usdMath.js — dollars beside coins: the arithmetic and the wording, usable on the server and in the browser.
// The prices come from GET /api/usd (backend routes/usd.js); the browser's copy is kept by lib/usd.js.
//
// ⛔ NO PRICE = NOTHING SHOWN. Every function here answers null rather than a guess, and the pages draw nothing for it.

export const EMPTY = { coins: {}, ended: {} };
// How long after its end a game may still borrow today's price, until its own (kept for good) has arrived.
const JUST_ENDED_S = 30 * 60;

const coinKey = (chain, token) => chain + ':' + (chain === 'solana' ? String(token) : String(token).toLowerCase());

/** Dollars per whole coin right now, or null. `chain`: 'solana' or a CHAINS key ('bsc', 'arc', ...). */
export function rateOf(rates, chain, token) {
  const v = token ? (rates || EMPTY).coins[coinKey(String(chain).split('@')[0], token)] : null;
  return v > 0 ? v : null;
}

/**
 * Dollars per whole coin for a game's own figures. A running game uses today's price; an ENDED one the price at the moment
 * it ended, because "the winner took ~$85" must stay true when the coin is dead a year later.
 * `game` = { chain, token, id, contract (EVM only), over, end (unix seconds) }
 */
export function gameRate(rates, game) {
  if (!game.over) return rateOf(rates, game.chain, game.token);
  const chain = String(game.chain).split('@')[0];
  const kept = (rates || EMPTY).ended[[chain, String(game.contract || '').toLowerCase(), String(game.id)].join(':')];
  if (kept > 0) return kept;
  return Date.now() / 1000 - Number(game.end) < JUST_ENDED_S ? rateOf(rates, game.chain, game.token) : null;
}

/** "~$85.30", "~$1,240", "~$1.2M", "<$0.01"; null when there is nothing to say. */
export function usdText(dollars) {
  const n = Number(dollars);
  if (!(n > 0) || !Number.isFinite(n)) return null;
  if (n < 0.01) return '<$0.01';
  if (n < 999.995) return '~$' + n.toFixed(2);
  if (n < 999999.5) return '~$' + Math.round(n).toLocaleString('en-US');
  return '~$' + n.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 });
}

/** An amount in the coin's smallest units (string, number or BigInt) as dollars, or null. */
export function usdOf(rate, raw, decimals) {
  if (!(rate > 0) || raw === null || raw === undefined || !Number.isInteger(Number(decimals))) return null;
  return usdText((Number(raw) / 10 ** Number(decimals)) * rate);
}

/** ' (~$85.30)' to put after an amount, or ''. */
export const usdParen = (text) => (text ? ' (' + text + ')' : '');
