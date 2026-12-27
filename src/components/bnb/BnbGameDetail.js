'use client';
// The BNB game card: the board, and every action a player can take on it.
//
// ⭐ LIFTED VERBATIM out of app/bnb/[gameId]/page.js so the COIN PAGE can mount the real thing
//    instead of a second rebuild that would quietly drift out of step. Solana already paid for
//    that mistake: prod ran an inline 60KB copy of its card until 2026-08-17 while staging used
//    the component, so every fix had to be made twice and staging never tested what prod served.
//
// ⚠️ The move was PURE — no logic touched, only page chrome removed — because this component
//    places bets, pays out matured bets, claims bounties and claims jackpots. A mechanical
//    mistake is one you can eyeball; a logical one hides. Indentation was left alone for the
//    same reason: reindenting 450 lines would have made the diff unreviewable.
//
// Renders CONTENT ONLY — no Navbar, no <main>, no MainnetBanner, no back link. Whoever mounts it
// owns the page chrome, which is what lets the coin page frame it differently.
//
// This is the page the whole exercise is for. It shows the same numbers as
// ~/crazy_game_bnb/indexer/watch.js, and for the same reason: during a test you need to see what
// the contract thinks, not what a database thinks it thinks.
//
// ⭐ THE FOUR ACTIONS, AND WHO MAY TAKE THEM:
//   place a bet     anyone, while the timer runs
//   pay out a bet   ANYONE, on any matured bet — reserveRoi is permissionless and transfers the ROI
//                   straight to that bet's player, not to whoever clicked. Exposed on purpose: it
//                   is what the indexer's sweep does, and being able to do it by hand is the whole
//                   point of a manual test.
//   claim a bounty  the saviour, once one is owed
//   claim the pot   the last bettor, once the timer and the jackpot delay have both elapsed
import { useEffect, useState, useCallback, useMemo } from 'react';
import Link from 'next/link';
import Tooltip from '@/components/Tooltip';
import TypeBadge, { timerBadgeKind, modeBadgeKind } from '@/components/TypeBadge';
import WalletBar from '@/components/bnb/WalletBar';
import { useEvmWallet } from '@/lib/evmWallet';
import {
  loadGame, loadBets, allowanceOf, balanceOfToken, spendableOf, ensureWrappedFor, isWrappedNative,
  approve, placeBet, placeBetWithPermit, permitDomainFor,
  reserveRoi, reserveRoiWithSalvation, salvationFee, saviourFor, saviourAt,
  claimJackpot, claimBounty,
  fmt, parse, pct, shortAddr, countdown, phaseOf, symbolOf, SALVADOR_MODES, chainOf, gasCoinNeed, gasCoinText,
} from '@/lib/bnbGame';
import { CoinTile, Addr, CopyAddr, PHASE_COLOR } from '@/components/bnb/ui';
import { flagFor } from '@/lib/evmAccept';
import { walletBotLink } from '@/lib/walletBot';
import { useRates } from '@/lib/usd';
import { rateOf, gameRate, usdOf, usdParen } from '@/lib/usdMath';

// ⭐ THE ONE THING ON THIS PAGE THAT IS NOT A CHAIN READ, and it is not a shortcut.
// A salvation is split across two events: SalvationRequested carries WHO it pays,
// SalvationSettled carries the roll and the amount. Neither number is in contract STATE —
// PendingSalvation keeps no bps and no amount — so rejoining them means reading logs, and
// the BSC dataseeds these pages use cap log ranges (see the note at the top of bnbGame.js).
// The indexer already holds both halves, so the ledger is where they meet.
const API = process.env.NEXT_PUBLIC_API_URL || '';

