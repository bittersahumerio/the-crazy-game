// ─────────────────────────────────────────────────────────────────────────────────────────────
// preview — what a shared link shows: the title, the line under it and the facts on the card, for every game and coin
// page on every chain (2026-12-22). app/preview/[kind]/[chain]/[id]/route.js draws the card from the same facts.
//
// WHY: /coin/<mint>, /<chain>/<id> and /<chain>/coin/<address> are CLIENT pages, which cannot export metadata, so every
// one of those links unfurled in X and Telegram as the general site card, with the homepage as its address.
//
// ⛔ SERVER ONLY, AND IT MUST NOT IMPORT lib/bnbGame.js: that file is 'use client', and a layout that calls into it gets
//    "Attempted to call x() from the server". Hence the small chain table here; every value in it is permanent.
// ⭐ CHEAP BY DESIGN: the ledgers answer (no chain reads), a coin's name is asked for once and kept. /api/coin/<mint> costs
//    RPC calls, so it is asked only about a coin that has no game at all.
// ⚠️ UNKNOWN MEANS GENERIC. A game or coin we cannot read returns null, the page then inherits the site's own card, and
//    nothing is guessed: no pot without its decimals and ticker, no branded card for a coin that never played here.
// ─────────────────────────────────────────────────────────────────────────────────────────────
import { createPublicClient, fallback, http } from 'viem';
import { fetchRates, contractOf } from '@/lib/usdServer';
import { gameRate, usdOf } from '@/lib/usdMath';

// This host's own origin on both sites (NEXT_PUBLIC_SITE_URL is unset on staging, where it would name production).
export const ORIGIN = process.env.NEXT_PUBLIC_API_URL || process.env.NEXT_PUBLIC_SITE_URL || 'https://thecrazygame.fun';
const STAGING = process.env.NEXT_PUBLIC_STAGING === 'true' || process.env.NEXT_PUBLIC_STAGING === '1';
const BASES = [...new Set([process.env.INTERNAL_API_URL, STAGING ? 'http://127.0.0.1:3012' : 'http://127.0.0.1:3002', ORIGIN].filter(Boolean))];

const rpcs = (v, d) => (v || d).split(',').map((u) => u.trim()).filter(Boolean);
export const EVM = {
  bsc: { label: 'BNB Chain', path: '/bnb', native: 'BNB', wrapped: '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c', rpcs: rpcs(process.env.NEXT_PUBLIC_BNB_RPC_URLS, 'https://bsc-dataseed.bnbchain.org,https://bsc-dataseed1.defibit.io') },
  arc: { label: 'Arc', path: '/arc', native: 'USDC', wrapped: '0x3600000000000000000000000000000000000000', rpcs: rpcs(process.env.NEXT_PUBLIC_ARC_RPC_URLS, 'https://rpc.mainnet.arc.io,https://arc.drpc.org') },
  robinhood: { label: 'Robinhood Chain', path: '/robinhood', native: 'ETH', wrapped: '0x0bd7d308f8e1639fab988df18a8011f41eacad73', rpcs: rpcs(process.env.NEXT_PUBLIC_ROBINHOOD_RPC_URLS, 'https://rpc.mainnet.chain.robinhood.com') },
  base: { label: 'Base', path: '/base', native: 'ETH', wrapped: '0x4200000000000000000000000000000000000006', rpcs: rpcs(process.env.NEXT_PUBLIC_BASE_RPC_URLS, 'https://base-rpc.publicnode.com,https://mainnet.base.org') },
  hyperevm: { label: 'HyperEVM', path: '/hyperevm', native: 'HYPE', wrapped: '0x5555555555555555555555555555555555555555', rpcs: rpcs(process.env.NEXT_PUBLIC_HYPEREVM_RPC_URLS, 'https://hyperliquid-rpc.publicnode.com,https://rpc.purroofgroup.com') },
  arbitrum: { label: 'Arbitrum', path: '/arbitrum', native: 'ETH', wrapped: '0x82af49447d8a07e3bd95bd0d56f35241523fbab1', rpcs: rpcs(process.env.NEXT_PUBLIC_ARBITRUM_RPC_URLS, 'https://arb1.arbitrum.io/rpc,https://arbitrum.drpc.org') },
};
const WSOL = 'So11111111111111111111111111111111111111112';
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const GAME_RE = /^[0-9]{1,9}$/;
const RECORDS = ['arc', 'robinhood', 'base', 'arbitrum'];          // chains whose launches keep a record on this host

