'use client';

import { useState, useEffect } from 'react';
import { readGameFromChain } from '@/lib/chainGame';
import { confirmSignature } from '@/lib/confirmTx';
import { gameImageSrc } from '@/lib/gameImage';
import { useVisiblePolling } from '@/lib/useVisiblePolling';
import Tooltip from '@/components/Tooltip';
import TypeBadge, { timerBadgeKind, modeBadgeKind } from '@/components/TypeBadge';
import { usePlatformStatus } from '@/hooks/usePlatformStatus';
import ShareWinButton from '@/components/ShareWinButton';
import GameChat from '@/components/GameChat';
import { useWallet, useConnection, useAnchorWallet } from '@solana/wallet-adapter-react';
import { PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY, Transaction } from '@solana/web3.js';
import { getAssociatedTokenAddress, createAssociatedTokenAccountIdempotentInstruction, createSyncNativeInstruction, createCloseAccountInstruction, createTransferCheckedInstruction, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { BN } from '@coral-xyz/anchor';
import { getProgram, getGameVaultPda, getBetPda, getEscrowPda, generateBetSeed, getTokenInfo, CONFIG_PDA, OPERATOR_TREASURY, INSANITY_BET_FEE_LAMPORTS, getHostFeeVaultPda } from '@/lib/program';
import toast from 'react-hot-toast';
import { walletBotLink } from '@/lib/walletBot';
import { useRates } from '@/lib/usd';
import { rateOf, gameRate, usdOf, usdText, usdParen } from '@/lib/usdMath';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

// [SOL games] For SOL-denominated games the on-chain token is wSOL, but players only ever touch native
// SOL. We wrap SOL -> wSOL atomically before a bet pulls from the ATA, and unwrap (close the ATA) right
// after any payout, so wSOL is never left standing in the player's wallet.
const WSOL_MINT = new PublicKey('So11111111111111111111111111111111111111112');
function wsolWrapIxs(owner, ata, lamports, tokenProgram) {
  return [
    createAssociatedTokenAccountIdempotentInstruction(owner, ata, owner, WSOL_MINT, tokenProgram),
    SystemProgram.transfer({ fromPubkey: owner, toPubkey: ata, lamports }),
    createSyncNativeInstruction(ata, tokenProgram),
  ];
}
const wsolEnsureAtaIx = (owner, ata, tokenProgram) => createAssociatedTokenAccountIdempotentInstruction(owner, ata, owner, WSOL_MINT, tokenProgram);
const wsolCloseIx = (owner, ata, tokenProgram) => createCloseAccountInstruction(ata, owner, owner, [], tokenProgram);

// The bet table's geometry, defined ONCE. The header row and the body rows are separate elements with
// no shared parent grid, so their column templates have to match by hand — and did, twice, until a
// column was added. Keeping them in one constant is the only thing that makes that safe.
const BET_COLS = '40px 1fr 100px 100px 90px 120px';
const BET_MIN_W = '630px';

function ROIBar({ current, target }) {
  const pct = Math.min((current / target) * 100, 100);
  return (
    <div style={{ marginTop: '8px' }}>
      <div style={{
        height: '4px',
        background: 'var(--border)',
        borderRadius: '2px',
        overflow: 'hidden',
      }}>
        <div style={{
          height: '100%',
          width: `${pct}%`,
          background: pct >= 100 ? 'var(--accent)' : '#00ff8866',
          transition: 'width 0.5s ease',
        }} />
      </div>
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        fontSize: '10px',
        color: 'var(--text-muted)',
        marginTop: '4px',
      }}>
        <span>{pct.toFixed(1)}%</span>
        <span>{pct >= 100 ? 'READY TO WITHDRAW' : 'ACCUMULATING'}</span>
      </div>
    </div>
  );
}