const box = { background: 'var(--bg-card)', border: '1px solid var(--border)', padding: '18px', marginBottom: '16px' };
const label = { fontSize: '10px', letterSpacing: '0.08em', color: 'var(--text-muted)', display: 'block', marginBottom: '3px' };
const input = { padding: '9px 11px', background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--text-primary)', fontSize: '14px', fontFamily: 'inherit' };
const btn = { background: 'var(--accent)', border: 'none', color: '#000', padding: '9px 16px', fontSize: '13px', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' };
const btnGhost = { ...btn, background: 'transparent', border: '1px solid var(--border)', color: 'var(--text-primary)', fontWeight: 400 };
const cell = { padding: '7px 8px', borderBottom: '1px solid var(--border)', fontSize: '13px', whiteSpace: 'nowrap' };

// ⛔ A DISABLED BUTTON THAT LOOKS ENABLED IS A BUG, NOT A MISSING STYLE. `btn` had no disabled
// state, so with no wallet connected the approve button rendered at full contrast and swallowed
// every click in silence — reported as "I press approve deposit and nothing happens", which is
// exactly what it looked like from the outside. A control that cannot be used must LOOK unusable
// and SAY why; "nothing happens" is the one response a UI may never give.
const dim = (base, disabled) => (disabled ? { ...base, opacity: 0.4, cursor: 'not-allowed' } : base);
const blockerNote = { fontSize: '12px', color: 'var(--status-warn-fg)' };


// `v`: the game is on the chain's EARLIER contract v (contract history, 2026-10-11): read-only, but owed money is claimable.
export default function BnbGameDetail({ gameId, embedded = false, chain = 'bsc', v = null }) {
  // ⚠️ The chain reaches every read, every write and every link from here. `ledger` is the one
  //    thing that is NOT per chain: the indexer runs for BSC only, so names, salvation history,
  //    bet times and settled figures are unavailable elsewhere and must show as unknown rather
  //    than as another chain's answer.
  // ⭐ CONTRACT HISTORY: 'arc@v2' reaches the earlier contract in every read, claim and explorer link (lib/bnbGame
  //    chainOf); `chain` stays the plain key for the backend, the wallet and the launchpad routes.
  const onChain = v ? chain + '@v' + v : chain;
  const c = chainOf(onChain);
  const rates = useRates();
  const readOnly = !!v;
  // ⭐ EVERY EVM CHAIN HAS A LEDGER NOW — one indexer process each, one shared database, rows kept
  //    apart by the contract column they were always keyed on. `chain` rides along on every call so
  //    the backend resolves the right deployment; it resolves through an allowlist, so a page
  //    cannot ask about a contract nobody deployed.
  const ledgerQ = '?chain=' + encodeURIComponent(chain) + (v ? '&v=' + v : '');
  const wallet = useEvmWallet(chain);
  const { provider, account, onChain: onRightChain, wantChain } = wallet;

  const [game, setGame] = useState(null);
  const [bets, setBets] = useState([]);
  const [salvations, setSalvations] = useState([]);
  // ⛔ WHEN each bet landed, which the CHAIN CANNOT ANSWER — the Bet struct has no timestamp. Comes
  // from the block its BetPlaced log was in, which only the indexer knows. Keyed by bet id.
  const [betTimes, setBetTimes] = useState({});
  const [infoTab, setInfoTab] = useState('BETS');
  // See the list page: a claimed game no longer carries its own jackpot on chain.
  const [settled, setSettled] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [amount, setAmount] = useState('');
  const [allowance, setAllowance] = useState(0n);
  // null = not probed yet · false = no permit · object = the EIP-712 domain to sign under.
  const [permit, setPermit] = useState(null);
  const [balance, setBalance] = useState(0n);
  // The BREAKDOWN, not just the total: whether to send value depends on the native half alone,
  // because the payable path takes the whole stake from native and never touches the wrapper.
  const [spend, setSpend] = useState(null);
  // ⛔ The gas coin, when the stake is another coin (gasCoinNeed): { need, have } on Arc for EURC / cirBTC, else null.
  const [gasNeed, setGasNeed] = useState(null);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  // The chain's clock, not the browser's — a laptop several minutes out would otherwise show a
  // countdown that disagrees with the contract, and the contract is the one that decides.
  const [tick, setTick] = useState(0);
  const [copied, setCopied] = useState(false);
  // ⚠️ Isolated on purpose: a stopped indexer or a host without BNB_DATABASE_URL costs the NAME
  // and nothing else. Everything else on this page is a chain read.
  const [gameName, setGameName] = useState(null);
  // The transaction that created this game, for VIEW ON <EXPLORER> (null until the ledger has the row).
  const [createdTx, setCreatedTx] = useState(null);
  useEffect(() => {
    let alive = true;
    fetch(API + '/api/bnb/games/' + gameId + '/name' + ledgerQ)
      .then((r) => (r.ok ? r.json() : { name: null }))
      .then((j) => { if (alive) { setGameName(j && j.name ? j.name : null); setCreatedTx(j && j.created_tx ? j.created_tx : null); } })
      .catch(() => {});
    return () => { alive = false; };
  }, [gameId]);

  const refresh = useCallback(async () => {
    try {
      const g = await loadGame(gameId, onChain);
      if (!g) { setLoadError('There is no game ' + gameId + ' on this contract.'); return; }
      setGame(g);
      setBets(await loadBets(gameId, g.betCount, onChain));
      // ⛔ ITS OWN try. This is the only part of the page backed by a server, so a stopped
      // indexer or a host without BNB_DATABASE_URL must cost the roll history and NOTHING
      // else — falling into the outer catch would blank a page whose chain reads all worked.
      try {
        const r = await fetch(API + '/api/bnb/games/' + gameId + '/salvations' + ledgerQ);
        setSalvations(r && r.ok ? ((await r.json()).salvations || []) : []);
        // Separate request on purpose: a failure here must cost the WHEN column and nothing else.
        try {
          const t = await fetch(API + '/api/bnb/games/' + gameId + '/bet-times' + ledgerQ);
          setBetTimes(t && t.ok ? ((await t.json()).times || {}) : {});
        } catch (_) { /* the table still reads fine without it */ }
      } catch { setSalvations([]); }
      try {
        const r2 = await fetch(API + '/api/bnb/games/settled' + ledgerQ);
        const all = r2 && r2.ok ? ((await r2.json()).games || {}) : {};
        setSettled(all[String(gameId)] || null);
      } catch { setSettled(null); }
      setLoadError('');
      if (account) {
        setAllowance(await allowanceOf(g.token.address, account, onChain));
        // ⭐ SPENDABLE, not merely held: on a native game the stake comes out of BNB that gets
        //    wrapped at bet time, so reading the wrapper alone reports zero to a full wallet.
        const s = await spendableOf(g.token.address, account, onChain);
        setBalance(s.spendable);
        setSpend(s);
        setGasNeed(await gasCoinNeed(g.token.address, account, onChain).catch(() => null));
      }
    } catch (e) { setLoadError(e.shortMessage || e.message || String(e)); }
  }, [gameId, account]);

  useEffect(() => { refresh(); }, [refresh]);

  // ⭐ REFERRALS: remembered on arrival on ANY page (components/ReferralCapture, in the layout) and bound when an
  //    EVM wallet connects anywhere (lib/evmWallet.js). Both used to live only here, on the game page.
  //    Why localStorage at all: a link is opened cold from a chat app, and connecting a wallet often bounces
  //    through the wallet's own browser, which reloads without the query string.
  // One cached probe per token. ⛔ Checks DOMAIN_SEPARATOR, not just nonces(): CAKE exposes the
  // latter without the former, and a signature built on that assumption reverts on chain.
  useEffect(() => {
    if (!game) return;
    let live = true;
    permitDomainFor(game.token.address, onChain)
      .then((d) => { if (live) setPermit(d || false); })
      .catch(() => { if (live) setPermit(false); });
    return () => { live = false; };
  }, [game && game.token.address]);
  // ⭐ AN ARC COIN'S DESCRIPTION, from our launch record: TOLLY stores none. Empty for coins launched elsewhere.
  // ⭐ THE COIN'S HOUSE BOT, so its bets read "🤖 Betty" instead of an address (Solana's game page does the same).
  //    Asked of the keystore route, which answers for a retired bot too; a coin with no bot answers null.
  const [houseBot, setHouseBot] = useState(null);
  useEffect(() => {
    if (!game) return;
    let live = true;
    fetch('/launchpad/bnb-bot?chain=' + encodeURIComponent(chain) + '&token=' + String(game.token.address).toLowerCase())
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (live) setHouseBot(j && j.address ? j : null); })
      .catch(() => {});
    return () => { live = false; };
  }, [chain, game && game.token.address]);
  const [coinDesc, setCoinDesc] = useState('');
  // Chains whose launch pages keep a record and a coin page: Arc (TOLLY) and Robinhood (pons, 2026-09-25).
  const hasCoinPages = chain === 'arc' || chain === 'robinhood';
  useEffect(() => {
    if (!hasCoinPages || !game) return;
    let live = true;
    fetch('/launchpad/' + chain + '/record?token=' + String(game.token.address).toLowerCase())
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (live) setCoinDesc(j && j.description ? j.description : ''); })
      .catch(() => {});
    return () => { live = false; };
  }, [chain, game && game.token.address]);
  // ⚠️ A COIN THE CREATE PAGE WOULD REFUSE (lib/evmAccept): the game exists because createGame is open on chain, and
  //    whoever bets here should know nothing has checked what the coin's owner can do.
  const [coinFlag, setCoinFlag] = useState(null);
  useEffect(() => {
    if (!game) return;
    let live = true;
    flagFor(game.token.address, onChain).then((f) => { if (live) setCoinFlag(f); }).catch(() => {});
    return () => { live = false; };
  }, [onChain, game && game.token.address]);
  useEffect(() => {
    const slow = setInterval(refresh, 12000);
    const fast = setInterval(() => setTick((t) => t + 1), 1000);
    return () => { clearInterval(slow); clearInterval(fast); };
  }, [refresh]);

  // ⛔⛔ THIS LINE USED TO BE `game.now + tick` AND IT COST A FAILED TRANSACTION.
  //
  // `tick` counts from page load and never resets, while `game.now` is refreshed from the chain
  // every 12s — so the two elapsed times ADD and the clock runs at double speed, drifting further
  // ahead the longer the page stays open. After nine minutes on the game page the UI was nine
  // minutes ahead of the chain, showed JACKPOT CLAIMABLE while the timer had not even expired, and
  // claimJackpot reverted NotYet on a pot that was not claimable for another eight minutes.
  //
  // ⚠️ The giveaway was that it looked perfect on a fresh load, which is exactly when it is tested.
  // Anchor to wall-clock elapsed since the reading instead; `tick` now only forces the re-render.
  const now = game ? game.now + Math.max(0, Math.floor((Date.now() - game.fetchedAt) / 1000)) : 0;
  const phase = useMemo(() => (game ? phaseOf(game, now) : null), [game, now]);

  const dec = game ? game.token.decimals : 18;
  const iWon = Boolean(game && account && game.jackpotClaimed
    && game.lastBettor && game.lastBettor.toLowerCase() === account.toLowerCase());
  const sym = game ? symbolOf(game.token, onChain) : '';
  // ⭐ DOLLARS BESIDE THE COINS. The game's own figures use the price while it runs, then the price when it ended; what is
  //    still waiting to be collected is worth what the coin is worth NOW. null = no price, and nothing is drawn.
  const gameUsd = game && sym ? gameRate(rates, { chain, token: game.token.address, id: game.id, contract: c.game,
    over: phase.key !== 'running' && phase.key !== 'opening', end: game.timerEnd }) : null;
  const nowUsd = game && sym ? rateOf(rates, chain, game.token.address) : null;
  const usd = (raw) => usdOf(gameUsd, raw, dec);
  const usdNow = (raw) => usdOf(nowUsd, raw, dec);
  const usdLine = (raw) => (usd(raw) ? <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{usd(raw)}</div> : null);
  const wei = useMemo(() => { try { return parse(amount, dec); } catch { return 0n; } }, [amount, dec]);
  // ⭐ BET THE CHAIN'S OWN COIN IN ONE TRANSACTION. Only when native alone covers the whole stake
  //    plus gas: the contract requires msg.value to equal the stake exactly, so this cannot top up
  //    a partial wrapper balance. Anyone already holding WBNB keeps the ERC-20 path, which is
  //    cheaper for them — no wrapping at all, and their approval is already granted.
  const payNative = !!(spend && spend.wraps && wei > 0n && spend.native >= wei + spend.reserve);
  // ⛔ ARC: THE STAKE AND ITS GAS COME OUT OF ONE BALANCE. The bet buttons were enabled for any
  //    wei > 0, and MetaMask checks a value-0 transaction's gas against the native balance — the full
  //    USDC — so a stake of everything went through, paid its gas, and reverted on the transferFrom.
  // ⚠️ NOT IN `blocker`: that also disables claim jackpot, pay out and claim bounty, and a big number
  //    typed into the stake box must never stop a winner collecting.
  const betTooBig = !!(spend && spend.reserve > 0n && wei > 0n && wei > spend.spendable);
  // ⛔ AND BELOW THE MINIMUM (2026-11-25): the contract refuses it (BelowMinBet), yet the page sent it anyway, so a
  //    below-minimum ARB bet on Arbitrum opened the wallet and came back as a bare 'reverted'. Held back here instead,
  //    with the minimum said, like betTooBig. The contract still checks; this only spares the round trip.
  const betTooSmall = !!(game && game.minBet != null && wei > 0n && wei < BigInt(game.minBet));
  // ⛔ AND THE GAS COIN (gasCoinNeed, 2026-10-23): a EURC or cirBTC bet on Arc is paid for in USDC, and a wallet with
  //    none could press bet and hear it only from the wallet. Like betTooBig it holds back the bet and approve
  //    buttons only — never a claim.
  const gasShort = !!(account && gasNeed && gasNeed.have < gasNeed.need);
  const gasSym = (c.viem && c.viem.nativeCurrency && c.viem.nativeCurrency.symbol) || 'ETH';
  // ⛔ AND NO ALLOWANCE ON THAT PATH: the contract wraps into its OWN balance, so there is nothing
  //    for it to pull. This is the one case where the approve step below genuinely disappears
  //    rather than being deferred — see the long note on it, which explains why it cannot
  //    otherwise go away on EVM.
  const needsApproval = !payNative && wei > 0n && wei > allowance;
  const myMatured = bets.filter((b) => b.matured);
  // ⛔ ACCUMULATING IS NOT THE SAME AS ACTIVE. activeBetCount counts every bet not yet reserved,
  //    and a matured bet is unreserved — it is waiting to be paid, not accruing. Counting it as
  //    accumulating made the header disagree with the rows directly beneath it.
  const accumulating = Math.max(0, Number(game ? game.activeBetCount : 0) - myMatured.length);
  // ⛔ AND NOTHING ACCUMULATES ONCE THE TIMER IS OUT. A bet only accrues from the bets placed after it, so when
  //    the clock stops every unmatured bet stops where it is, for good. Arc game 1 finished with twelve rows
  //    still reading "accumulating" under a header that said so, beside a claimed jackpot.
  const betsOver = !!(phase && phase.key !== 'opening' && phase.key !== 'running');
  // ⭐ Salvador is only open WHILE THE TIMER RUNS (audit finding #7). A matured bet can still be
  // paid after expiry; its bounty cannot, ever. So the two actions are shown separately and the
  // salvation one carries the deadline.
  const salvadorOn = Number(game ? game.salvadorMode : 0) > 0;
  const salvationOpen = salvadorOn && phase && phase.key === 'running';

  // ⛔ NO INDEXER, BUT STILL A SALVATION. This tab read the ledger alone, so on a chain without one
  //    it printed "No salvations yet" under a heading that said how many had been paid. The chain
  //    carries the relationship — a salvaged bet, and the bet that crossed its threshold — and for
  //    modes 1 and 2 the rate is arithmetic. Built in the LEDGER'S OWN SHAPE so the table below
  //    renders it with no second code path.
  const chainSalvations = useMemo(() => {
    if (!bets.length) return [];
    let seq = 0;
    return bets.filter((b) => b.salvaged).map((b) => {
      seq += 1;
      const s = saviourAt(bets, b);
      return {
        seq,
        kind: 'bounty',                 // not a VRF roll: bountyPct derives the rate from the mode
        saviour: s ? s.player : null,
        saviour_bet_id: s ? s.id : null,
        saved_bet_id: b.id,
        // ⚠️ The bounty is a share of the pool AT THE MOMENT OF THE SAVE. That lives in the event,
        //    not in state, so it cannot be recovered here — and a dash is the honest answer.
        amount: null,
        via_fallback: false,
      };
    });
  }, [bets]);
  // ⛔ THE LEDGER IS AUTHORITATIVE ONLY WHEN IT IS COMPLETE. It carries the roll and the amount,
  //    which the chain cannot give back after the fact — but a SHORT ledger (an indexer that was
  //    down, or one that started after the game did, which is every Arc game before tonight) means
  //    an empty table under a heading that says how many were paid. The chain still knows who saved
  //    whom, so that is what gets shown instead.
  const chainRows = salvations.length < Number(game ? game.salvadorCount : 0) && chainSalvations.length > 0;
  const salvationRows = chainRows ? chainSalvations : salvations;
  // Bets whose ROI was settled by the plain path, leaving the saviour unpaid. Recoverable — the
  // contract keys the bounty on `salvaged`, not on `reserved` — but only until the timer ends.
  const missedBounties = salvationOpen
    ? bets.filter((b) => b.reserved && !b.salvaged && saviourFor(bets, b))
    : [];
  // ⭐ THE RATE FOR A BOUNTY-MODE SALVATION, which the ledger cannot know: BountyAccrued does
  // not carry a percentage. It does not need to - the contract computes it deterministically as
  //     escalated = salvadorBps + salvadorCount * salvadorStepBps, capped at salvadorCapBps
  // and salvadorCount at salvation N is N-1, which is exactly seq-1. Mode 1 has step 0, so it
  // stays flat at salvadorBps.
  // ⚠️ The cap is only applied when it is SET. Mode 1 leaves salvadorCapBps at 0, and an
  // unguarded Math.min against 0 would report every fixed salvation as 0.0%.
  // ⭐ WHAT THE PLAYER PAID. The chain stores only netAmount; the contract takes both fees off the
  // gross (CrazyGame.sol:678-680), so the gross is exactly recoverable from the two rates this page
  // already loads. BigInt throughout: this is money at 18 decimals.
  // ⭐ LIFTED VERBATIM from components/game/GameDetail.js, comment included, so the two chains
  // read identically. In a last-bettor-wins game the PACE is half the story — three bets in the
  // last minute reads completely differently from three spread over an hour — and this table had
  // no way to show it. Relative while it is still current, absolute once it is history, because
  // "19d ago" is useless for reading an old game and "01:33" is useless for reading a live one.
  function fmtWhen(iso) {
    if (!iso) return '—';
    const t = new Date(iso).getTime();
    if (!Number.isFinite(t)) return '—';
    const sec = Math.floor((Date.now() - t) / 1000);
    if (sec < 10) return 'just now';
    if (sec < 60) return `${sec}s ago`;
    if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
    if (sec < 86400) {
      const h = Math.floor(sec / 3600);
      const m = Math.floor((sec % 3600) / 60);
      return m ? `${h}h ${m}m ago` : `${h}h ago`;
    }
    return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  }
  // The exact moment, for the hover title — the relative form is for scanning, not for records.
  const fullWhen = (iso) => (iso ? new Date(iso).toLocaleString() : 'not indexed — this bet predates the placed_at column');

  const grossOf = (b) => {
    const BPS = 10000n;
    // ⛔ BET #0 IS THE HOST'S DEPOSIT AND IT PAYS NO HOST FEE — nobody pays themselves. createGame
    //    charges the platform fee alone, and the contract's own GameCreated event says so: it
    //    carries grossDeposit, netDeposit and platformFee, and no hostFee field at all. Adding both
    //    fees back showed a 0.01 BNB deposit as 0.01010, which is not a rounding artefact but a
    //    figure the host can compare against their own wallet and find wrong.
    //    🩸 Invisible until the formatter stopped truncating everything below 1 to two places:
    //    0.01 and 0.010104 both rendered as "0.01".
    const host = BigInt(game?.hostFeeBps || 0n);
    const fees = BigInt(game?.platformFeeBps || 0n) + (b.id === 0 ? 0n : host);
    if (fees <= 0n || fees >= BPS) return b.netAmount;      // nothing to add back, or nonsense rates
    return (BigInt(b.netAmount) * BPS) / (BPS - fees);
  };

  const bountyPct = (sv) => {
    if (sv.bps != null) return Number(sv.bps);          // a settled VRF roll: the real number
    if (sv.kind !== 'bounty' || !game) return null;      // a VRF salvation still waiting: rolling
    const base = Number(game.salvadorBps || 0);
    const step = Number(game.salvadorStepBps || 0);
    const cap = Number(game.salvadorCapBps || 0);
    const v = base + step * Math.max(0, Number(sv.seq || 1) - 1);
    return cap > 0 ? Math.min(v, cap) : v;
  };
  /**
   * ⛔ WHAT A SAVE PAYS RIGHT NOW, IN MONEY — for the progressive mode too. This was gated on
   * mode 1, so a progressive game displayed an escalating PERCENTAGE two panels down and never the
   * figure it comes to. The escalation below is the contract's own, CrazyGame.sol:1371-1374, not a
   * second derivation of it.
   *
   * ⚠️ Mode 3 is null on purpose: Insanity draws its tier when the save happens (0.2% to 50%), so
   *    there is no honest number to show beforehand and a made-up one would be worse than a blank.
   */
  const bountyBpsNow = (() => {
    if (!game) return null;
    const mode = Number(game.salvadorMode);
    if (mode === 1) return BigInt(game.salvadorBps || 0);
    if (mode !== 2) return null;
    const escalated = BigInt(game.salvadorBps || 0)
      + BigInt(game.salvadorCount || 0) * BigInt(game.salvadorStepBps || 0);
    const cap = BigInt(game.salvadorCapBps || 0);
    return escalated > cap ? cap : escalated;
  })();
  const bountyNow = bountyBpsNow === null ? null : (game.jackpot * bountyBpsNow) / 10000n;
  const myBounties = bets.filter((b) => b.bountyOwed > 0n && account && b.player.toLowerCase() === account.toLowerCase());
  const isLastBettor = game && account && game.lastBettor.toLowerCase() === account.toLowerCase();
  // Same rule as the create page: never render a control that silently does nothing.
  const blocker = !account ? 'Connect a wallet first — use the strip above.'
    : !onRightChain ? 'Your wallet is not on ' + wantChain.label + '. Switch network, then try again.'
    : busy ? 'Waiting on the wallet…'
    : '';

  // ⭐ THE CONTRACT'S OWN REFUSALS, IN WORDS (2026-11-25). viem decodes them, but for a custom error its shortMessage
  //    is only: The contract function x reverted. The name (BelowMinBet, TimerExpired, ...) sits deeper in the error
  //    chain, so e.walk() finds it. Only the actions on this page can hit these: bet, approve, the claims, payouts.
  const TX_ERRORS = {
    BelowMinBet: () => 'Below the minimum: this game takes bets of at least ' + fmt(game.minBet, dec) + ' ' + sym + '.',
    GameOver: () => 'This game is over, so that is no longer possible.',
    TimerExpired: () => 'The timer has run out, so this game takes no more bets.',
    NotOpenYet: () => 'This game is not open for bets yet.',
    NotYours: () => 'That belongs to another wallet: switch to the wallet that placed it.',
    AlreadyDone: () => 'That has already been done.',
    NotYet: () => 'Not yet: try again a little later.',
    RoiNotReached: () => 'That bet has not reached its ROI yet.',
    SafeERC20FailedOperation: () => 'The ' + sym + ' transfer failed: check the balance and the approval.',
    NativeAmountMismatch: () => 'The amount sent did not match the bet.',
    InsufficientFee: () => 'The randomness fee was not covered.',
  };
  const explainTxError = (e) => {
    const hit = e && typeof e.walk === 'function' ? e.walk((x) => x && x.data && x.data.errorName) : null;
    const name = hit && hit.data && hit.data.errorName;
    if (name && TX_ERRORS[name]) { try { return TX_ERRORS[name](); } catch (_) { /* game not loaded yet: the name below */ } }
    if (name) return 'The game contract refused it (' + name + ').';
    return (e && (e.shortMessage || e.message)) || String(e);
  };

  async function run(what, fn) {
    setErr(''); setNote(''); setBusy(what);
    try {
      await fn();
      setNote(what + ' confirmed');
      await refresh();
    } catch (e) {
      // The contract's refusals in words (explainTxError above); anything else as the wallet or node said it.
      setErr(explainTxError(e));
    } finally { setBusy(''); }
  }

  // Embedded, this is one card among several: an 80px void reads as a broken page, so it stays tight.
  // This is the ONLY thing `embedded` changes, exactly as on Solana's GameDetail.
  const pad = embedded ? '20px' : '40px';

  if (loadError) {
    // Whoever mounts this owns the chrome, so the way back is theirs to render too.
    return <p style={{ color: 'var(--accent-red)', padding: pad + ' 0' }}>{loadError}</p>;
  }
  if (!game) {
    return <p style={{ color: 'var(--text-muted)', padding: pad + ' 0' }}>reading the chain…</p>;
  }

  return (
    <>

        {readOnly ? (
          <div style={{ border: '1px solid var(--border)', padding: '10px 14px', margin: '10px 0 0', fontSize: '12px', color: 'var(--text-secondary)' }}>
            <strong>V{v} CONTRACT.</strong> This game was played on {c.label}&apos;s earlier contract, before the game was
            redeployed. It is kept here as it was: no new bets, but anything still owed can be claimed.
          </div>
        ) : null}
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap', margin: '10px 0 18px' }}>
          <CoinTile chain={chain} v={v} gameId={game.id} address={game.token.address} symbol={sym || String(game.id)}
            style={{ width: '64px', height: '64px', borderRadius: '12px', overflow: 'hidden', background: 'var(--bg)',
              border: '1px solid var(--border)', flex: 'none', display: 'flex', alignItems: 'center',
              justifyContent: 'center', color: 'var(--accent)', fontFamily: 'var(--font-display)', fontSize: '22px' }} />
          <h1 style={{ fontFamily: 'var(--font-display)', fontSize: '38px', margin: 0 }}>
            GAME #{game.id}
            {/* The host's own label. Absent for games created straight against the contract and for
                every game that predates names, so it is an addition, never a replacement. */}
            {gameName ? (
              <span style={{ color: 'var(--text-muted)', fontSize: '24px' }}>{' · ' + gameName}</span>
            ) : null}
          </h1>
          <span style={{ fontSize: '18px', color: 'var(--accent)' }}>{sym}</span>
          {/* Same badges as the Solana title row. The helpers read snake_case Solana field
              names off a game row, so the BNB camelCase BigInts are adapted here rather than
              teaching the shared component about two chains — it is a presentation component
              and should stay one. */}
          <span style={{ display: 'inline-flex', gap: '6px', alignItems: 'center' }}>
            <TypeBadge kind={timerBadgeKind({ timer_mode: Number(game.timerMode) })} size={24} />
            <TypeBadge kind={modeBadgeKind({ salvador_mode: Number(game.salvadorMode) })} size={24} />
          </span>
          <span style={{ fontSize: '14px', color: PHASE_COLOR[phase.key] }}>{phase.label} · {phase.detail}</span>
        </div>

        {coinFlag ? (
          <div style={{ margin: '0 0 18px', padding: '12px 14px', border: '1px solid var(--accent-red)', fontSize: '13px', color: 'var(--text-secondary)', lineHeight: 1.6 }}>
            <b style={{ color: 'var(--accent-red)', letterSpacing: '0.05em' }}>⚠ UNCHECKED COIN.</b> {coinFlag}
          </div>
        ) : null}
        {/* Not for a game in the chain's own coin (Arc's USDC, Robinhood's WETH): that coin has no page here. */}
        {hasCoinPages && String(game.token.address).toLowerCase() !== String(c.nativeToken || c.wrapped || '').toLowerCase() ? (
          <div style={{ margin: '-8px 0 14px', fontSize: '14px', color: 'var(--text-secondary)', lineHeight: 1.6 }}>
            {coinDesc ? <div style={{ whiteSpace: 'pre-wrap', marginBottom: '4px' }}>{coinDesc}</div> : null}
            <a href={c.home + '/coin/' + String(game.token.address).toLowerCase()} style={{ color: 'var(--accent)', textDecoration: 'none', fontSize: '13px' }}>Coin page →</a>
          </div>
        ) : null}
        <WalletBar wallet={wallet} />

        {/* ── the three numbers someone actually came for ── */}
        {/* Same shape as the Solana page: a 3-up band, hairline-separated by a 1px gap over the
            border colour, then everything else demoted to a sidebar. */}
        <div className="grid-3-stack" style={{ gap: '1px', background: 'var(--border)', border: '1px solid var(--border)', margin: '18px 0 24px' }}>
          <div style={{ background: 'var(--bg-card)', padding: '20px', textAlign: 'center' }}>
            {/* ⛔ Derived from `now`, which is anchored to WALL-CLOCK ELAPSED since the chain
                reading — never from a counter that starts at page load. That mistake ran the
                clock at double speed and showed JACKPOT CLAIMABLE eight minutes early, which
                reverted a real transaction. See the note on `now` above. */}
            <div style={{ fontFamily: 'var(--font-display)', fontSize: '36px', marginBottom: '4px',
              color: phase.key === 'opening' ? 'var(--status-warn-fg)'
                : phase.key !== 'running' ? 'var(--text-muted)'
                : (Number(game.timerEnd) - now) < 60 ? 'var(--accent-red)' : 'var(--accent)' }}>
              {phase.key === 'running' ? countdown(Number(game.timerEnd) - now)
                : phase.key === 'opening' ? countdown(Number(game.opensAt) - now) : phase.label}
            </div>
            <div style={{ fontSize: '11px', color: 'var(--text-muted)', letterSpacing: '0.1em' }}>
              {phase.key === 'running' ? 'TIME REMAINING'
                : phase.key === 'opening' ? 'UNTIL IT OPENS' : (phase.detail || 'TIMER')}
            </div>
          </div>

          <div style={{ background: 'var(--bg-card)', padding: '20px', textAlign: 'center' }}>
            <div style={{ marginBottom: '4px', display: 'flex', alignItems: 'baseline', justifyContent: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <span style={{ fontFamily: 'var(--font-display)', fontSize: '36px', color: 'var(--text-primary)' }}>
                {game.jackpotClaimed
                  ? (settled ? fmt(BigInt(settled.final_jackpot), dec) : '—')
                  : fmt(game.jackpot, dec)}
              </span>
              {sym ? <span style={{ fontFamily: 'var(--font-display)', fontSize: '20px', color: 'var(--text-secondary)' }}>{sym}</span> : null}
            </div>
            {usd(game.jackpotClaimed ? settled && settled.final_jackpot : game.jackpot) ? (
              <div style={{ fontSize: '14px', color: 'var(--text-secondary)', marginBottom: '4px' }}>
                {usd(game.jackpotClaimed ? settled && settled.final_jackpot : game.jackpot)}
              </div>
            ) : null}
            <div style={{ fontSize: '11px', color: 'var(--text-muted)', letterSpacing: '0.1em' }}>{game.jackpotClaimed ? 'JACKPOT WON' : 'JACKPOT'}</div>
          </div>

          <div style={{ background: 'var(--bg-card)', padding: '20px', textAlign: 'center' }}>
            <div style={{ fontFamily: 'var(--font-display)', fontSize: '36px', color: 'var(--text-primary)', marginBottom: '4px' }}>
              {String(game.betCount)}
            </div>
            <div style={{ fontSize: '11px', color: 'var(--text-muted)', letterSpacing: '0.1em' }}>BETS PLACED</div>
          </div>
        </div>
        {/* ── the win ── */}
        {/* Shown to EVERYONE once a game is claimed, not only to the winner: the win page is
            public, it is the thing that gets shared, and a spectator finding it is the whole
            point. The winner additionally gets the button phrased as theirs. */}
        {game.jackpotClaimed ? (
          <div style={{ ...box, borderColor: 'var(--accent)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '14px', flexWrap: 'wrap' }}>
            <div>
              <span style={label}>{iWon ? 'YOU WON THIS GAME' : 'WON BY'}</span>
              {iWon ? null : <Addr value={game.lastBettor} chain={onChain} bot={houseBot} />}
            </div>
            {/* ⚠️ /win/bnb reads the CURRENT BSC contract only, so an earlier contract's game links to its own page. */}
            <Link href={c.home === '/bnb' && !v ? '/win/bnb/' + game.id : c.home + '/' + (v ? 'v' + v + '/' : '') + game.id}
              style={{ background: 'var(--accent)', color: '#000', padding: '10px 18px', textDecoration: 'none', fontWeight: 700, fontSize: '12px', letterSpacing: '0.08em' }}>
              {iWon ? 'SHARE YOUR WIN →' : 'SEE THE WIN CARD →'}
            </Link>
          </div>
        ) : null}

        <div className="grid-content-sidebar" style={{ gap: '24px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', minWidth: 0 }}>
            {/* ── tabs ── */}
            {/* Both tables were stacked, so a Salvador game showed two long lists at once and
                the bets you came for were below the fold. Same tabs as the Solana page. */}
            {/* ⚠️ The row renders for the LINK as well as for the tabs. Keyed only on
                salvadorMode, the referral link would have been invisible on every mode-0 game -
                a feature shipped behind a condition that has nothing to do with it. */}
            {game.salvadorMode > 0 || account ? (
              <div style={{ display: 'flex', gap: '0', borderBottom: '1px solid var(--border)', alignItems: 'center' }}>
                {(game.salvadorMode > 0 ? ['BETS', 'SALVATIONS'] : []).map((t) => (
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
                {/* ⭐ The other half of ?ref=. Only shown with a wallet connected, because the
                    link IS the address: there is nothing to share until we know who is sharing. */}
                {account ? (
                  <div
                    onClick={() => {
                      const url = window.location.origin + c.home + '/' + (v ? 'v' + v + '/' : '') + gameId + '?ref=' + account.toLowerCase();
                      // ⚠️ clipboard.writeText needs a secure context and can reject. The fallback
                      // keeps the link reachable on plain http, which is how staging is served.
                      const done = () => { setCopied(true); setTimeout(() => setCopied(false), 2000); };
                      if (navigator.clipboard && window.isSecureContext) {
                        navigator.clipboard.writeText(url).then(done).catch(() => window.prompt('Copy your referral link', url));
                      } else {
                        window.prompt('Copy your referral link', url);
                      }
                    }}
                    title="Anyone who bets after opening your link earns you 20% of the platform fees they pay"
                    style={{
                      marginLeft: 'auto', padding: '4px 12px', cursor: 'pointer', fontSize: '11px',
                      letterSpacing: '0.1em', color: copied ? 'var(--accent)' : 'var(--text-muted)',
                      transition: 'color 0.15s', userSelect: 'none',
                    }}
                  >{copied ? 'LINK COPIED' : 'REFERRAL LINK'}</div>
                ) : null}
              </div>
            ) : null}

        {/* ── salvations ── */}
        {game.salvadorMode > 0 && infoTab === 'SALVATIONS' ? (
          <div style={box}>
            {/* ⛔ THE COUNT COMES FROM CHAIN, THE ROWS COME FROM THE LEDGER, and they are allowed
                to disagree. salvations.length is however many the indexer has; game.salvadorCount
                is how many the contract actually paid. Heading the section with the row count
                printed "0 paid" on a game whose own panel two rows up said SAVES PAID 10 — a
                number that contradicts the same screen is worse than one that admits a gap. */}
            <span style={label}>
              SALVATIONS — {String(game.salvadorCount)} paid
              {Number(game.salvationPendingNum || 0) > 0 ? ', ' + String(game.salvationPendingNum) + ' AWAITING THE ROLL' : ''}
            </span>
            {salvationRows.length < Number(game.salvadorCount) ? (
              <p style={{ fontSize: '12px', color: 'var(--status-warn-fg)', marginTop: '8px' }}>
                Showing {salvationRows.length} of {String(game.salvadorCount)}.
                {chainRows
                  ? ' The rest cannot be reconstructed from chain state alone.'
                  : ' The rest are on chain but not in the ledger — the indexer was not running when they settled.'}
              </p>
            ) : null}
            {Number(game.salvadorMode) === 3 ? (
              <p style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '8px' }}>
                Insanity draws a tier on every save.
                <Tooltip>0.2% (50% chance), 0.5% (30%), 1.5% (15%), 10% (4.9%), 50% (0.1%). Same table as the FAQ.</Tooltip>
              </p>
            ) : null}
            <div style={{ overflowX: 'auto', marginTop: '10px' }}>
              <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: '520px' }}>
                <thead>
                  <tr style={{ textAlign: 'left', color: 'var(--text-muted)', fontSize: '10px', letterSpacing: '0.08em' }}>
                    <th style={cell}>#</th><th style={cell}>SAVIOUR</th><th style={cell}>BOUNTY %</th><th style={cell}>REWARD</th>
                  </tr>
                </thead>
                <tbody>
                  {salvationRows.length === 0 ? (
                    <tr><td style={{ ...cell, color: 'var(--text-muted)' }} colSpan={4}>No salvations yet.</td></tr>
                  ) : salvationRows.map((sv) => (
                    <tr key={sv.seq != null ? 's' + sv.seq : 'v' + sv.salvation_id}>
                      {/* ⭐ seq, not salvation_id: modes 1 and 2 have no salvation_id at all, so
                          this column was blank for them and every row shared a null React key. */}
                      <td style={cell}>{sv.seq != null ? sv.seq : sv.salvation_id}</td>
                      {/* Rows written before migration 004 have no saviour and cannot be
                          backfilled from the ledger — show the bet id, or a dash. Not an error. */}
                      <td style={cell}>
                        {sv.saviour ? <Addr value={sv.saviour} chain={onChain} bot={houseBot} /> : (sv.saviour_bet_id != null ? 'bet #' + sv.saviour_bet_id : '—')}
                        {sv.saved_bet_id != null
                          ? <span style={{ color: 'var(--text-muted)', fontSize: '11px' }}> saved #{sv.saved_bet_id}</span>
                          : null}
                      </td>
                      <td style={{ ...cell, color: sv.via_fallback ? '#f59e0b' : undefined }}>
                        {bountyPct(sv) != null
                          ? (bountyPct(sv) / 100).toFixed(1) + '%'
                          : 'rolling…'}
                        {sv.via_fallback ? (
                          <Tooltip>NO ROLL. The oracle did not answer in time, so this save paid the fixed fallback rate instead of drawing a tier.</Tooltip>
                        ) : null}
                      </td>
                      <td style={cell}>{sv.amount == null ? '—' : fmt(BigInt(sv.amount), dec) + ' ' + sym + usdParen(usd(sv.amount))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '8px' }}>
              {chainRows
                ? 'Reconstructed from chain state — who saved whom, and the rate this game pays. The '
                  + 'indexer has fewer rows than the contract says were paid, and the reward itself is '
                  + 'a share of the pool at the moment of the save, which lives in an event this page '
                  + 'does not read.'
                : 'Read from the indexer rather than the chain — the roll and the amount live in an '
                  + 'event, and this page does not read logs. If the indexer is stopped this list is '
                  + 'empty while everything else here keeps working.'}
            </p>
          </div>
        ) : null}
        {/* ── bets ── */}
        {Number(game.salvadorMode) === 0 || infoTab === 'BETS' ? (
        <div style={box}>
          <span style={label}>
            BETS — {String(game.betCount)} placed, {accumulating} {betsOver ? 'ended unmatured' : 'accumulating'}, {myMatured.length} matured
          </span>
          {/* ⭐ Solana's VIEW ON SOLSCAN, for an EVM game: the transaction that created it, or the contract. */}
          {c.explorer ? (
            <a href={createdTx ? c.explorer + '/tx/' + createdTx : c.explorer + '/address/' + c.game}
              target="_blank" rel="noopener noreferrer"
              style={{ fontSize: '11px', color: 'var(--accent)', textDecoration: 'none', letterSpacing: '0.08em', display: 'inline-block', marginBottom: '6px' }}>
              VIEW ON {String((c.viem && c.viem.blockExplorers && c.viem.blockExplorers.default && c.viem.blockExplorers.default.name) || 'EXPLORER').toUpperCase()}
            </a>
          ) : null}
          {myMatured.length ? (
            <p style={{ fontSize: '12px', color: 'var(--status-warn-fg)', marginTop: '8px' }}>
              {myMatured.length} bet(s) have reached their ROI. Paying one out is permissionless — the money
              goes to that bet&apos;s player whoever presses it.
              {' '}<strong>Until they are paid out they still count in the split:</strong> every new bet is
              divided {String(game.activeBetCount)} ways, not {accumulating}, and a matured bet keeps none
              of the extra — it is paid its target and the difference stays in the pool, which is the jackpot.
            </p>
          ) : null}
          <div style={{ overflowX: 'auto', marginTop: '10px' }}>
            <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: '760px' }}>
              <thead>
                <tr style={{ textAlign: 'left', color: 'var(--text-muted)', fontSize: '10px', letterSpacing: '0.08em' }}>
                  <th style={cell}>#</th><th style={cell}>PLAYER</th><th style={cell}>AMOUNT</th>
                  <th style={cell}>TARGET</th><th style={cell}>ACCRUED</th><th style={cell}>PROGRESS</th>
                  {/* Same position as Solana's: just before STATUS. */}
                  <th style={cell}>WHEN</th><th style={cell}>STATUS</th>
                </tr>
              </thead>
              <tbody>
                {bets.map((b) => {
                  const mine = account && b.player.toLowerCase() === account.toLowerCase();
                  // ⭐ ONE DECIMAL, COMPUTED IN BIGINT. The old value was integer division on
                  // wei, so every bet under 1% of its target read a flat 0 and two bets a
                  // long way apart looked identical. Scaling by 1000 before the divide keeps
                  // the tenth without ever converting a wei-scale BigInt to a float.
                  const progress = b.roiTarget > 0n
                    ? Number((b.accrued * 1000n) / b.roiTarget) / 10 : 0;
                  // Same bands as the Solana table: gold when it is nearly there, accent past
                  // halfway, muted below. The number is the thing people read; the colour just
                  // makes the table scannable without reading every row.
                  const progressColor = progress >= 90 ? '#f0c040'
                    : progress >= 50 ? 'var(--accent)' : 'var(--text-secondary)';
                  // ⭐ PREFER THE SALVATION PATH when one exists. reserveRoiWithSalvation pays this
                  // bet its ROI *and* credits the saviour; plain reserveRoi pays the ROI and the
                  // bounty is simply never created. One transaction either way, so there is no
                  // reason to take the lossy one.
                  const sav = salvationOpen ? saviourFor(bets, b) : null;
                  return (
                    <tr key={b.id} style={{ background: mine ? 'var(--bg-card-hover)' : 'transparent' }}>
                      <td style={cell}>{b.id}</td>
                      <td style={cell}><Addr value={b.player} chain={onChain} bot={houseBot} />{mine ? ' (you)' : ''}</td>
                      {/* ⭐ THE GROSS, as Solana shows it — what the player actually paid, so this
                          agrees with MIN BET in the game info above. netAmount is what survives the
                          platform and host fees and reads ~4% light against the stated minimum. */}
                      <td style={cell}>{fmt(grossOf(b), dec)}{usdLine(grossOf(b))}</td>
                      <td style={cell}>{fmt(b.roiTarget, dec)}{usdLine(b.roiTarget)}</td>
                      <td style={cell}>
                        {fmt(b.accrued, dec)}
                        {/* ⚠️ NOT A BUG, AND IT LOOKS EXACTLY LIKE ONE. A bet keeps taking its share
                            between maturing and being paid out, so a settled bet can show more
                            accrued than its target. It was paid the TARGET; the rest stayed in the
                            pool. Measured on BSC game 1: bet #1 accrued 0.002 against 0.00144. */}
                        {b.reserved && b.accrued > b.roiTarget ? (
                          <Tooltip>Paid {fmt(b.roiTarget, dec)} {sym}, its target. It kept accruing for the
                            moments between reaching that target and being paid out, and that
                            extra {fmt(b.accrued - b.roiTarget, dec)} {sym} stayed in the pool — it goes to
                            the jackpot.</Tooltip>
                        ) : null}
                      </td>
                      <td style={cell}>
                        {/* reserved bets are NOT matured by the contract definition
                            (matured = not yet reserved AND past target), so without this a paid-out
                            bet fell through to the percentage branch and displayed a raw 222.5%. */}
                        {b.matured || b.reserved
                          ? <span style={{ color: 'var(--accent)' }}>✓ ROI</span>
                          // Where it stopped, muted: a final figure, not one still climbing.
                          : betsOver
                            ? <span style={{ color: 'var(--text-muted)' }}>{progress.toFixed(1)}%</span>
                            : <span style={{ color: progressColor, fontWeight: 600 }}>{progress.toFixed(1)}%</span>}
                      </td>
                      <td style={{ ...cell, color: 'var(--text-muted)', fontSize: '12px' }}
                          title={fullWhen(betTimes[String(b.id)] && betTimes[String(b.id)].placed_at)}>
                        {fmtWhen(betTimes[String(b.id)] && betTimes[String(b.id)].placed_at)}
                      </td>
                      <td style={cell}>
                        {b.reserved ? (
                          <span style={{ color: 'var(--status-mute-fg)' }}>paid out{b.salvaged ? ' (salvaged)' : ''}</span>
                        ) : b.matured ? (
                          <button style={dim({ ...btnGhost, padding: '4px 9px', fontSize: '12px' }, !!blocker)}
                            disabled={!!blocker}
                            title={blocker || (sav
                              ? 'reserveRoiWithSalvation — pays this bet AND credits bet #' + sav.id + ' its bounty'
                              : 'reserveRoi — pays this bet its ROI, permissionlessly')}
                            onClick={() => run('payout', async () => (sav
                              ? reserveRoiWithSalvation(provider, account, game.id, b.id, sav.id, await salvationFee(game.salvadorMode, onChain), onChain)
                              : reserveRoi(provider, account, game.id, b.id, onChain)))}>
                            {busy === 'payout' ? 'paying…'
                              : sav ? 'pay out + save (#' + sav.id + ')' : 'pay out ' + fmt(b.roiTarget, dec)}
                          </button>
                        ) : betsOver ? (
                          <span style={{ color: 'var(--status-mute-fg)' }}
                            title="The timer ran out before this bet reached its ROI target. Nothing more can be added to it.">
                            ended unmatured
                          </span>
                        ) : (
                          <span style={{ color: 'var(--text-muted)' }}>accumulating</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
        ) : null}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', minWidth: 0 }}>
        {/* ── not open yet: the deployment's OPEN_DELAY ── */}
        {!readOnly && phase.key === 'opening' ? (
          <div style={box}>
            <span style={label}>PLACE A BET</span>
            <div style={{ fontSize: '14px', color: 'var(--text-secondary)', marginTop: '8px', lineHeight: 1.6 }}>
              Betting opens in <strong style={{ color: 'var(--accent)' }}>{countdown(Number(game.opensAt) - now)}</strong>.
              The host&apos;s pot is already in, and the full {countdown(Number(game.timerDuration))} timer starts at the opening.
            </div>
          </div>
        ) : null}
        {/* ── place a bet ── */}
        {!readOnly && phase.key === 'running' ? (
          <div style={box}>
            <span style={label}>PLACE A BET</span>
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', marginTop: '8px' }}>
              <input
                style={{ ...input, width: '180px' }}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder={fmt(game.minBet, dec) + ' min'}
                inputMode="decimal"
              />
              {/* What the typed bet is worth, or the minimum while nothing is typed. */}
              <span style={{ fontSize: '13px', color: 'var(--text-muted)' }}>
                {sym}{wei > 0n ? usdParen(usd(wei)) : usd(game.minBet) ? ' (min ' + usd(game.minBet) + ')' : ''}
              </span>
              {needsApproval && permit ? (
                // ⭐ ONE TRANSACTION. The approval travels as an off-chain signature in the
                // calldata, so there is no separate approve to mine. Still two wallet prompts
                // (a gasless signature, then the transaction) — the saving is a transaction, not
                // an interaction. For tokens with no permit at all (USDT, USDC, WBNB, CAKE,
                // BUSD — measured) the one-time blanket approval below is the real answer.
                <button
                  style={dim(btn, !!blocker || wei <= 0n || betTooBig || betTooSmall || gasShort)}
                  disabled={!!blocker || wei <= 0n || betTooBig || betTooSmall || gasShort}
                  title="This token supports EIP-2612, so no approve transaction is needed"
                  onClick={() => run('bet', () => placeBetWithPermit(provider, account, game.id, wei, game.token.address, permit, onChain))}
                >{busy === 'bet' ? 'betting…' : 'bet (no approval needed)'}</button>
              ) : needsApproval ? (
                // ⭐⭐ ONE APPROVAL PER SESSION, NOT ONE PER BET — and this is the closest EVM gets
                // to Solana's feel, so it is worth writing down WHY the step cannot simply go away.
                //
                // On Solana your signature on the transaction IS the authorisation to move your
                // tokens: the program moves them because you signed THAT transaction. On EVM the
                // game calls transferFrom on the TOKEN contract, and the token has no idea you
                // signed anything — it checks a standing allowance and nothing else. So an approval
                // must exist first. It is structural, not a design choice we made.
                //
                // The fix is therefore not to remove the step but to do it ONCE with a number big
                // enough to outlast the session, which is exactly what every EVM app does. The
                // first version approved one bet's worth, the second ten — both were wrong in the
                // same direction and each cost a signature the user should never have seen.
                //
                // Revoking is the same button with 0, from any wallet's token-approval screen.
                <button
                  style={dim(btn, !!blocker || balance <= 0n || gasShort)}
                  disabled={!!blocker || balance <= 0n || gasShort}
                  title={'Approves your whole ' + sym + ' balance once, so every bet after this is a single signature'}
                  onClick={() => run('approve', () => approve(provider, account, game.token.address, balance, onChain))}
                >{busy === 'approve' ? 'approving…' : 'approve ' + fmt(balance, dec) + ' — once, then just bet'}</button>
              ) : (
                <button
                  style={dim(btn, !!blocker || wei <= 0n || betTooBig || betTooSmall || gasShort)}
                  disabled={!!blocker || wei <= 0n || betTooBig || betTooSmall || gasShort}
                  title={payNative
                    ? 'Bets ' + sym + ' directly — one confirmation, no approval'
                    : isWrappedNative(game.token.address, onChain)
                      ? 'Wraps what this bet needs, then bets — two confirmations'
                      : undefined}
                  onClick={() => run('bet', async () => {
                    // ⭐ ONE TRANSACTION. The contract takes the value and wraps it itself, so there
                    //    is no wrap to sign and no allowance to grant.
                    if (payNative) return placeBet(provider, account, game.id, wei, wei, onChain);
                    // ⛔ Otherwise wrap the shortfall first: createGame and placeBet PULL an ERC-20,
                    //    so on a native game funded from an existing wrapper balance the tokens have
                    //    to be there before the contract reaches for them.
                    await ensureWrappedFor(provider, account, game.token.address, wei, onChain);
                    return placeBet(provider, account, game.id, wei, undefined, onChain);
                  })}
                >{busy === 'bet' ? 'betting…' : payNative ? 'bet ' + sym : 'bet'}</button>
              )}
              {/* ⭐ ALWAYS A WAY THROUGH. A permit can fail for reasons the page cannot see — a
                  token whose permit is a no-op, a wallet that signs a different domain, or a bug
                  of ours, which is what it was. The plain approval works on every ERC-20 and was
                  hidden exactly when it was needed, so it is offered alongside, not instead. */}
              {needsApproval && permit && !busy ? (
                <button
                  style={{ background: 'none', border: 'none', padding: 0, font: 'inherit',
                           fontSize: '12px', color: 'var(--text-muted)', textDecoration: 'underline',
                           cursor: balance > 0n ? 'pointer' : 'default', opacity: balance > 0n ? 1 : 0.5 }}
                  disabled={!!blocker || balance <= 0n || gasShort}
                  title={'Approves your whole ' + sym + ' balance once — use this if the signature bet fails'}
                  onClick={() => run('approve', () => approve(provider, account, game.token.address, balance, onChain))}
                >or approve once instead</button>
              ) : null}
              {account ? <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>balance {fmt((spend && spend.wraps ? spend.held + spend.native : spend && spend.reserve > 0n ? spend.held : balance), dec)} {sym}</span> : null}
              {betTooSmall ? (
                <span style={blockerNote}>
                  Below the minimum: this game takes bets of at least {fmt(game.minBet, dec)} {sym}.
                </span>
              ) : null}
              {betTooBig ? (
                <span style={blockerNote}>
                  Too much: about {fmt(spend.reserve, dec)} {sym} has to stay for gas, so the most you can
                  stake is {fmt(spend.spendable, dec)} {sym}.
                </span>
              ) : null}
              {gasShort ? (
                <span style={blockerNote}>
                  A bet in {sym} still needs about {gasCoinText(gasNeed.need, onChain, true)} {gasSym} for gas: on {c.label} the
                  gas is paid in {gasSym}, and this wallet holds {gasCoinText(gasNeed.have, onChain)}. Add a little {gasSym} to bet.
                </span>
              ) : null}
              {blocker ? <span style={blockerNote}>{blocker}</span> : null}
            </div>
          </div>
        ) : null}

        {/* ── salvador ── */}
        {salvadorOn ? (
          <div style={box}>
            <span style={label}>SALVADOR</span>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '16px', marginTop: '8px' }}>
              <div><span style={label}>MODE</span>{SALVADOR_MODES[Number(game.salvadorMode)]}</div>
              <div>
                <span style={label}>RATE</span>
                {Number(game.salvadorMode) === 1 ? pct(game.salvadorBps)
                  : Number(game.salvadorMode) === 2
                    ? pct(Math.min(Number(game.salvadorBps) + Number(game.salvadorStepBps) * Number(game.salvadorCount), Number(game.salvadorCapBps)))
                    : 'rolled per save'}
              </div>
              <div><span style={label}>SAVES PAID</span>{String(game.salvadorCount)}</div>
              {bountyNow !== null
                ? <div><span style={label}>A SAVE RIGHT NOW</span><strong>{fmt(bountyNow, dec)} {sym}</strong>{usdParen(usd(bountyNow))}</div>
                : null}
              {game.salvationPendingNum > 0n
                ? <div><span style={label}>ROLLING</span>{String(game.salvationPendingNum)} awaiting the oracle</div>
                : null}
            </div>
            {!salvationOpen ? (
              <p style={{ fontSize: '12px', color: 'var(--status-mute-fg)', marginTop: '10px' }}>
                Salvations close with the timer. No new bounty can be opened on this game.
              </p>
            ) : null}
            {missedBounties.length ? (
              <div style={{ marginTop: '12px', borderTop: '1px solid var(--border)', paddingTop: '12px' }}>
                <p style={{ fontSize: '12px', color: 'var(--status-warn-fg)', marginBottom: '8px' }}>
                  {missedBounties.length} bet(s) were paid out without their salvation being claimed. The
                  bounty is still open — but only until the timer runs out, and then never.
                </p>
                {missedBounties.map((b) => {
                  const sav = saviourFor(bets, b);
                  return (
                    <button key={b.id} style={{ ...dim(btn, !!blocker), marginRight: '8px', marginBottom: '8px' }} disabled={!!blocker}
                      onClick={() => run('salvation', async () =>
                        reserveRoiWithSalvation(provider, account, game.id, b.id, sav.id, await salvationFee(game.salvadorMode, onChain), onChain))}>
                      {busy === 'salvation' ? 'claiming…' : 'claim save: bet #' + sav.id + ' saved #' + b.id}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* ── claims ── */}
        {(phase.key === 'claimable' && isLastBettor) || myBounties.length ? (
          <div style={box}>
            <span style={label}>YOU CAN CLAIM</span>
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '8px' }}>
              {phase.key === 'claimable' && isLastBettor ? (
                <button style={dim(btn, !!blocker)} disabled={!!blocker}
                  onClick={() => run('jackpot', () => claimJackpot(provider, account, game.id, onChain))}>
                  {busy === 'jackpot' ? 'claiming…' : 'claim jackpot ' + fmt(game.jackpot, dec) + ' ' + sym + usdParen(usdNow(game.jackpot))}
                </button>
              ) : null}
              {myBounties.map((b) => (
                <button key={b.id} style={dim(btn, !!blocker)} disabled={!!blocker}
                  onClick={() => run('bounty', () => claimBounty(provider, account, game.id, b.id, onChain))}>
                  claim bounty on #{b.id} — {fmt(b.bountyOwed, dec)} {sym}{usdParen(usdNow(b.bountyOwed))}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {note ? <p style={{ color: 'var(--status-open-fg)', fontSize: '13px' }}>{note}</p> : null}
        {err ? <p style={{ color: 'var(--accent-red)', fontSize: '13px', wordBreak: 'break-word' }}>{err}</p> : null}

          {/* ── game info ── */}
          {/* The reference numbers. Present on the old page as an eleven-cell grid competing with
              the jackpot for attention; here they are a list you consult, not a wall you parse. */}
          <div style={box}>
            <span style={label}>GAME INFO</span>
            <div style={{ display: 'grid', gap: '10px', marginTop: '10px', fontSize: '13px' }}>
              <div><span style={label}>POOL</span>{fmt(game.poolBalance, dec)} {sym}{usdParen(usd(game.poolBalance))}</div>
              <div><span style={label}>RESERVED</span>{fmt(game.reservedBalance, dec)} {sym}{usdParen(usd(game.reservedBalance))}</div>
              {game.pendingBountyMax > 0n
                ? <div><span style={label}>BOUNTY CEILING</span>{fmt(game.pendingBountyMax, dec)} {sym}</div> : null}
              <div><span style={label}>MIN BET</span>{fmt(game.minBet, dec)} {sym}{usdParen(usd(game.minBet))}</div>
              <div><span style={label}>ROI TARGET</span>{pct(game.roiBps)}</div>
              <div><span style={label}>HOST FEE</span>{pct(game.hostFeeBps)}</div>
              <div><span style={label}>PLATFORM FEE</span>{pct(game.platformFeeBps)}</div>
              <div>
                <span style={label}>TIMER MODE</span>
                {Number(game.timerMode) === 0
                  ? 'resets to ' + countdown(game.timerDuration) + ' per bet'
                  : 'adds ' + countdown(game.timeIncrement) + ' per bet'}
              </div>
              <div>
                <span style={label}>SALVADOR</span>
                {SALVADOR_MODES[Number(game.salvadorMode)]}
                {Number(game.salvadorMode) === 1 ? ' at ' + pct(game.salvadorBps) : null}
                {Number(game.salvadorMode) === 2
                  ? ' ' + pct(game.salvadorBps) + ' +' + pct(game.salvadorStepBps) + ' cap ' + pct(game.salvadorCapBps) : null}
              </div>
              {/* ⭐ THE TOKEN, COPYABLE. Same row Solana's game card carries (GameDetail.js:1130):
                  the one thing on this page a person actually needs to take somewhere else, and
                  there was previously no way to get it except selecting it out of a BscScan link. */}
              <div>
                <span style={label}>TOKEN</span>
                <CopyAddr value={game.token.address} title="Click to copy the token address" />
              </div>
              <div><span style={label}>LAST BETTOR</span><Addr value={game.lastBettor} chain={onChain} bot={houseBot} /></div>
              <div><span style={label}>HOST</span><Addr value={game.host} chain={onChain} /></div>
              {/* ⭐ THIS GAME IN OUR WALLET: Solana's "NEED X? BET WITH SOL IN OUR WALLET" (GameDetail.js), through the bot's
                  EVM game link <chain>_g<id>. On every game here, not only on coin games as on Solana: the wallet's own
                  list shows the newest ten, so this is how an older game is reached from Telegram. */}
              {(() => {
                const sym = symbolOf(game.token, onChain);
                const native = (c.viem && c.viem.nativeCurrency && c.viem.nativeCurrency.symbol) || 'ETH';
                const own = [c.nativeToken, c.wrapped].filter(Boolean).map((a) => String(a).toLowerCase());
                const nativeGame = own.includes(String(game.token.address).toLowerCase());
                return (
                  <div>
                    <span style={label}>{readOnly || nativeGame || !sym ? 'IN TELEGRAM' : `NEED ${sym}?`}</span>
                    {/* An earlier contract's game opens as <chain>_g<id>v<v>, read-only in the wallet too. */}
                    <a href={walletBotLink(`${chain}_g${gameId}${v ? 'v' + v : ''}`)} target="_blank" rel="noopener noreferrer"
                      style={{ color: 'var(--accent)', fontWeight: 600, textDecoration: 'none' }}>
                      {readOnly ? 'OPEN IN OUR WALLET →' : nativeGame || !sym ? 'BET FROM OUR WALLET →' : `BET WITH ${native} IN OUR WALLET →`}
                    </a>
                  </div>
                );
              })()}
            </div>
          </div>
          </div>
        </div>

    </>
  );
}