/**
 * JSON from our own backend, nearest address first; a 404 is an answer, anything else tries the next.
 * ⛔ NOT `next: { revalidate }`: that cache answers with whatever it stored last, HOWEVER OLD, and refreshes afterwards. The
 *    first visitor of a shared link is X or Telegram, so they would keep the old answer: game #19, long claimed, still read
 *    "waiting for the last bettor" (2026-12-22). Here an answer older than `keep` seconds is never used.
 */
const ANSWERS = new Map();                                          // path -> { at, json: Promise }
async function ask(path) {
  for (const base of BASES) {
    try {
      const r = await fetch(base + path, { cache: 'no-store', signal: AbortSignal.timeout(6000) });
      if (r.ok) return await r.json();
      if (r.status === 404 || r.status === 400) return null;
    } catch { /* the next address */ }
  }
  return undefined;                                                 // nobody answered: not worth keeping
}
function api(path, keep) {
  const hit = ANSWERS.get(path);
  if (hit && Date.now() - hit.at < keep * 1000) return hit.json;
  const json = ask(path).then((j) => { if (j === undefined) ANSWERS.delete(path); return j ?? null; });
  ANSWERS.delete(path);
  ANSWERS.set(path, { at: Date.now(), json });
  if (ANSWERS.size > 300) ANSWERS.delete(ANSWERS.keys().next().value);
  return json;
}

