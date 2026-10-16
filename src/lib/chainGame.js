// ─────────────────────────────────────────────────────────────────────────────────────────────
// READ THE GAME STRAIGHT FROM THE CHAIN, so the page cannot lie when the indexer is behind.
//
// ⛔ THE BUG THIS EXISTS FOR (measured 2026-08-20). The page's timer came only from the DATABASE,
// which only the indexer writes. Stop the indexer and `timer_end` freezes; once wall-clock passes
// that frozen value the page renders GAME OVER — for a game that is very much alive on chain, with
// the player's stake still in it. During the standby-operator test the site showed [TEST] 7777 as
// ended for ~3 minutes while Betty was still betting and the standby crank was processing them.
// Stale-and-alive is honest. Stale-and-ENDED is indistinguishable from a real result.
//
// ⚠️ Cloudflare failover cannot save this: it triggers on the origin being UNREACHABLE (521-524).
// An indexer outage serves perfectly healthy 200s full of stale data.
//
// The IDL's field names are snake_case, identical to the DB columns, so the overlay needs no
// mapping — VERIFIED by decoding the live game before this was written, not assumed.
// ─────────────────────────────────────────────────────────────────────────────────────────────
import { BorshAccountsCoder } from '@coral-xyz/anchor';
import { Connection, PublicKey } from '@solana/web3.js';
import idl from '../crazy_game_v15_idl.json';   // [v15]

const RPC = process.env.NEXT_PUBLIC_RPC_URL;

let _conn = null;
let _coder = null;
function conn() { if (!_conn && RPC) _conn = new Connection(RPC, 'confirmed'); return _conn; }
function coder() { if (!_coder) _coder = new BorshAccountsCoder(idl); return _coder; }

const num = (v) => Number(String(v));

/**
 * Returns ONLY the fields the chain is authoritative for, ready to Object.assign over the API row,
 * or null if anything at all goes wrong.
 *
 * ⭐ FAILS OPEN, ALWAYS. A bad RPC must leave the page exactly as it is today, never blank it. This
 * is a correctness overlay on a working page, not a new dependency for it.
 * ⛔ Deliberately does NOT overlay money fields (pool_balance, reserved_balance, …). They are BN on
 * chain and formatted strings from the API, and silently swapping representations is how a display
 * bug gets shipped to fix a display bug. The harm here is the TIMER and the ENDED state.
 */
export async function readGameFromChain(gameId) {
  try {
    const c = conn();
    if (!c || !gameId) return null;
    const ai = await c.getAccountInfo(new PublicKey(gameId));
    if (!ai || !ai.data) return null;
    const g = coder().decode('Game', ai.data);
    return {
      timer_end: num(g.timer_end),
      last_bettor: String(g.last_bettor),
      is_active: !!g.is_active,
      is_paused: !!g.is_paused,
      jackpot_claimed: !!g.jackpot_claimed,
      active_bet_count: num(g.active_bet_count),
      // [2026-08-24] THE PENDING ROLL COUNT. There is no games column for it, so the API row
      // cannot carry it and the page had no way to know a roll was in flight. On Solana that
      // matters more than it sounds: the ORAO path can run to SALVADOR_FALLBACK_TIMEOUT (360s)
      // before the fixed rate takes over, so without this a saviour stares at an unchanged page
      // for six minutes with no indication anything is happening.
      salvation_pending_num: num(g.salvation_pending_num),
    };
  } catch {
    return null;   // page keeps whatever the API gave it
  }
}
