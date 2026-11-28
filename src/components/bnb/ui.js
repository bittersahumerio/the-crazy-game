'use client';
// ─────────────────────────────────────────────────────────────────────────────────────────────
// The pieces every BNB surface needs, in one place.
//
// ⛔ CoinTile and Addr existed as TWO BYTE-IDENTICAL COPIES — one in the games list, one in the
//    game card — and the coin page would have been the third. They were compared and found
//    identical before being moved here, and moved verbatim rather than retyped. Solana keeps the
//    same shape in components/coin/ui.js.
// ─────────────────────────────────────────────────────────────────────────────────────────────
import { useState } from 'react';
import { shortAddr, chainOf } from '@/lib/bnbGame';

const API = process.env.NEXT_PUBLIC_API_URL || '';

export const PHASE_COLOR = {
  running: 'var(--status-open-fg)', cooldown: 'var(--status-warn-fg)', opening: 'var(--status-warn-fg)',
  held: 'var(--status-warn-fg)', claimable: 'var(--accent)', finished: 'var(--status-mute-fg)',
};

/**
 * The coin art, falling back to letters.
 *
 * ⛔ ALWAYS THROUGH OUR OWN ORIGIN, never a raw IPFS gateway. Three surfaces have been burned by
 * pointing a client straight at ipfs.io — the Telegram launch card most memorably, where the
 * fetcher rather than the URL was the problem. /api/bnb/coin/:address/image resolves
 * metaURI -> metadata -> image server-side, checks the content type, caps the size and caches.
 *
 * Its own component because each card needs its own failure state: one coin without art must not
 * blank the letters on every other card.
 */
// ⚠️ `chain` reaches the GAME image only. The game picture is stored per (contract, gameId) —
//    the backend's filename carries the contract for exactly that reason — while the coin image is
//    keyed by token address, which is already unique per chain.
// `v`: the game is on that EARLIER contract of the chain (contract history), whose pictures are its own.
export function CoinTile({ address, symbol, gameId, style, chain = 'bsc', v = null }) {
  // ⭐ A GAME'S OWN PICTURE FIRST, then the coin's art, then letters. The first is what the host
  //    uploads on /bnb/create (the Solana create page's GAME IMAGE, ported); its route answers 404
  //    when there is none, and that 404 is simply the cue to try the next source. Every step is our
  //    own origin, for the reason above.
  const srcs = [
    gameId != null ? API + '/api/bnb/games/' + gameId + '/image?chain=' + encodeURIComponent(chain) + (v ? '&v=' + v : '') : null,
    // A Base or Arbitrum coin is read on its own chain (a Clanker coin or one of our launchpad's keeps its picture's link
    // itself); every other chain keeps the BSC path.
    address ? API + '/api/bnb/coin/' + address + '/image' + (chain === 'base' || chain === 'arbitrum' ? '?chain=' + chain : '') : null,
  ].filter(Boolean);
  const [at, setAt] = useState(0);
  const src = srcs[at];
  return (
    <div style={style}>
      {src
        ? <img key={src} src={src} alt="" onError={() => setAt((i) => i + 1)}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
        : (symbol || '?').slice(0, 3).toUpperCase()}
    </div>
  );
}

/**
 * An address, linked to ITS OWN CHAIN'S explorer.
 *
 * The same courtesy the Solana pages extend to a player without a username: the address is still
 * a way to go and look. Deliberately NOT a profile — these chains have no profiles, and inventing
 * one that shows nothing would be worse than an honest link out.
 *
 * ⛔ IT WAS BSCSCAN, HARDCODED, on every page including the Arc ones — so an Arc host or bettor
 *    linked to a BSC address page that has never done anything. A link to the wrong chain does not
 *    fail visibly; it renders a plausible, empty, wrong answer. The explorer has been in the chain
 *    table since /arc was built; this was the last thing still holding a literal.
 *
 * ⚠️ stopPropagation, because on the list page this sits inside a card that is itself one big
 *    anchor. Without it, clicking the host would navigate to the game rather than the explorer.
 */
// The roster's names, as the launch pages show them: MacBet = asap, Betty = stall, Stringer Bet = never.
export const BOT_NAMES = { asap: 'MacBet', stall: 'Betty', never: 'Stringer Bet' };

/**
 * An address — or, when it is the coin's HOUSE BOT, 🤖 and the bot's name.
 * ⭐ SOLANA'S MARK, ported: "🤖 marks the HOUSE BOT. Without it the bot is just another name in the list — a
 *    player cannot tell they are up against an automated bot that belongs to the coin's creator and is funded
 *    by the coin's CREATOR REWARDS." Here the name comes with it, from the bot's own record.
 * `bot` is { address, bot } from /launchpad/bnb-bot, or null for a game whose coin has no bot.
 */
export function Addr({ value, label, chain = 'bsc', bot = null }) {
  if (!value) return <span style={{ color: 'var(--text-muted)' }}>—</span>;
  const isBot = !!(bot && bot.address && String(bot.address).toLowerCase() === String(value).toLowerCase());
  if (isBot && !label) {
    return (
      <span title={'House bot ' + value + ' — plays automatically, funded by this coin’s trading fees'} style={{ whiteSpace: 'nowrap' }}>
        <span style={{ marginRight: '5px' }}>🤖</span>
        <Addr value={value} chain={chain} label={BOT_NAMES[bot.bot] || 'House bot'} />
      </span>
    );
  }
  return (
    <a
      href={chainOf(chain).explorer + '/address/' + value}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => e.stopPropagation()}
      title={value}
      style={{ color: 'var(--accent)', textDecoration: 'none', fontFamily: 'monospace', position: 'relative', zIndex: 2 }}
    >{label || shortAddr(value)}</a>
  );
}

/**
 * An address you can take with you.
 *
 * ⛔ Click to copy, because reading a 42-character hex string off a screen is not a thing anyone
 * should be asked to do. Solana's game card has had this since it was built; BNB had nowhere at all
 * to copy the token address, on either page that shows one.
 *
 * ⚠️ navigator.clipboard is UNDEFINED on plain http and can reject even on https, so the prompt
 * fallback is not optional — without it the control silently does nothing.
 */
export function CopyAddr({ value, label, title, style }) {
  const [copied, setCopied] = useState(false);
  if (!value) return <span style={{ color: 'var(--text-muted)' }}>—</span>;

  const copy = () => {
    const done = () => { setCopied(true); setTimeout(() => setCopied(false), 1600); };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(value).then(done).catch(() => window.prompt(title || 'Copy the address', value));
    } else {
      window.prompt(title || 'Copy the address', value);
    }
  };

  return (
    <span
      onClick={(e) => { e.stopPropagation(); e.preventDefault(); copy(); }}
      title={title || 'Click to copy ' + value}
      style={{
        cursor: 'pointer', fontFamily: 'monospace', fontSize: '12px', userSelect: 'none',
        color: copied ? 'var(--accent)' : 'var(--text-secondary)', transition: 'color 0.15s',
        whiteSpace: 'nowrap', ...style,
      }}
    >
      {copied ? 'COPIED ✓' : (label || `${value.slice(0, 6)}…${value.slice(-4)}`) + ' \u29C9'}
    </span>
  );
}