/** A launch record (/launchpad/<chain>/record): it is this site's own route, so only this site's address answers. */
async function launchRecord(chain, q) {
  if (!RECORDS.includes(chain)) return null;
  try {
    const r = await fetch(ORIGIN + '/launchpad/' + chain + '/record?' + q, { cache: 'no-store', signal: AbortSignal.timeout(6000) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

// ── amounts and clocks ───────────────────────────────────────────────────────────────────────
/** A pot as a person reads it: 10,468 · 14.2 · 0.01356. null when the decimals are unknown. */
export function amountText(units, decimals) {
  if (units == null || !Number.isInteger(decimals)) return null;
  const n = Number(BigInt(units)) / 10 ** decimals;
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n >= 1000) return Math.floor(n).toLocaleString('en-US');
  if (n >= 1) return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return n.toLocaleString('en-US', { maximumSignificantDigits: 4, maximumFractionDigits: 8 });
}
export function leftText(secs) {
  const s = Math.max(0, Math.floor(secs));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d) return d + 'd ' + h + 'h';
  if (h) return h + 'h ' + m + 'm';
  return m ? m + 'm' : 'under 1m';
}

/** Where a game stands, from its ledger row. `frozen`: on an earlier contract, whose row stopped being followed. */
function stateOf(g, pot, frozen) {
  const now = Math.floor(Date.now() / 1000);
  const end = Number(g.timer_end || 0), opens = Number(g.opens_at || 0);
  if (g.jackpot_claimed) return { state: 'ended', end, amount: g.final_jackpot };
  if (frozen || !g.is_active) return { state: 'ended', end, amount: null };
  if (opens > now) return { state: 'opening', end: opens, amount: pot };
  if (end > now) return { state: 'live', end, amount: pot };
  return { state: 'over', end, amount: pot };
}
const positive = (a, b) => { const x = BigInt(a || 0) - BigInt(b || 0); return x > 0n ? x : 0n; };
/** The game a coin page leads with: the live one, else the newest (the page's own rule). */
const featuredOf = (rows) => rows.find((g) => g.is_active && !g.jackpot_claimed && !g.v) || rows[0] || null;

/** What `amount` was worth: now for a running game, at its end for a finished one. For the CARD only: words are kept too long. */
async function usdFor(s, chain, token, id, decimals, v = null) {
  if (s.amount == null || decimals == null) return null;
  const contract = chain === 'solana' ? '' : await contractOf(chain, v);
  return usdOf(gameRate(await fetchRates(), { chain, token, id, contract, over: s.state === 'ended' || s.state === 'over', end: s.end }), s.amount, decimals);
}

// ── Solana ───────────────────────────────────────────────────────────────────────────────────
async function solToken(mint) {
  const t = await api('/api/tokens/' + mint + '/meta', 3600);
  if (!t) return { name: null, symbol: '', decimals: null, image: null };
  if (mint === WSOL) return { ...t, name: 'SOL', symbol: 'SOL' };            // nobody calls it Wrapped SOL
  return { name: t.name, symbol: t.symbol || '', decimals: t.decimals, image: t.image };
}
const solGame = (g) => stateOf(g, positive(g.pool_balance, g.reserved_balance), false);
/** Its own upload, then the coin's art through our proxy, then what the metadata names. */
const solPictures = (g, mint, meta) => [
  g && g.image_url && g.image_url.startsWith('/') ? g.image_url : null,
  mint ? '/api/coin/' + mint + '/image' : null,
  g && g.image_url && !g.image_url.startsWith('/') ? g.image_url : null,
  meta.image,
].filter(Boolean);

async function solGamePreview(id) {
  if (!/^[1-9A-HJ-NP-Za-km-z0]{1,44}$/.test(id)) return null;
  const g = await api('/api/games/' + id, FRESH);
  if (!g || !g.name) return null;
  const t = g.token_mint ? await solToken(g.token_mint) : { symbol: '', decimals: null };
  const s = solGame(g);
  return {
    kind: 'game', chainLabel: 'Solana', path: '/games/' + id, name: g.name, ticker: t.symbol,
    gameLabel: g.game_number ? 'Game #' + g.game_number : 'Game',
    ...s, amount: amountText(s.amount, t.decimals), usd: await usdFor(s, 'solana', g.token_mint, g.game_number, t.decimals), pictures: solPictures(g, g.token_mint, t),
  };
}
async function solCoinPreview(mint) {
  if (!MINT_RE.test(mint)) return null;
  const list = await api('/api/games?token=' + mint + '&status=all&limit=50', FRESH);
  const g = featuredOf((list && list.games) || []);
  // No game yet: only a coin launched here gets a card of its own.
  if (!g) { const c = await api('/api/coin/' + mint, 60); if (!c || !c.bot) return null; }
  const t = await solToken(mint);
  const s = g ? solGame(g) : { state: 'none' };
  if (!t.name && !t.symbol && !g) return null;
  return {
    kind: 'coin', chainLabel: 'Solana', path: '/coin/' + mint, name: t.name || t.symbol || g.name, ticker: t.symbol,
    gameLabel: g && g.game_number ? 'Game #' + g.game_number : '',
    ...s, amount: amountText(s.amount, t.decimals), usd: g ? await usdFor(s, 'solana', mint, g.game_number, t.decimals) : null, pictures: solPictures(g, mint, t),
  };
}

// ── the EVM chains ───────────────────────────────────────────────────────────────────────────
const TOKEN_ABI = ['name', 'symbol'].map((name) => ({ type: 'function', name, stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] }));
const NAMES = new Map();                                            // chain:token -> { name, symbol }; they never change
async function evmToken(chain, token) {
  const c = EVM[chain];
  if (String(token).toLowerCase() === c.wrapped) return { name: c.native, symbol: c.native, native: true };
  const key = chain + ':' + String(token).toLowerCase();
  if (NAMES.has(key)) return NAMES.get(key);
  const pub = createPublicClient({ transport: fallback(c.rpcs.map((u) => http(u, { timeout: 4000, retryCount: 0 }))) });
  const read = (functionName) => pub.readContract({ address: token, abi: TOKEN_ABI, functionName }).then((s) => String(s).trim(), () => '');
  const [name, symbol] = await Promise.all([read('name'), read('symbol')]);
  const out = { name, symbol };
  if (symbol) { NAMES.set(key, out); if (NAMES.size > 1000) NAMES.delete(NAMES.keys().next().value); }
  return out;
}
const evmGame = (g, v) => stateOf(g, BigInt(g.jackpot || 0), Boolean(v || g.v));
// The game's own upload, then our launch record's (the only source for an Arc or Robinhood coin), then the coin's own.
const evmPictures = (chain, g, token, rec) => [
  g && g.image_url,
  rec && (rec.logo || rec.imageURI),
  token ? '/api/bnb/coin/' + token + '/image' + (chain === 'base' || chain === 'arbitrum' ? '?chain=' + chain : '') : null,
].filter(Boolean);
const decimalsOf = (g) => (g.token_decimals == null ? null : Number(g.token_decimals));

async function evmGamePreview(chain, id, v) {
  if (!GAME_RE.test(id)) return null;
  // Oldest first, so game N sits at or just before row N (hidden games close the gap from below).
  const n = Number(id);
  const list = await api('/api/bnb/games?chain=' + chain + '&status=all&order=ASC&limit=50&offset=' + Math.max(0, n - 50) + (v ? '&v=' + v : ''), FRESH);
  const g = ((list && list.games) || []).find((x) => String(x.game_id) === String(n));
  if (!g) return null;
  const t = await evmToken(chain, g.token);
  const rec = t.native ? null : await launchRecord(chain, 'token=' + g.token);
  const s = evmGame(g, v);
  return {
    kind: 'game', chainLabel: EVM[chain].label, path: EVM[chain].path + (v ? '/v' + v : '') + '/' + n,
    name: g.name || (t.symbol ? t.symbol + ' game' : 'Game'), ticker: t.symbol, gameLabel: 'Game #' + n,
    ...s, amount: t.symbol ? amountText(s.amount, decimalsOf(g)) : null, usd: t.symbol ? await usdFor(s, chain, g.token, n, decimalsOf(g), v || g.v) : null,
    pictures: evmPictures(chain, g, t.native ? null : g.token, rec),
  };
}
async function evmCoinPreview(chain, id) {
  let rec = null, token = id;
  if (!ADDR_RE.test(id)) {                                          // the link in a coin's metadata carries our launch id
    if (!/^[0-9a-f]{8,32}$/.test(id)) return null;
    rec = await launchRecord(chain, 'id=' + id);
    token = rec && rec.token;
    if (!ADDR_RE.test(String(token || ''))) return null;
  }
  const list = await api('/api/bnb/games?chain=' + chain + '&status=all&history=1&limit=50&token=' + token, FRESH);
  const g = featuredOf((list && list.games) || []);
  if (!rec) rec = await launchRecord(chain, 'token=' + token);
  if (!g && !rec) return null;                                      // never played here, never launched here
  const t = await evmToken(chain, token);
  const s = g ? evmGame(g, null) : { state: 'none' };
  if (!t.name && !t.symbol) return null;
  return {
    kind: 'coin', chainLabel: EVM[chain].label, path: EVM[chain].path + '/coin/' + token, name: t.name || t.symbol, ticker: t.symbol,
    gameLabel: g ? 'Game #' + g.game_id : '',
    ...s, amount: g && t.symbol ? amountText(s.amount, decimalsOf(g)) : null, usd: g && t.symbol ? await usdFor(s, chain, g.token, g.game_id, decimalsOf(g), g.v) : null,
    pictures: evmPictures(chain, g, t.native ? null : token, rec),
  };
}

const FRESH = 20;                                                   // seconds a game's state may be old, on a card or in a title
/** Everything a card or a title needs, or null. */
export async function loadPreview({ kind, chain, id, v = null }) {
  try {
    const key = String(id || '');
    if (chain === 'sol') return kind === 'coin' ? await solCoinPreview(key) : kind === 'game' ? await solGamePreview(key) : null;
    if (!Object.prototype.hasOwnProperty.call(EVM, chain)) return null;
    return kind === 'coin' ? await evmCoinPreview(chain, key) : kind === 'game' ? await evmGamePreview(chain, key, v) : null;
  } catch (e) {
    console.warn('[preview] ' + kind + '/' + chain + '/' + id + ': ' + e.message);
    return null;
  }
}

// ── the metadata ─────────────────────────────────────────────────────────────────────────────
const RULE = 'Whoever holds the last bet when the timer runs out takes it.';
// ⚠️ No clock in these words: search engines keep them for weeks. The card carries it, with the time it was read.
function describe(p) {
  const sum = p.amount ? p.amount + ' ' + p.ticker : null;
  const on = ' on ' + p.chainLabel;
  if (p.state === 'live') return sum ? 'Live' + on + ': ' + sum + ' in the pot. ' + RULE : 'Live' + on + '. Whoever holds the last bet when the timer runs out takes the pot.';
  if (p.state === 'opening') return (sum ? sum + ' in the pot' : 'A new game') + on + ', betting opens soon. ' + (sum ? RULE : 'The last bettor takes the pot.');
  if (p.state === 'over') return 'Time is up' + on + (sum ? ': ' + sum + ' is waiting for the last bettor.' : '. The pot is waiting for the last bettor.');
  if (p.state === 'ended') return (p.kind === 'coin' ? 'Latest game' : 'Finished') + on + ': the last bettor took ' + (sum || 'the pot') + '.';
  return p.name + on + ', on The Crazy Game: the last bettor takes the pot.';
}
const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

async function metadataFor(q) {
  const p = await loadPreview(q);
  if (!p) return {};                                                // inherit the site's own card, never a guess
  const head = p.kind === 'coin'
    ? (p.ticker && !same(p.ticker, p.name) ? p.name + ' ($' + p.ticker + ')' : p.name)
    : p.name + ' — ' + p.gameLabel + (p.chainLabel === 'Solana' ? '' : ' on ' + p.chainLabel);
  const title = head + ' | The Crazy Game';
  const description = describe(p);
  // ⭐ ?t= is the minute: X keeps a picture by its address, so a link shared again later must name a new one.
  const image = {
    url: ORIGIN + '/preview/' + q.kind + '/' + q.chain + '/' + encodeURIComponent(q.id) + '?' + (q.v ? 'v=' + q.v + '&' : '') + 't=' + Math.floor(Date.now() / 60000),
    width: 1200, height: 630, type: 'image/png', alt: head + ' on The Crazy Game',
  };
  return {
    // `absolute`: the root layout's title template does not reach this deep (see games/[gameId]/layout.js, 2026-09).
    title: { absolute: title },
    description,
    alternates: { canonical: p.path },
    openGraph: { type: 'website', siteName: 'The Crazy Game', title, description, url: ORIGIN + p.path, images: [image] },
    twitter: { card: 'summary_large_image', site: '@thecraziestgame', title, description, images: [image] },
  };
}

export const solGameMetadata = async (params) => metadataFor({ kind: 'game', chain: 'sol', id: (await params).gameId });
export const solCoinMetadata = async (params) => metadataFor({ kind: 'coin', chain: 'sol', id: (await params).mint });
export const evmCoinMetadata = async (chain, params) => metadataFor({ kind: 'coin', chain, id: (await params).address });
/** /<chain>/<id>, and /<chain>/v<N>/<id> on an earlier contract (contract history). */
export async function evmGameMetadata(chain, params) {
  const { gameId, n } = await params;
  if (n === undefined) return metadataFor({ kind: 'game', chain, id: gameId });
  const m = /^v(\d{1,3})$/.exec(String(gameId));
  return m ? metadataFor({ kind: 'game', chain, id: n, v: Number(m[1]) }) : {};
}