// The game detail card, lifted VERBATIM out of app/games/[gameId]/page.js so the coin page can show the
// real thing instead of a second, drifting rebuild of it. The move was deliberately pure — no logic was
// touched — because this component places bets, withdraws and claims jackpots, and a mechanical risk is
// one you can eyeball while a logical one hides.
//
// It only ever needed ONE input. Everything (game, bets, salvations, usernames, token info, host fees)
// derives from `gameId`, and the wallet arrives through hooks that work anywhere under the app providers
// — so the route param became a prop and nothing else had to change. `gameId` accepts either a game
// number or the game PDA; the backend resolves both, which is what lets the coin page pass `game.id`.
//
// Renders CONTENT ONLY — no Navbar, no <main>. Whoever mounts it owns the page chrome.
// `chat` is OPT-IN and defaults OFF on purpose. This component renders BOTH the game page and
// the coin page, and the coin page must stay chatless: the chat guardrail only lets PLAYERS of
// this game post, and the coin page needs a different one that does not exist yet (user's call).
// So the game page passes chat; the coin page does not.
export default function GameDetail({ gameId, embedded = false, chat = false }) {
  const [game, setGame] = useState(null);
  const [bets, setBets] = useState([]);
  const [walletFilter, setWalletFilter] = useState('');
  // "MY BETS ONLY" — drives the SAME filter path as the text box below rather than adding a second
  // filtering concept. On the coin page this is the answer to "where do I stand in this game?".
  const [heroOnly, setHeroOnly] = useState(false);
  const [roiCollapsed, setRoiCollapsed] = useState(true);
  const [middleCollapsed, setMiddleCollapsed] = useState(true);
  const [loading, setLoading] = useState(true);
  // [img] Mirror the games-list card: if the token logo URL fails to load, fall back to the letter badge.
  // Without an onError the detail page just rendered a broken image box and the placeholder never appeared.
  const [imgFailed, setImgFailed] = useState(false);
  const [timeLeft, setTimeLeft] = useState(0);
  const { connected, publicKey, wallet } = useWallet();
  const { connection } = useConnection();
  const { paused: platformPaused } = usePlatformStatus();
  const anchorWallet = useAnchorWallet();
  const [betAmount, setBetAmount] = useState('');
  const [betLoading, setBetLoading] = useState(false);
  const [playerUsernames, setPlayerUsernames] = useState({});
  const [middleVisible, setMiddleVisible] = useState(50);
  const [infoTab, setInfoTab] = useState('INFO');
  const [salvations, setSalvations] = useState([]);
  const [claimedJackpot, setClaimedJackpot] = useState(null);
  const [tokenInfo, setTokenInfo] = useState(null);
  const rates = useRates();
  // [host fee] For a SOL game, the host's 1% fee accrues in a dedicated on-chain wSOL vault; the host
  // collects it (unwraps to SOL) from this page. { vault, amount } once loaded, null otherwise.
  const [hostFeesAccrued, setHostFeesAccrued] = useState(null);
  // [v10] The game's token, resolved on-chain from its mint (decimals / token program / symbol).
  // Any admin-onboarded mint works here with zero hardcoding.
  const isWsolGame = !!(tokenInfo && tokenInfo.mint.equals(WSOL_MINT));
  const isHost = !!(publicKey && game && publicKey.toString() === game.host);
  const DEC = tokenInfo ? 10 ** tokenInfo.decimals : 1_000_000;
  const SYM = isWsolGame ? 'SOL' : (tokenInfo?.symbol ?? '');  // [SOL games] always show "SOL", never "wSOL"
  // [SOL games] SOL is 9-decimal and holds meaningful sub-0.01 values (a 0.005 min bet, a 0.0048 pool
  // slice), so a fixed 2 decimals collapses them all to 0.00/0.01 and makes the whole card look broken.
  // Show more precision for wSOL (extra for values under 1); USDC/GRID keep the familiar 2dp — unchanged.
  const money = (n) => {
    const v = Number(n);
    const maxFrac = isWsolGame ? (Math.abs(v) > 0 && Math.abs(v) < 1 ? 5 : 3) : 2;
    return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: Math.max(2, maxFrac) });
  };

  // [host fee] Load the host's accrued fees. Host-only, since the collect action is host-only.
  // [2026-08-24] WAS also gated on isWsolGame, on the belief that non-SOL games accrue host fees straight
  // into the host's normal token wallet. That is FALSE under v14: fund_game sets game.host_vault to the
  // host_fee PDA unconditionally, for every game and every token (lib.rs, 'host_vault now points at the
  // program-owned host-fee PDA'). The gate hid this UI on 13 of the 14 games that had accrued anything --
  // THE BENJAMIN sat on 2.06 USDC its host could not reach from the app. Scan + numbers: 2026-08-24.
  useEffect(() => {
    if (!isHost || !game?.id) { setHostFeesAccrued(null); return; }
    let cancelled = false;
    (async () => {
      try {
        // [v14] host-fee vault is a program PDA (host = token authority), derivable from the game PDA alone —
        // no on-chain game fetch needed, and it still resolves after the game account is closed.
        const hv = getHostFeeVaultPda(new PublicKey(game.id));
        let amt = 0;
        try { const bal = await connection.getTokenAccountBalance(hv); amt = parseInt(bal.value.amount); } catch { amt = 0; }
        if (!cancelled) setHostFeesAccrued({ vault: hv.toString(), amount: amt });
      } catch (e) { if (!cancelled) setHostFeesAccrued(null); }
    })();
    return () => { cancelled = true; };
  }, [isHost, game?.id, game?.pool_balance, connection]);
  // Interval unchanged (the countdown still needs fresh state on an active game) but gated on tab
  // visibility, so a page left open in a background tab costs nothing and refreshes on focus.
  useVisiblePolling(fetchGame, 10_000, [gameId]);

  useEffect(() => {
    if (!game?.token_mint || !connection) return;
    let cancelled = false;
    getTokenInfo(connection, game.token_mint)
      .then(ti => { if (!cancelled) setTokenInfo(ti); })
      .catch(e => console.error('token info load failed', e));
    return () => { cancelled = true; };
  }, [game?.token_mint, connection]);

  useEffect(() => {
    if (!game) return;
    const interval = setInterval(() => {
      setTimeLeft((game.is_active && !game.is_paused) ? Math.max(0, game.timer_end - Math.floor(Date.now() / 1000)) : 0);
    }, 1000);
    return () => clearInterval(interval);
  }, [game]);

  async function fetchGame() {
    try {
      const res = await fetch(`${API_URL}/api/games/${gameId}`);
      const data = await res.json().catch(() => null);
      // A just-created game isn't indexed for a beat, so the backend 404s. Its error body ({error:'...'}) is
      // TRUTHY, so setting it as `game` sailed straight past the `if (!game)` guard below and crashed the
      // render on undefined fields — which is why the page needed a manual reload. Bail out instead; the 10s
      // poll self-heals the moment the indexer writes the game.
      if (!res.ok || !data || !data.id) return;
      // CHAIN OVERLAY. The database only moves when the indexer does; the chain is always right.
      // Applied BEFORE setGame so everything downstream - the countdown, the GAME OVER branch and
      // the jackpot-claim gate - sees the true timer. Without this, an indexer outage freezes
      // timer_end and the page eventually renders GAME OVER for a game that is still running with
      // the player's stake in it. Measured on [TEST] 7777, 2026-08-20: ~3 minutes of false ENDED.
      // Returns null on any failure, so a bad RPC leaves the page exactly as the API rendered it.
      const chain = await readGameFromChain(gameId);
      if (chain) Object.assign(data, chain);
      setGame(data);
      setBets(data.bets || []);
      // Fetch events: salvations (Salvador games) + the actual jackpot amount (claimed games).
      if (data.salvador_mode > 0 || data.jackpot_claimed) {
        try {
          // ⚠️ type=Salvation, and that matters. This used to pull the last 100 events of EVERY
          // kind and filter here, so in a busy game bets filled the window and the card showed only
          // a handful of salvations — it looked like an intentional "last 10" and was not.
          const evRes = await fetch(`${API_URL}/api/games/${data.id}/events?type=Salvation&limit=300`);
          const evData = await evRes.json();
          const evs = evData.events || [];
          setSalvations(evs.filter(e => e.event_type === 'Salvation').map(e => {
            const d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
            return { ...d, created_at: e.created_at };
          }));
          // ⚠️ THE CLAIMED JACKPOT IS NOT READ FROM THE EVENT ANY MORE. Its amount was written as
          // HEX up to game 16 and as DECIMAL from game 17 on, and a decimal string of digits is
          // itself valid hex — so parsing as hex never threw, it just returned ~68x the real figure
          // and told a live winner he had made 346 SOL instead of 5.09. The two formats cannot be
          // told apart by inspection, so sniffing would be a guess; games.final_jackpot is correct
          // for every claimed game and is already on this payload.
          if (data.final_jackpot != null) setClaimedJackpot(Number(data.final_jackpot));
        } catch (e) { console.error('Failed to fetch events:', e); }
      }
      // Fetch usernames for all players
const wallets = [...new Set((data.bets || []).map(b => b.player))];
if (wallets.length > 0) {
  const uRes = await fetch(`${API_URL}/api/users/batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ wallets }),
  });
  const uData = await uRes.json();
  setPlayerUsernames(uData);
}
      setTimeLeft((data.is_active && !data.is_paused) ? Math.max(0, data.timer_end - Math.floor(Date.now() / 1000)) : 0)
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }

  function formatTime(secs) {
    if (secs <= 0) return 'EXPIRED';
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    return `${h > 0 ? h + 'h ' : ''}${m}m ${s}s`;
  }

  function formatAmount(amount) {
    return money(parseInt(amount) / DEC);
  }

  // WHEN a bet landed. In a last-bettor-wins game the PACE is half the story — three bets in the last
  // minute reads completely differently from three spread over an hour — and the table had no way to
  // show it. Relative while it is still current, absolute once it is history, because "19d ago" is
  // useless for reading an old game and "01:33" is useless for reading a live one.
  function fmtWhen(iso) {
    if (!iso) return '—';
    const t = new Date(iso).getTime();
    if (!Number.isFinite(t)) return '—';
    const s = Math.floor((Date.now() - t) / 1000);
    if (s < 0) return 'just now';
    if (s < 10) return 'just now';
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) {
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      return m ? `${h}h ${m}m ago` : `${h}h ago`;
    }
    return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  }
  // The exact moment, for the hover title — the relative form is for scanning, not for records.
  const fullWhen = (iso) => iso ? new Date(iso).toLocaleString() : '';

  function shortAddress(addr) {
    return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
  }

  // Embedded, this is one card among several — an 80px-tall void reads as a broken page, so it stays tight.
  const pad = embedded ? '40px' : '80px';

  if (loading) return (
    <div style={{ textAlign: 'center', padding: pad, color: 'var(--text-secondary)' }}>
      LOADING...
    </div>
  );

  if (!game) return (
    <div style={{ textAlign: 'center', padding: pad, color: 'var(--text-secondary)' }}>
      GAME NOT FOUND
      <div style={{ fontSize: '12px', marginTop: '12px', opacity: 0.7 }}>
        If you just created it, it may still be indexing — this page refreshes itself.
      </div>
    </div>
  );

  const liveJackpot = Math.max(0, (parseInt(game.pool_balance) - parseInt(game.reserved_balance)) / DEC);
  const jackpot = (game.jackpot_claimed && claimedJackpot != null) ? claimedJackpot / DEC : liveJackpot;
  // ⭐ DOLLARS BESIDE THE COINS. The game's own figures use the price while it runs, then the price when it ended; what is
  //    still waiting to be collected is worth what the coin is worth NOW. null = no price, and nothing is drawn.
  const gameUsd = gameRate(rates, { chain: 'solana', token: game.token_mint, id: game.game_number, over: Number(game.timer_end) <= Date.now() / 1000, end: game.timer_end });
  const nowUsd = rateOf(rates, 'solana', game.token_mint);
  const usd = (units) => usdOf(gameUsd, units, tokenInfo?.decimals);
  const usdNow = (units) => usdOf(nowUsd, units, tokenInfo?.decimals);

  // Ship the diagnostics we already collect to the server instead of only console.error.
  // WHY: on 2026-08-30 bets failed and the ONLY record of why lived in the user's browser
  // console - server logs were clean, nginx logged 200 (a JSON-RPC error IS an HTTP 200),
  // nothing reached the chain and nothing escrowed. We could eliminate causes but never find
  // one. Fire-and-forget and fully swallowed: reporting must never add a failure mode to betting.
  // ⛔ A USER CANCELLING IS NOT AN ERROR. It arrives as WalletSignTransactionError with
  // {"error":{"code":"-1","description":"User rejected"}} — no message field to match on, so it
  // sailed past the friendly-error mapping and into the sink. That matters because this table is
  // the signal for real send failures and the canary pages on it: on 2026-09-01 a plain wallet
  // cancellation sat in there looking exactly like an incident.
  // ⚠️ Match on the RAW payload, not e.message — the reason is nested and the message is just the
  // adapter's class name.
  function userRejected(e) {
    const blob = (() => {
      try { return (JSON.stringify(e) + ' ' + String((e && e.message) || '')).toLowerCase(); }
      catch { return String((e && e.message) || '').toLowerCase(); }
    })();
    return blob.includes('user rejected')
        || blob.includes('user denied')
        || blob.includes('request rejected')
        || blob.includes('transaction cancelled');
  }

  function reportError(kind, e) {
    if (userRejected(e)) return;   // they changed their mind; nothing failed
    try {
      const safe = (fn) => { try { return fn(); } catch { return null; } };
      fetch(API_URL + '/api/client-error', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        keepalive: true,
        body: JSON.stringify({
          kind,
          game_number: safe(() => game && game.game_number) || null,
          wallet: safe(() => publicKey && publicKey.toString()) || null,
          message: String((e && e.message) || e || '').slice(0, 2000),
          detail: {
            name: safe(() => e && e.name),
            code: safe(() => e && e.code),
            logs: safe(() => (e && (e.logs || e.transactionLogs)) || null),
            keys: safe(() => Object.keys(e || {})),
            raw: safe(() => JSON.stringify(e)) || String(e),
            wallet_name: safe(() => wallet && wallet.adapter && wallet.adapter.name),
            path: safe(() => window.location.pathname),
            ua: safe(() => navigator.userAgent),
          },
        }),
      }).catch(() => {});
    } catch { /* reporting is best-effort, never rethrow */ }
  }

  function parseError(e) {
  const str = JSON.stringify(e) || '';
  const msg = (e.message || e.transactionMessage || e.toString() || str).toLowerCase();
  
  if (msg.includes('insufficient funds') || msg.includes('0x1'))
    return 'Insufficient funds in your wallet';
  if (msg.includes('gamenotactive') || msg.includes('custom program error: 0x1f88'))
    return 'This game is no longer active';
  if (msg.includes('bettosmall') || msg.includes('custom program error: 0x1f89'))
    return 'Bet is below the minimum';
  if (msg.includes('timerexpired') || msg.includes('custom program error: 0x1f8a'))
    return 'Timer has expired';
  if (msg.includes('notlastbettor') || msg.includes('custom program error: 0x1f90'))
    return 'Only the last bettor can claim the jackpot';
  if (msg.includes('jackpotalreadyclaimed') || msg.includes('custom program error: 0x1f91'))
    return 'Jackpot already claimed';
  if (msg.includes('jackpotdelaynotmet') || msg.includes('custom program error: 0x1f92'))
    return 'Jackpot not claimable yet — wait 5 minutes after timer expires';
  if (msg.includes('user rejected') || msg.includes('rejected the request'))
    return 'Transaction cancelled';
  return 'Transaction failed — please try again';
}

  // [v10] Build, sign, send, then HTTP-POLL confirm. The frontend RPC proxy has NO WebSocket, so
  // anchor's .rpc() confirmation false-fails even when the tx lands (the "transaction failed" toast
  // on a bet/withdraw/claim that actually succeeded). Poll getSignatureStatuses instead — same
  // pattern the create page and indexer use.
  async function sendAndConfirmIxs(ixs) {
    const tx = new Transaction();
    ixs.forEach(ix => tx.add(ix));
    tx.feePayer = publicKey;
    // Keep lastValidBlockHeight — it is what actually bounds this transaction's life.
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
    tx.recentBlockhash = blockhash;
    const signed = await anchorWallet.signTransaction(tx);
    const sig = await connection.sendRawTransaction(signed.serialize(), { skipPreflight: true, maxRetries: 5 });
    const tid = toast.loading('Confirming on-chain…');
    try {
      return await confirmSignature(connection, sig, { lastValidBlockHeight, label: 'Transaction' });
    } finally {
      toast.dismiss(tid);
    }
  }

  async function handlePlaceBet() {
    if (!connected || !publicKey || !anchorWallet) return toast.error('Connect wallet first');
    if (!tokenInfo) return toast.error('Loading token info, try again in a moment');
    if (!betAmount || parseFloat(betAmount.replace(',', '.')) <= 0) return toast.error('Enter a bet amount');
    const minBet = parseInt(game.min_bet) / DEC;
    if (parseFloat(betAmount.replace(',', '.')) < minBet) return toast.error(`Minimum bet is ${money(minBet)} ${SYM}`);

    const isWsol = tokenInfo.mint.equals(WSOL_MINT);
    const amountLamports = Math.round(parseFloat(betAmount.replace(',', '.')) * DEC);

    // Pre-validate balance
    try {
      if (isWsol) {
        // [SOL games] player bets native SOL (wrapped in the same tx); need bet + ~0.005 for rent/fees.
        const sol = await connection.getBalance(publicKey);
        if (sol < amountLamports + 5_000_000) return toast.error('Insufficient SOL (bet amount + ~0.005 for fees)');
      } else {
        const playerTokenAccount = await getAssociatedTokenAddress(tokenInfo.mint, publicKey, false, tokenInfo.tokenProgram);
        const balance = await connection.getTokenAccountBalance(playerTokenAccount);
        if (parseInt(balance.value.amount) < amountLamports) return toast.error('Insufficient funds in your wallet');
      }
    } catch {
      // Token account doesn't exist yet — will fail on-chain anyway (non-wSOL path)
    }

    setBetLoading(true);
    try {
      const program = getProgram(anchorWallet, connection);
      const gamePda = new PublicKey(game.id);
      const playerTokenAccount = await getAssociatedTokenAddress(tokenInfo.mint, publicKey, false, tokenInfo.tokenProgram);
      const amount = new BN(amountLamports);
      const betSeed = generateBetSeed();
      const betPda = getBetPda(gamePda, betSeed);
      const escrowPda = getEscrowPda(gamePda, betSeed);
      const betIx = await program.methods
        .placeBet(amount, new BN(betSeed.toString()))
        .accounts({
          game: gamePda,
          bet: betPda,
          escrow: escrowPda,
          player: publicKey,
          tokenMint: tokenInfo.mint,
          playerTokenAccount,
          config: CONFIG_PDA,
          tokenProgram: tokenInfo.tokenProgram,
          systemProgram: SystemProgram.programId,
          rent: SYSVAR_RENT_PUBKEY,
        })
        .instruction();
      const ixs = [];
      // [SOL games] wrap the bet amount of native SOL into the wSOL ATA before place_bet pulls from it.
      if (isWsol) ixs.push(...wsolWrapIxs(publicKey, playerTokenAccount, amountLamports, tokenInfo.tokenProgram));
      // [Insanity economics] Insanity (mode 3) bets pay a small SOL fee to fund the ORAO VRF this game uses.
      if (game.salvador_mode === 3) {
        ixs.push(SystemProgram.transfer({ fromPubkey: publicKey, toPubkey: OPERATOR_TREASURY, lamports: INSANITY_BET_FEE_LAMPORTS }));
      }
      ixs.push(betIx);
      // [SOL games] close the now-empty wSOL ATA -> its rent comes back to the player as native SOL.
      if (isWsol) ixs.push(wsolCloseIx(publicKey, playerTokenAccount, tokenInfo.tokenProgram));
      await sendAndConfirmIxs(ixs);
      toast.success('Bet submitted! Processing...');
      // Refresh after delay to pick up processed bet
      setTimeout(fetchGame, 3000);
      setTimeout(fetchGame, 6000);
      setTimeout(fetchGame, 10000);
      // Register referral on first bet
      const refCode = localStorage.getItem('referral_code');
      if (refCode) {
        try {
          await fetch(`${API_URL}/api/users/referral`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ wallet: publicKey.toString(), ref_code: refCode }),
          });
          localStorage.removeItem('referral_code');
        } catch (e) {
          console.error('Referral registration failed:', e);
        }
      }
      fetchGame();
    } catch (e) {
      console.error('FULL ERROR:', JSON.stringify(e, null, 2));
      console.error('TRANSACTION LOGS:', e?.transactionLogs);
      console.error('ERROR TYPE:', typeof e);
      console.error('ERROR KEYS:', Object.keys(e || {}));
      console.error('ERROR STRING:', String(e));
      console.error('ERROR MESSAGE:', e?.message);
      console.error('ERROR LOGS:', e?.logs);
  reportError('bet', e);
  toast.error(parseError(e));
} finally {
      setBetLoading(false);
    }
  }
async function handleWithdraw(bet) {
  if (!connected || !publicKey || !anchorWallet) return toast.error('Connect wallet first')
  if (!tokenInfo) return toast.error('Loading token info, try again in a moment');

  setBetLoading(true);
  try {
    const program = getProgram(anchorWallet, connection);
    const gamePda = new PublicKey(game.id);
    const gameVaultPda = getGameVaultPda(gamePda);
    const betPda = getBetPda(gamePda, bet.bet_seed);
    const playerTokenAccount = await getAssociatedTokenAddress(tokenInfo.mint, publicKey, false, tokenInfo.tokenProgram);
    const withdrawIx = await program.methods
      .withdraw()
      .accounts({
        game: gamePda,
        bet: betPda,
        player: publicKey,
        playerTokenAccount,
        gameVault: gameVaultPda,
        tokenMint: tokenInfo.mint,
        tokenProgram: tokenInfo.tokenProgram,
      })
      .instruction();
    // [SOL games] wSOL games: ensure the wSOL ATA exists before the payout, then unwrap (close) it after.
    const isWsol = tokenInfo.mint.equals(WSOL_MINT);
    const ixs = [];
    if (isWsol) ixs.push(wsolEnsureAtaIx(publicKey, playerTokenAccount, tokenInfo.tokenProgram));
    ixs.push(withdrawIx);
    // [bet-close] NON-SALVADOR games only: close the bet in the SAME tx so the player gets their ~0.0024 SOL of
    // account rent back immediately, at zero operator cost. close_bet's constraint short-circuits on
    // `bet.withdrawn`, which the withdraw ix above sets earlier in this very tx. NOT for Salvador games — the
    // game is still active here, and a player can still be owed a bounty that pay_bounty settles by pointing at
    // their (non-pending) bet account; deleting it would make that bounty unpayable. Salvador bets get their
    // rent back from the post-game close sweep instead, where the game is over and pay_bounty can't run.
    if (game.salvador_mode === 0) {
      const closeIx = await program.methods
        .closeBet()
        .accounts({ game: gamePda, bet: betPda, recipient: publicKey, caller: publicKey })
        .instruction();
      ixs.push(closeIx);
    }
    if (isWsol) ixs.push(wsolCloseIx(publicKey, playerTokenAccount, tokenInfo.tokenProgram));
    await sendAndConfirmIxs(ixs);

    toast.success(game.salvador_mode === 0 ? 'Withdrawn — rent refunded! ✓' : 'Withdrawn! ✓');
    fetchGame();
  } catch (e) {
  console.error(e);
  reportError('withdraw', e);
  toast.error(parseError(e));
} finally {
    setBetLoading(false);
  }
}

  // [v11] Claim a reserved salvador bounty on this bet (pay_bounty now reserves it instead of paying out).
  async function handleClaimBounty(bet) {
    if (!connected || !publicKey || !anchorWallet) return toast.error('Connect wallet first');
    if (!tokenInfo) return toast.error('Loading token info, try again in a moment');
    setBetLoading(true);
    try {
      const program = getProgram(anchorWallet, connection);
      const gamePda = new PublicKey(game.id);
      const gameVaultPda = getGameVaultPda(gamePda);
      const betPda = getBetPda(gamePda, bet.bet_seed);
      const playerTokenAccount = await getAssociatedTokenAddress(tokenInfo.mint, publicKey, false, tokenInfo.tokenProgram);
      const claimIx = await program.methods
        .claimBounty()
        .accounts({
          game: gamePda,
          bet: betPda,
          player: publicKey,
          playerTokenAccount,
          gameVault: gameVaultPda,
          tokenMint: tokenInfo.mint,
          tokenProgram: tokenInfo.tokenProgram,
        })
        .instruction();
      const isWsol = tokenInfo.mint.equals(WSOL_MINT);
      const ixs = [];
      if (isWsol) ixs.push(wsolEnsureAtaIx(publicKey, playerTokenAccount, tokenInfo.tokenProgram));
      ixs.push(claimIx);
      if (isWsol) ixs.push(wsolCloseIx(publicKey, playerTokenAccount, tokenInfo.tokenProgram));
      await sendAndConfirmIxs(ixs);
      toast.success('Bounty claimed! 🎉');
      fetchGame();
    } catch (e) {
      console.error(e);
      reportError('claim', e);
      toast.error(parseError(e));
    } finally {
      setBetLoading(false);
    }
  }

  async function handleClaimJackpot() {
    if (!connected || !publicKey || !anchorWallet) return toast.error('Connect wallet first')
    if (!tokenInfo) return toast.error('Loading token info, try again in a moment');

    setBetLoading(true);
    try {
      const program = getProgram(anchorWallet, connection);
      const gamePda = new PublicKey(game.id);
      const gameVaultPda = getGameVaultPda(gamePda);
      const claimantTokenAccount = await getAssociatedTokenAddress(tokenInfo.mint, publicKey, false, tokenInfo.tokenProgram);

      const [burnVaultPda] = PublicKey.findProgramAddressSync(
        [Buffer.from('burn_vault'), tokenInfo.mint.toBuffer()],
        program.programId
      );
      const claimIx = await program.methods
        .claimJackpot()
        .accounts({
          game: gamePda,
          claimant: publicKey,
          claimantTokenAccount,
          gameVault: gameVaultPda,
          config: CONFIG_PDA,
          burnVault: burnVaultPda,
          tokenMint: tokenInfo.mint,
          tokenProgram: tokenInfo.tokenProgram,
          systemProgram: SystemProgram.programId,
          rent: SYSVAR_RENT_PUBKEY,
        })
        .instruction();
      const isWsol = tokenInfo.mint.equals(WSOL_MINT);
      const ixs = [];
      if (isWsol) ixs.push(wsolEnsureAtaIx(publicKey, claimantTokenAccount, tokenInfo.tokenProgram));
      ixs.push(claimIx);
      if (isWsol) ixs.push(wsolCloseIx(publicKey, claimantTokenAccount, tokenInfo.tokenProgram));
      await sendAndConfirmIxs(ixs);

      toast.success('Jackpot claimed! 🎉');
      fetchGame();
    } catch (e) {
  console.error(e);
  reportError('claim', e);
  toast.error(parseError(e));
}
     finally {
      setBetLoading(false);
    }
  }

  // [host fee] Collect the host's accrued fees, for ANY game token. host_vault is the host_fee PDA whose
  // token authority is the host, so the host signs the transfer out directly -- no on-chain instruction,
  // and it works while the game is LIVE, after it ends, and after the game account is closed.
  // SOL games additionally close the destination ATA, because for wSOL closing IS the unwrap to native SOL.
  async function handleCollectHostFees() {
    if (!connected || !publicKey || !anchorWallet) return toast.error('Connect wallet first');
    if (!tokenInfo) return toast.error('Loading token info, try again in a moment');
    setBetLoading(true);
    try {
      const gamePda = new PublicKey(game.id);
      // [v14] host_fee_vault is a program PDA whose token authority is the host, so the host signs the transfer
      // out directly (no on-chain claim instruction). Derive it from the game PDA — works even post-close.
      const hostVault = getHostFeeVaultPda(gamePda);
      let accrued = 0;
      try { const bal = await connection.getTokenAccountBalance(hostVault); accrued = parseInt(bal.value.amount); } catch { accrued = 0; }
      if (!accrued) { toast('No host fees to collect yet'); return; }
      // NEVER close hostVault itself. process_bet pays the host only while host_vault still has lamports;
      // if the account is gone it folds the fee into the pool instead, so closing the vault silently
      // redirects every FUTURE host fee of this game into the jackpot. Only the destination ATA is ever
      // closed, and only for wSOL, where closing IS the unwrap to native SOL.
      const isWsol = tokenInfo.mint.equals(WSOL_MINT);
      const prog = tokenInfo.tokenProgram;
      const dest = await getAssociatedTokenAddress(tokenInfo.mint, publicKey, false, prog);
      const ixs = [
        createAssociatedTokenAccountIdempotentInstruction(publicKey, dest, publicKey, tokenInfo.mint, prog),
        createTransferCheckedInstruction(hostVault, tokenInfo.mint, dest, publicKey, accrued, tokenInfo.decimals, [], prog),
      ];
      if (isWsol) ixs.push(createCloseAccountInstruction(dest, publicKey, publicKey, [], prog));
      await sendAndConfirmIxs(ixs);
      toast.success(`Collected ${formatAmount(accrued)} ${SYM} in host fees ✓`);
      setHostFeesAccrued({ vault: hostVault.toString(), amount: 0 });
      fetchGame();
    } catch (e) {
      console.error(e);
      reportError('other', e);
      toast.error(parseError(e));
    } finally {
      setBetLoading(false);
    }
  }

  // [bounty] Claim every reserved salvation bounty the connected wallet is owed on this game. Usually one,
  // but a wallet can hold several — each is its own bet-scoped claim tx, run sequentially.
  async function handleClaimAllBounties() {
    const mine = bets.filter(b => b.player === publicKey?.toString() && parseInt(b.bounty_owed || 0) > 0);
    for (const b of mine) {
      await handleClaimBounty(b);
    }
  }

    return (
    <>
        <div style={{ marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '20px' }}>
          <div style={{ width: '88px', height: '88px', borderRadius: '16px', overflow: 'hidden', background: 'var(--bg)', border: '1px solid var(--border)', flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            {gameImageSrc(game, tokenInfo, API_URL) && !imgFailed
              ? <img src={gameImageSrc(game, tokenInfo, API_URL)} alt="" onError={() => setImgFailed(true)} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              : <span style={{ color: 'var(--accent)', fontFamily: 'var(--font-display)', fontSize: '28px' }}>{(SYM || game.name || '?').slice(0, 3).toUpperCase()}</span>}
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '16px', flexWrap: 'wrap', minWidth: 0 }}>
  <span style={{
    fontFamily: 'var(--font-display)',
    fontSize: '48px',
    color: 'var(--text-primary)',
  }}>
    {game.name}
  </span>
  {game.is_paused && (
    <div style={{
      background: '#ff333322',
      border: '1px solid var(--accent-red)',
      borderRadius: '6px',
      padding: '12px 20px',
      color: 'var(--accent-red)',
      fontFamily: 'var(--font-display)',
      fontSize: '16px',
      letterSpacing: '0.05em',
      marginTop: '16px',
      textAlign: 'center',
    }}>
      ⚠ THIS GAME IS TEMPORARILY PAUSED DUE TO TECHNICAL ISSUES
    </div>
  )}
  <span style={{
    fontFamily: 'var(--font-display)',
    fontSize: '24px',
    color: 'var(--text-muted)',
  }}>
    #{String(game.game_number).padStart(4, '0')}
  </span>
  <TypeBadge kind={timerBadgeKind(game)} size={26} />
  <TypeBadge kind={modeBadgeKind(game)} size={26} />
  </div>
</div>
        <div className="grid-3-stack" style={{
          gap: '1px',
          background: 'var(--border)',
          border: '1px solid var(--border)',
          marginBottom: '24px',
        }}>
          <div style={{ background: 'var(--bg-card)', padding: '20px', textAlign: 'center' }}>
            <div style={{
              fontFamily: 'var(--font-display)',
              fontSize: '36px',
              color: game.is_paused ? 'var(--text-muted)' : timeLeft < 60 ? 'var(--accent-red)' : 'var(--accent)',
              marginBottom: '4px',
            }}>
              {game.is_paused ? 'PAUSED' : formatTime(timeLeft)}
            </div>
            <div style={{ fontSize: '11px', color: 'var(--text-muted)', letterSpacing: '0.1em' }}>
              {game.is_paused ? 'GAME PAUSED BY ADMIN' : 'TIME REMAINING'}
            </div>
          </div>

          <div style={{ background: 'var(--bg-card)', padding: '20px', textAlign: 'center' }}>
            <div style={{ marginBottom: '4px', display: 'flex', alignItems: 'baseline', justifyContent: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <span style={{ fontFamily: 'var(--font-display)', fontSize: '36px', color: 'var(--text-primary)' }}>{money(jackpot)}</span>
              {SYM && <span style={{ fontFamily: 'var(--font-display)', fontSize: '20px', color: 'var(--text-secondary)' }}>{SYM}</span>}
            </div>
            {usd(jackpot * DEC) ? <div style={{ fontSize: '14px', color: 'var(--text-secondary)', marginBottom: '4px' }}>{usd(jackpot * DEC)}</div> : null}
            <div style={{ fontSize: '11px', color: 'var(--text-muted)', letterSpacing: '0.1em' }}>
              JACKPOT
            </div>
          </div>

          <div style={{ background: 'var(--bg-card)', padding: '20px', textAlign: 'center' }}>
            <div style={{
              fontFamily: 'var(--font-display)',
              fontSize: '36px',
              color: 'var(--text-primary)',
              marginBottom: '4px',
            }}>
              {bets.length}
            </div>
            <div style={{ fontSize: '11px', color: 'var(--text-muted)', letterSpacing: '0.1em' }}>
              BETS PLACED
            </div>
          </div>
        </div>

        <div className="grid-content-sidebar" style={{ gap: '24px' }}>

          <div style={{ border: '1px solid var(--border)', background: 'var(--bg-card)' }}>
            <div style={{
              padding: '20px 24px',
              borderBottom: '1px solid var(--border)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}>
{game.salvador_mode > 0 ? (
                <div style={{ display: 'flex', gap: '0' }}>
                  {['BETS', 'SALVATIONS'].map(t => (
                    <div key={t} onClick={() => setInfoTab(t)} style={{
                      padding: '4px 16px',
                      cursor: 'pointer',
                      fontSize: '18px',
                      fontFamily: 'var(--font-display)',
                      color: infoTab === t ? 'var(--text-primary)' : 'var(--text-muted)',
                      borderBottom: infoTab === t ? '2px solid var(--accent)' : '2px solid transparent',
                      transition: 'all 0.15s',
                    }}>{t}</div>
                  ))}
                </div>
              ) : (
                <h2 style={{ fontSize: '24px' }}>BET HISTORY</h2>
              )}
              
                <a href={`https://solscan.io/account/${game.id}`}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  fontSize: '11px',
                  color: 'var(--accent)',
                  textDecoration: 'none',
                  letterSpacing: '0.08em',
                }}
              >
                VIEW ON SOLSCAN
              </a>
            </div>
            {infoTab === 'SALVATIONS' ? (
              <div className="scroll-x">
                {/* A roll is in flight. Shown only for Insanity, because it is the only mode
                    with an oracle to wait on — the fixed and progressive rates are known at
                    the moment of the save and never pend. */}
                {game.salvador_mode === 3 && Number(game.salvation_pending_num || 0) > 0 ? (
                  <div style={{
                    padding: '12px 24px',
                    borderBottom: '1px solid var(--border)',
                    fontSize: '12px',
                    color: 'var(--accent)',
                    letterSpacing: '0.06em',
                  }}>
                    {String(game.salvation_pending_num)} SAVE{Number(game.salvation_pending_num) === 1 ? null : String.fromCharCode(83)} AWAITING THE ROLL
                    <span style={{ color: 'var(--text-muted)', letterSpacing: 'normal', marginLeft: '8px' }}>
                      the tier is being drawn on chain; it lands here when the oracle answers.
                    </span>
                  </div>
                ) : null}
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: '40px 1fr 60px 70px 90px',
                  minWidth: '460px',
                  padding: '12px 24px',
                  borderBottom: '1px solid var(--border)',
                  fontSize: '11px',
                  color: 'var(--text-muted)',
                  letterSpacing: '0.08em',
                }}>
                  <span>#</span>
                  <span>PLAYER</span>
                  <span style={{ display: 'inline-flex', alignItems: 'center' }}>SAVE #<Tooltip>Running count of saves by this player up through this row. The 1st time this player saved someone shows 1, 2nd time shows 2, etc.</Tooltip></span>
                  <span style={{ display: 'inline-flex', alignItems: 'center' }}>BOUNTY %<Tooltip>{game.salvador_mode === 3
                    ? 'What % of the unreserved pool this save paid out. Insanity draws one of five tiers: 0.2% (50% chance), 0.5% (30%), 1.5% (15%), 10% (4.9%), 50% (0.1%). Same table as the FAQ.'
                    : 'What % of the unreserved pool this salvation paid out. In Fixed mode this is constant; in Progressive mode it grows with each save.'}</Tooltip></span>
                  <span style={{ textAlign: 'right', display: 'inline-flex', alignItems: 'center', justifyContent: 'flex-end' }}>REWARD<Tooltip>Total earned from saves in this game.</Tooltip></span>
                </div>
                {salvations.length === 0 ? (
                  <div style={{ color: 'var(--text-muted)', fontSize: '13px', padding: '20px 24px', textAlign: 'center' }}>No salvations yet</div>
                ) : (
                  salvations.map((s, i) => {
                    const username = playerUsernames[s.recipient];
                    // ⚠️ COUNT TOWARD THE OLD END, NOT FROM THE TOP. The events API returns
                    // `ORDER BY created_at DESC`, so index 0 is the NEWEST salvation. The old
                    // `slice(0, i + 1)` counted downward from the newest, which numbered a player's
                    // most recent save #1 and their first save highest — exactly backwards from what
                    // the column tooltip promises ("the 1st time this player saved someone shows 1").
                    // `slice(i)` is this row plus everything older, i.e. the real running count.
                    // (The old ternary's condition was already using `j >= i`, the right direction,
                    // and could never be false — someone half-fixed this and it kept the wrong half.)
                    const playerSalvCount = salvations.slice(i).filter(x => x.recipient === s.recipient).length;
                    return (
                      <div key={i} style={{
                        display: 'grid',
                        gridTemplateColumns: '40px 1fr 60px 70px 90px',
                  minWidth: '460px',
                        padding: '16px 24px',
                        borderBottom: '1px solid var(--border)',
                        alignItems: 'center',
                        fontSize: '13px',
                      }}>
                        <span style={{ color: 'var(--text-muted)', fontSize: '12px' }}>{s.bounty_number}</span>
                        <span>{username ? (
                          <a href={`/profile/${username}`} style={{ color: 'var(--accent)', textDecoration: 'none', fontFamily: 'monospace', fontSize: '13px' }}>@{username}</a>
                        ) : (
                          <a href={`https://solscan.io/account/${s.recipient}`} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent)', textDecoration: 'none', fontFamily: 'monospace', fontSize: '13px' }}>{s.recipient?.slice(0, 8)}...</a>
                        )}</span>
                        <span style={{ color: 'var(--text-muted)' }}>{playerSalvCount}</span>
                        {/* ⛔ A FALLBACK IS NOT A ROLL, and rendering it as one hides exactly the
                            failure this whole state machine exists to survive. When the oracle does
                            not answer in time the save pays SALVADOR_FALLBACK_BPS (1%) — which is
                            not one of the five tiers, so the number alone is a tell only we can
                            read. The indexer already records it (`fallback: roll === null`); it was
                            simply never shown. */}
                        {/* ⚠️ GATED ON MODE 3. The stored flag is computed as `roll === null`, and on the
                            synchronous fixed/progressive path `roll` is initialised to null and never set —
                            so it reads TRUE there while no oracle was ever involved. Ungated, this marker
                            would brand every Fixed and Progressive save "NO ROLL". */}
                        <span style={{ color: (game.salvador_mode === 3 && s.fallback) ? '#f59e0b' : 'var(--text-muted)', display: 'inline-flex', alignItems: 'center' }}>
                          {(s.bps / 100).toFixed(1)}%
                          {game.salvador_mode === 3 && s.fallback ? (
                            <Tooltip>NO ROLL. The oracle did not answer in time, so this save paid the fixed fallback rate instead of drawing a tier. 1% is not one of the five Insanity tiers.</Tooltip>
                          ) : null}
                        </span>
                        <span style={{ textAlign: 'right', color: '#22c55e', fontFamily: 'var(--font-display)' }}>{money(s.amount / DEC)} {SYM}{usdParen(usd(s.amount))}</span>
                      </div>
                    );
                  })
                )}
              </div>
            ) : (
            <div className="scroll-x">

            <div style={{ padding: '12px 24px', borderBottom: '1px solid var(--border)', display: 'flex', gap: '8px' }}>
              {/* Only offered when a wallet is connected — with no wallet there is no "my" to filter to,
                  and a dead control is worse than an absent one. */}
              {connected && publicKey && (
                <button
                  onClick={() => setHeroOnly(v => !v)}
                  title="Show only the bets placed by your connected wallet"
                  style={{
                    background: heroOnly ? 'var(--accent)' : 'transparent',
                    color: heroOnly ? '#000' : 'var(--text-muted)',
                    border: `1px solid ${heroOnly ? 'var(--accent)' : 'var(--border)'}`,
                    padding: '8px 12px',
                    fontFamily: 'var(--font-body)',
                    fontSize: '11px',
                    letterSpacing: '0.06em',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    flex: 'none',
                    boxSizing: 'border-box',
                    transition: 'background 0.15s, color 0.15s, border-color 0.15s',
                  }}
                >
                  MY BETS{heroOnly ? ' ✕' : ''}
                </button>
              )}
              <input
                type="text"
                placeholder={heroOnly ? 'Showing your bets' : 'Filter by wallet or username...'}
                value={walletFilter}
                disabled={heroOnly}
                onChange={e => setWalletFilter(e.target.value)}
                style={{
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border)',
                  color: 'var(--text-primary)',
                  padding: '8px 12px',
                  fontFamily: 'var(--font-body)',
                  fontSize: '12px',
                  flex: 1,
                  boxSizing: 'border-box',
                  opacity: heroOnly ? 0.45 : 1,
                }}
              />
              <input
                type="text"
                placeholder="Jump to #"
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    const idx = parseInt(e.target.value);
                    if (!isNaN(idx)) {
                      const el = document.querySelector(`[data-bet-index="${idx}"]`);
                      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    }
                  }
                }}
                style={{
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border)',
                  color: 'var(--text-primary)',
                  padding: '8px 12px',
                  fontFamily: 'var(--font-body)',
                  fontSize: '12px',
                  width: '100px',
                  boxSizing: 'border-box',
                }}
              />
            </div>
            <div style={{
              display: 'grid',
              gridTemplateColumns: BET_COLS,
              minWidth: BET_MIN_W,
              padding: '12px 24px',
              borderBottom: '1px solid var(--border)',
              fontSize: '10px',
              color: 'var(--text-muted)',
              letterSpacing: '0.08em',
            }}>
              <span>#</span>
              <span>PLAYER</span>
              <span>AMOUNT{SYM ? ` (${SYM})` : ''}</span>
              <span style={{ display: 'inline-flex', alignItems: 'center' }}>ROI TARGET<Tooltip>How much each bet must accumulate before the bettor can withdraw. Once a bet has earned (bet x ROI%) on top of itself, the player can cash out at bet + ROI.</Tooltip></span>
              <span>WHEN</span>
              <span>STATUS</span>
            </div>

            {bets.length === 0 ? (
              <div style={{ padding: '40px', textAlign: 'center', color: 'var(--text-muted)' }}>
                No bets yet
              </div>
            ) : (
              (() => {
                // "MY BETS ONLY" simply feeds the connected wallet into the SAME filter the text box
                // drives — one filtering path, already proven, rather than a parallel one to keep in step.
                const me = publicKey?.toString() || '';
                const filter = (heroOnly && me ? me : walletFilter).toLowerCase().trim();
                const matchesFilter = (bet) => {
                  if (!filter) return true;
                  const username = (playerUsernames[bet.player] || '').toLowerCase();
                  return bet.player.toLowerCase().includes(filter) || username.includes(filter);
                };

                const sectionHeader = (label, count, collapsed, setCollapsed) => (
                  <div
                    onClick={() => setCollapsed(c => !c)}
                    style={{
                      padding: '10px 24px',
                      borderBottom: '1px solid var(--border)',
                      fontSize: '11px',
                      color: 'var(--text-muted)',
                      letterSpacing: '0.08em',
                      cursor: 'pointer',
                      userSelect: 'none',
                      background: 'var(--bg-card)',
                    }}
                  >
                    {collapsed ? '▶' : '▼'} {count} {label}
                  </div>
                );

                const renderBetRow = (bet) => {
                  const isLast = bet.id === bets[bets.length - 1].id;
                  return (
                    <div key={bet.id} data-bet-index={bet.bet_index} style={{
                      display: 'grid',
                      gridTemplateColumns: BET_COLS,
                      minWidth: BET_MIN_W,
                      padding: '16px 24px',
                      borderBottom: '1px solid var(--border)',
                      alignItems: 'center',
                      background: isLast ? 'var(--accent-dim)' : 'transparent',
                    }}>
                      <span style={{ color: 'var(--text-muted)', fontSize: '12px' }}>{bet.bet_index}</span>
                      <span style={{ fontSize: '13px', fontFamily: 'monospace' }}>
                        {/* 🤖 marks the HOUSE BOT. Without it the bot is just another name in the
                            list — a player cannot tell they are up against an automated bot that
                            belongs to the coin's creator and is funded by the coin's CREATOR
                            REWARDS. game.bot_wallet comes from launchpad_coins; a plain
                            (non-launchpad) game has none, so nothing is marked. */}
                        {game.bot_wallet && bet.player === game.bot_wallet && (
                          <span title="House bot — plays automatically, funded by this coin's creator rewards"
                                style={{ marginRight: '5px' }}>🤖</span>
                        )}
                        <a
                          href={playerUsernames[bet.player] ? `/profile/${playerUsernames[bet.player]}` : `https://solscan.io/account/${bet.player}`}
                          target={playerUsernames[bet.player] ? '_self' : '_blank'}
                          rel="noopener noreferrer"
                          style={{ color: 'var(--accent)', textDecoration: 'none', fontFamily: 'monospace' }}
                        >
                          {playerUsernames[bet.player] ? `@${playerUsernames[bet.player]}` : shortAddress(bet.player)}
                        </a>
                        {isLast && (
                          <span className="desktop-only" style={{ marginLeft: '8px', fontSize: '9px', color: 'var(--accent)', letterSpacing: '0.08em' }}>LAST BET</span>
                        )}
                      </span>
                      <span style={{ fontSize: '13px' }}>{formatAmount(bet.amount)}{usd(bet.amount) ? <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{usd(bet.amount)}</div> : null}</span>
                      <span style={{ fontSize: '13px' }}>{formatAmount(bet.roi_target)}{usd(bet.roi_target) ? <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{usd(bet.roi_target)}</div> : null}</span>
                      <span style={{ fontSize: '12px', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}
                            title={fullWhen(bet.placed_at)}>
                        {fmtWhen(bet.placed_at)}
                      </span>
                      <span style={{ fontSize: '10px', letterSpacing: '0.05em', color: 'var(--text-primary)' }}>
                        {bet.withdrawn ? (
                          <span style={{ color: 'var(--text-muted)' }}>WITHDRAWN</span>
                        ) : bet.reserved ? (
                          bet.player === publicKey?.toString() ? (
                            <span style={{ display: 'inline-flex', alignItems: 'center' }}>
                              <button
                                onClick={() => handleWithdraw(bet)}
                                style={{
                                  background: 'var(--accent)', color: '#000', border: 'none',
                                  padding: '4px 10px', fontFamily: 'var(--font-display)',
                                  fontSize: '10px', cursor: 'pointer', letterSpacing: '0.05em',
                                }}
                              >WITHDRAW</button>
                              <Tooltip>Claim your winnings. Appears when you win the pool (your bet was last when the timer expired) or your bet has accumulated enough to hit its ROI target.</Tooltip>
                            </span>
                          ) : (
                            <span style={{ color: 'var(--accent)' }}>✓ ROI</span>
                          )
                        ) : (() => {
                          const liveAccumulated = parseInt(bet.accumulated_base) +
                            (parseInt(game.cumulative_per_bet) - parseInt(bet.cumulative_at_join));
                          const pct = bet.roi_target > 0
                            ? Math.floor((liveAccumulated / parseInt(bet.roi_target)) * 1000) / 10 : 0;
                          const color = pct >= 90 ? '#f0c040' : pct >= 50 ? 'var(--accent)' : 'var(--text-secondary)';
                          return <span style={{ color, fontWeight: '600' }}>{pct.toFixed(1)}%</span>;
                        })()}
                        {parseInt(bet.bounty_owed || 0) > 0 && bet.player === publicKey?.toString() && (
                          <span style={{ display: 'inline-flex', alignItems: 'center', marginLeft: '8px' }}>
                            <button
                              onClick={() => handleClaimBounty(bet)}
                              style={{ background: '#f0c040', color: '#000', border: 'none', padding: '4px 10px', fontFamily: 'var(--font-display)', fontSize: '10px', cursor: 'pointer', letterSpacing: '0.05em' }}
                            >CLAIM {formatAmount(bet.bounty_owed)}{usdParen(usdNow(bet.bounty_owed))}</button>
                            <Tooltip>You earned a salvation bounty on this bet — claim it to your wallet.</Tooltip>
                          </span>
                        )}
                      </span>
                    </div>
                  );
                };

                // Filter mode — show all matching, no sections
                if (filter) {
                  const filtered = bets.filter(matchesFilter);
                  return filtered.length === 0
                    ? <div style={{ padding: '24px', textAlign: 'center', color: 'var(--text-muted)' }}>
                        {heroOnly && me ? "You haven't bet in this game yet" : 'No matching bets'}
                      </div>
                    : <>{filtered.map(renderBetRow)}</>;
                }

                // Section mode
                const firstBet = bets[0];
                const roiBets = bets.filter(b => (b.withdrawn || b.reserved) && b.id !== firstBet.id);
                const nonRoiBets = bets.filter(b => !b.withdrawn && !b.reserved && b.id !== firstBet.id);
                const oldest20 = nonRoiBets.slice(0, 20);
                const shownIds = new Set([firstBet.id, ...roiBets.map(b => b.id), ...oldest20.map(b => b.id)]);
                const remaining = bets.filter(b => !shownIds.has(b.id));
                const last10 = remaining.slice(-10);
                const last10Ids = new Set(last10.map(b => b.id));
                const middle = remaining.filter(b => !last10Ids.has(b.id));

                return (
                  <>
                    {renderBetRow(firstBet)}
                    {roiBets.length > 0 && <>
                      {sectionHeader('bets reached ROI', roiBets.length, roiCollapsed, setRoiCollapsed)}
                      {!roiCollapsed && roiBets.map(renderBetRow)}
                    </>}
                    {oldest20.map(renderBetRow)}
                    {middle.length > 0 && <>
                      {sectionHeader('bets accumulating', middle.length, middleCollapsed, setMiddleCollapsed)}
                      {!middleCollapsed && <>
                        {middle.slice(0, middleVisible).map(renderBetRow)}
                        {middleVisible < middle.length && (
                          <div
                            onClick={() => setMiddleVisible(v => v + 50)}
                            style={{
                              padding: '14px 24px',
                              textAlign: 'center',
                              fontSize: '12px',
                              color: 'var(--accent)',
                              cursor: 'pointer',
                              borderBottom: '1px solid var(--border)',
                              letterSpacing: '0.08em',
                            }}
                          >
                            LOAD MORE ({middle.length - middleVisible} remaining)
                          </div>
                        )}
                      </>}
                    </>}
                    {last10.map(renderBetRow)}
                  </>
                );
              })()
            )}
            </div>)}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div style={{ border: '1px solid var(--border)', background: 'var(--bg-card)', padding: '24px' }}>
              <h3 style={{ fontSize: '20px', marginBottom: '16px' }}>GAME INFO</h3>
              
              {[
                { label: 'MIN BET', value: `${formatAmount(game.min_bet)} ${SYM}${usdParen(usd(game.min_bet))}` },
                { label: 'ROI TARGET', value: `${(game.roi_bps / 100).toFixed(0)}%` },
                { label: 'HOST FEE', value: `${(game.host_fee_bps / 100).toFixed(0)}%` },
                { label: 'TOKEN', value: SYM || '—' },
                { label: 'TIMER MODE', value: parseInt(game.timer_mode) === 1 ? `CUMULATIVE (+${Math.round(parseInt(game.time_increment) / 60)}m/bet)` : `FIXED (${Math.round(parseInt(game.timer_duration) / 60)}m reset)` },
                ...(game.salvador_mode > 0 ? [{ label: 'SALVADOR', value: game.salvador_mode === 1 ? `FIXED ${(game.salvador_bps / 100).toFixed(1)}%` : game.salvador_mode === 3 ? 'INSANITY (VRF 0.2-50%)' : `PROGRESSIVE ${(game.salvador_bps / 100).toFixed(1)}%-${(game.salvador_cap_bps / 100).toFixed(1)}% (+${(game.salvador_step_bps / 100).toFixed(1)}%)` }] : []),
              ].map(row => (
                <div key={row.label} style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  padding: '10px 0',
                  borderBottom: '1px solid var(--border)',
                  fontSize: '13px',
                }}>
                  <span style={{ color: 'var(--text-muted)', letterSpacing: '0.05em', fontSize: '11px' }}>
                    {row.label}
                  </span>
                  <span>{row.value}</span>
                </div>
              ))}
              {game.token_mint && (
                <div
                  onClick={() => { navigator.clipboard.writeText(game.token_mint); toast.success('Token mint copied'); }}
                  title="Click to copy the token mint address"
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 0', fontSize: '13px', cursor: 'pointer' }}
                >
                  <span style={{ color: 'var(--text-muted)', letterSpacing: '0.05em', fontSize: '11px' }}>TOKEN MINT</span>
                  <span style={{ fontFamily: 'monospace', fontSize: '11px', color: 'var(--accent)' }}>{`${game.token_mint.slice(0, 4)}…${game.token_mint.slice(-4)}`} ⧉</span>
                </div>
              )}
              {/* [buy-in] Real-token games only (not SOL, not USDC — both are trivially held). Was the token's Jupiter page;
                  now this game in our wallet bot, which buys the coin and bets it in one tap (operator, 2026-09-16). */}
              {!isWsolGame && game.token_mint && game.token_mint !== 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' && SYM && (
                <a href={walletBotLink(`game_${String(game.game_number).padStart(4, '0')}`)} target="_blank" rel="noopener noreferrer"
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 0', fontSize: '13px', textDecoration: 'none', borderTop: '1px solid var(--border)' }}>
                  <span style={{ color: 'var(--text-muted)', letterSpacing: '0.05em', fontSize: '11px' }}>NEED {SYM}?</span>
                  <span style={{ color: 'var(--accent)', fontSize: '12px', fontWeight: '600' }}>BET WITH SOL IN OUR WALLET →</span>
                </a>
              )}

            </div>

           {/* [bounty] Prominent, thumb-sized claim CTA. The per-row CLAIM button is easy to miss on mobile;
               this surfaces any bounty the connected wallet is owed as a primary action, above the fold. */}
           {(() => {
             const myBounties = bets.filter(b => b.player === publicKey?.toString() && parseInt(b.bounty_owed || 0) > 0);
             if (!myBounties.length) return null;
             const total = myBounties.reduce((s, b) => s + parseInt(b.bounty_owed || 0), 0);
             return (
               <div style={{ background: '#f0c04015', border: '1px solid #f0c040', padding: '16px', marginBottom: '12px', width: '100%', boxSizing: 'border-box' }}>
                 <div style={{ fontSize: '12px', color: '#f0c040', letterSpacing: '0.1em', marginBottom: '8px', textAlign: 'center' }}>
                   SALVATION BOUNTY{myBounties.length > 1 ? ` — ${myBounties.length} BETS` : ''}
                 </div>
                 <button
                   onClick={handleClaimAllBounties}
                   disabled={betLoading}
                   style={{ background: '#f0c040', color: '#000', border: 'none', padding: '18px', fontFamily: 'var(--font-display)', fontSize: '22px', letterSpacing: '0.05em', cursor: betLoading ? 'not-allowed' : 'pointer', width: '100%', opacity: betLoading ? 0.6 : 1 }}
                 >
                   {betLoading ? 'CLAIMING…' : `CLAIM ${formatAmount(total)} ${SYM}${usdParen(usdNow(total))}`}
                 </button>
                 <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '8px', textAlign: 'center' }}>
                   You saved another player, so this bounty is reserved for you. Collect it to your wallet.
                 </div>
               </div>
             );
           })()}

           {/* [host fee] Host: collect accrued fees. SOL games unwrap to native SOL; token games land in the host's ATA. */}
           {isHost && hostFeesAccrued && hostFeesAccrued.amount > 0 && (
             <div style={{ background: '#00ff8815', border: '1px solid var(--accent)', padding: '16px', marginBottom: '12px', width: '100%', boxSizing: 'border-box' }}>
               <div style={{ fontSize: '12px', color: 'var(--accent)', letterSpacing: '0.1em', marginBottom: '8px', textAlign: 'center' }}>
                 YOUR HOST FEES
               </div>
               <button
                 onClick={handleCollectHostFees}
                 disabled={betLoading}
                 style={{ background: 'var(--accent)', color: '#000', border: 'none', padding: '16px', fontFamily: 'var(--font-display)', fontSize: '20px', letterSpacing: '0.05em', cursor: betLoading ? 'not-allowed' : 'pointer', width: '100%', opacity: betLoading ? 0.6 : 1 }}
               >
                 {betLoading ? 'COLLECTING…' : `COLLECT ${formatAmount(hostFeesAccrued.amount)} ${SYM}${usdParen(usdNow(hostFeesAccrued.amount))}`}
               </button>
               <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '8px', textAlign: 'center' }}>
                 Your 1% host fee accrues here as players bet. Let it build up before collecting — each claim costs a little SOL in network fees.
               </div>
             </div>
           )}

           {!loading && timeLeft === 0 && game.timer_end < Math.floor(Date.now() / 1000) && !game.jackpot_claimed && game.last_bettor === publicKey?.toString() ? (
  (() => {
    const jackpotUnlocksAt = parseInt(game.timer_end) + 300;
    const delayLeft = Math.max(0, jackpotUnlocksAt - Math.floor(Date.now() / 1000));
    if (delayLeft > 0) {
      return (
        <div style={{
          background: 'var(--bg-card)',
          border: '1px solid #FFD700',
          padding: '20px',
          textAlign: 'center',
          width: '100%',
          boxSizing: 'border-box',
        }}>
          <div style={{ fontSize: '12px', color: 'var(--text-muted)', letterSpacing: '0.1em', marginBottom: '8px' }}>
            JACKPOT UNLOCKS IN
          </div>
          <div style={{ fontFamily: 'var(--font-display)', fontSize: '36px', color: '#FFD700' }}>
            {delayLeft}s
          </div>
        </div>
      );
    }
    return (
      <button
        onClick={handleClaimJackpot}
        disabled={betLoading}
        style={{
          background: '#FFD700',
          color: '#000',
          border: 'none',
          padding: '20px',
          fontFamily: 'var(--font-display)',
          fontSize: '24px',
          letterSpacing: '0.05em',
          cursor: betLoading ? 'not-allowed' : 'pointer',
          width: '100%',
          transition: 'opacity 0.2s',
          opacity: betLoading ? 0.6 : 1,
        }}
      >
        {betLoading ? 'CLAIMING...' : `CLAIM JACKPOT ${money(jackpot)} ${SYM}${usdParen(usdNow(jackpot * DEC))}`}
      </button>
    );
  })()
) : timeLeft > 0 ? (
              <>
                <input
                  type="text"
                  placeholder={`Min: ${money(game.min_bet / DEC)} ${SYM}`}
                  value={betAmount}
                  onChange={e => setBetAmount(e.target.value.replace(',', '.'))}
                  onKeyDown={e => { if (e.key === 'Enter' && !betLoading && !platformPaused) handlePlaceBet(); }}
                  style={{
                    width: '100%',
                    padding: '14px',
                    background: 'var(--surface)',
                    border: '1px solid var(--border)',
                    color: 'var(--text)',
                    fontFamily: 'var(--font-display)',
                    fontSize: '20px',
                    boxSizing: 'border-box',
                    marginBottom: '8px',
                  }}
                />
                {/* What the typed bet is worth, or the minimum while nothing is typed. */}
                {usdText((parseFloat(betAmount) || Number(game.min_bet) / DEC) * (tokenInfo ? gameUsd : 0)) ? (
                  <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginBottom: '8px' }}>
                    {parseFloat(betAmount) > 0 ? '' : 'Min: '}{usdText((parseFloat(betAmount) || Number(game.min_bet) / DEC) * gameUsd)}
                  </div>
                ) : null}
                <button
                  onClick={handlePlaceBet}
                  disabled={betLoading || platformPaused}
                  style={{
                    background: 'var(--accent)',
                    color: '#000',
                    border: 'none',
                    padding: '20px',
                    fontFamily: 'var(--font-display)',
                    fontSize: '28px',
                    letterSpacing: '0.05em',
                    cursor: (betLoading || platformPaused) ? 'not-allowed' : 'pointer',
                    width: '100%',
                    transition: 'opacity 0.2s',
                    opacity: (betLoading || platformPaused) ? 0.5 : 1,
                  }}
                  onMouseEnter={e => !(betLoading || platformPaused) && (e.currentTarget.style.opacity = '0.85')}
                  onMouseLeave={e => !(betLoading || platformPaused) && (e.currentTarget.style.opacity = '1')}
                >
                  {platformPaused ? 'PLATFORM PAUSED' : betLoading ? 'PLACING...' : 'PLACE BET'}
                </button>
                {game.salvador_mode === 3 && (
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '8px', textAlign: 'center' }}>
                    Insanity games add a ~0.0003 SOL fee per bet to fund the on-chain randomness (VRF).
                  </div>
                )}
                {isWsolGame && (
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '8px', textAlign: 'center' }}>
                    Heads up: your wallet will show ~0.004 SOL above your bet. That's refundable on-chain account rent (it returns as the game settles), not a fee.
                  </div>
                )}
              </>
            ) : (
              <>
              <div style={{
                padding: '20px',
                textAlign: 'center',
                color: 'var(--text-muted)',
                border: '1px solid var(--border)',
                fontFamily: 'var(--font-display)',
                fontSize: '20px',
                letterSpacing: '0.05em',
              }}>
                GAME OVER
              </div>
              {game.jackpot_claimed && game.last_bettor === publicKey?.toString() && (
                <div style={{ marginTop: '12px', textAlign: 'center' }}>
                  <ShareWinButton
                    gameNumber={game.game_number}
                    gameName={game.name}
                    refCode={publicKey?.toString().slice(0, 8)}
                  />
                </div>
              )}
              {!game.jackpot_claimed && bets.some(b => b.reserved && !b.withdrawn && b.player === publicKey?.toString()) && (
                <div style={{ padding: '12px 16px', background: '#ffaa0015', border: '1px solid #ffaa0033', fontSize: '12px', color: '#ffaa00', textAlign: 'center', marginTop: '8px' }}>
                  You have reserved bets to withdraw. Please withdraw within 30 days or funds may be reclaimed.
                </div>
              )}
              </>
            )}
            {chat && game?.id && <GameChat gameId={game.id} />}
          </div>
        </div>
    </>
  );
}