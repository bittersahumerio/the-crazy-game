'use client';
// ─────────────────────────────────────────────────────────────────────────────────────────────
// /launch/arbitrum — Launch a coin on THE CRAZY GAME'S OWN LAUNCHPAD (TcgLaunchpad, ARBITRUM ONE) and start its game,
// in ONE sequence. Built 2026-11-25 as a Clanker copy of /launch/base; switched 2026-11-26 to our own bonding curve
// (lib/tcgLaunchpad.js), because Clanker's site dropped Arbitrum and nothing else launches coins there.
//
//   form (coin + bot + game)  →  launch  →  bot funded  →  4% tier  →  game  →  done
//
// ⭐ WHERE OUR CURVE DIFFERS FROM CLANKER:
//    · one payable call, TcgLaunchpad.create, value = the dev buy, made in the same transaction, so nobody buys ahead
//      of the creator; no launch fee
//    · a pump.fun-style bonding curve on the launchpad itself, no pool and no graduation (v1): the curve IS the market,
//      the coin page's trade box buys and sells on it, and it holds at most ETH_CAP of real ETH per coin
//    · fees in ETH on every trade: CREATOR_FEE_BPS to the coin's fee recipient (its BOT, named in the launch, or the
//      creator for a coin alone) + PLATFORM_FEE_BPS to the treasury; they build up on the launchpad, claimFees pays
//    · no anti-sniper window, so the min bet is priced from the curve right after the launch
//    · the coin's address is a CREATE from the launchpad, known once the launch is simulated: the record is keyed by
//      a launch id, as with Clanker
//
// ⭐ THE MIN BET IS SET FOR YOU: the contract's MIN_BET_NATIVE (0.00024 ETH; 0.00048 for Insanity) worth of the coin
//    at its curve price (quoteBuy). ⛔ THE GAME CONTRACT CANNOT PRICE A CURVE COIN (it has no V2 pair), SO IT ENFORCES
//    NO FLOOR AT ALL ON ONE (CrazyGame.sol createGame: "nothing at all where the token has no price"). This page is
//    the floor: the min bet, and the dev buy that becomes the pot — 0.0065 ETH, or 0.012 ETH for Insanity, whose pot
//    must cover 0.01 ETH (operator, 2026-10-05).
//
// ⛔ THE COIN IS THE IRREVERSIBLE PART. Every check that can run before it runs before it. Anything that fails AFTER
//    the coin exists drops into the WAITING ROOM below, where the host finishes the game instead of holding a coin
//    with none.
// ─────────────────────────────────────────────────────────────────────────────────────────────
import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { decodeEventLog, formatUnits } from 'viem';
import Navbar from '@/components/Navbar';
import Tooltip from '@/components/Tooltip';
import WalletBar from '@/components/bnb/WalletBar';
import CreateGame from '@/components/chain/CreateGame';
import { CopyAddr } from '@/components/bnb/ui';
import { useEvmWallet } from '@/lib/evmWallet';
import {
  chainOf, clientFor, fmt, balanceOfToken, tokenInfo, approve, createGame, gameCount, allowanceOf, ABI, salvadorBandsOf,
  vrfAvailable, STAGING,
} from '@/lib/bnbGame';
import { parseEth, oneLink, webImage, sendEth } from '@/lib/clanker';
import {
  LAUNCHPAD, SUPPLY, terms as readTerms, launchOnCurve, quoteCoinForEth, explorerTokenUrl, errorNameOf,
} from '@/lib/tcgLaunchpad';

const CHAIN = 'arbitrum';
// ⭐ STAGE 2 SINCE 2026-11-26 (the operator's rule: a new pad launches a coin alone first, tested live, THEN the game).
//    Stage 1 passed live the same day (NEWPAD: launch, buy, sell back). false = the coin and its dev buy only: no bot, no
//    tier, no game, and the creator receives the trading fees. true = Base's flow: the coin's bot is its fee recipient
//    (arbitrum-bot plays it, arbitrum-sweep hands the fees to the launcher when the game is over), 4% tier, the game.
const WITH_GAME = true;
// The launchpad's terms as deployed (2026-11-26, deploy-launchpad-arbitrum.sh), shown until the contract's own reads land.
const TERMS_DEPLOYED = {
  vEth: 1_500_000_000_000_000_000n, vTok: 1_073_000_000n * 10n ** 18n, cap: 10n ** 18n, creatorFeeBps: 100, platformFeeBps: 50,
};
// create + the dev buy, measured on an Arbitrum fork: 950,344 gas as executed; the margin is Arbitrum's L1 share.
const LAUNCH_GAS = 1_300_000n;
const API = process.env.NEXT_PUBLIC_API_URL || '';

// ⭐ THE DEV-BUY FLOORS (operator, 2026-10-05): 0.0065 ETH lets a 20% ROI clear the contract's anti-farm gate at the
//    0.00024 minimum bet; an Insanity pot must cover the 0.01 ETH Insanity pool after fees, so 0.012.
const MIN_DEV_BUY_WEI = 6_500_000_000_000_000n;
const MIN_DEV_BUY_INSANITY_WEI = 12_000_000_000_000_000n;
const MIN_BET_ABI = [
  { type: 'function', name: 'MIN_BET_NATIVE', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'MIN_BET_NATIVE_INSANITY', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
];
// The deployed values (0.00024 / 0.00048 ETH), used until the reads land — so a failed read never lowers a floor.
const MIN_BET_NATIVE_DEPLOYED = 240_000_000_000_000n;
const MIN_BET_INSANITY_DEPLOYED = 480_000_000_000_000n;
// The Insanity pool the deployed game demands of a coin it CAN price (0.01 ETH, deploy-base.sh): the waiting room
// holds a curve coin's game to the same, priced off the coin's curve.
const INSANITY_POOL_WEI = 10_000_000_000_000_000n;

// ⚠️ THE BOT'S NUMBERS ARE THE INDEXER'S (indexer/.env.base, read by base-bot): it never spends below its gas floor and
//    never buys with less than REFUEL_MIN above it. Two services again — defaults kept in step. Base's are Robinhood's
//    (operator, 2026-10-05: same minimum bet, same coin-bot numbers).
const BOT_SEED_ETH = process.env.NEXT_PUBLIC_ARBITRUM_BOT_GAS_FLOOR || '0.00015';
const BOT_REFUEL_MIN_ETH = process.env.NEXT_PUBLIC_ARBITRUM_BOT_REFUEL_MIN || '0.00025';

const DESCRIPTION_MAX = 500;   // Solana's launch limit, as on every launch page here
// Every coin here has the same supply, 1 billion (lib/tcgLaunchpad SUPPLY), for the "% of supply" line.
// ⛔ The dev buy is the curve's first trade, and a curve holds at most its cap (1 ETH) of real ETH: at most half of it
//    here, so a launch never hands the whole curve to its creator.
const MAX_DEV_BUY_WEI = 5n * 10n ** 17n;

// ⭐ THE SAME ROSTER AND WORDING AS /launch/arc, /launch/bnb and /launch/robinhood.
const BOTS = [
  ['asap', 'MacBet — bets all it has, as soon as it can'],
  ['stall', 'Betty — holds the clock, outbids late'],
  ['never', 'Stringer Bet — never outbids itself, takes the w'],
];
const BOT_NAME = { asap: 'MacBet', stall: 'Betty', never: 'Stringer Bet' };
const POLICIES = [
  ['burn', 'BURN — profit is burned (deflation for holders)'],
  ['pay_host', 'PAY ME — profit is sent to your wallet'],
  ['reinvest', 'REINVEST — profit becomes more betting fuel'],
];
const POLICY_HINT = {
  burn: 'Winnings are burned. If the bot wins the whole jackpot, your initial deposit is returned to you and only the rest is burned.',
  pay_host: 'All of the bot’s winnings come to your wallet, including the full jackpot if it wins. Nothing is burned.',
  reinvest: 'Winnings stay with the bot as betting fuel instead of being burned or paid out, so it keeps playing longer. If it wins the jackpot, all of it comes to your wallet.',
};

// The launchpad's refusals, in words (contracts/TcgLaunchpad.sol errors).
const LAUNCHPAD_REFUSALS = {
  BadParams: 'The launchpad refused the coin: a name is at most 32 bytes, a ticker at most 10, and the picture link and description must be shorter.',
  CapReached: 'That dev buy would take the coin’s curve past its 1 ETH cap. Buy less.',
  Slippage: 'The price moved before your transaction landed, past the 3% limit.',
  ZeroAmount: 'That amount buys nothing. Use a bigger dev buy.',
  SoldOut: 'The curve does not have that many coins left.',
};

function explain(e, coinExists) {
  const raw = String((e && (e.shortMessage || e.message)) || e || '');
  const msg = raw.toLowerCase();
  if (msg.includes('user rejected') || msg.includes('user denied') || msg.includes('rejected the request')) {
    return coinExists ? 'Cancelled in your wallet.' : 'Cancelled in your wallet. Nothing was launched.';
  }
  if (msg.includes('insufficient funds')) return coinExists ? 'Not enough ETH for the gas.' : 'Not enough ETH for the gas. Nothing was launched.';
  // ⚠️ viem's shortMessage never names a contract's custom error: errorNameOf digs it out (c7a4b94, the game page).
  const said = LAUNCHPAD_REFUSALS[errorNameOf(e)];
  if (said) return coinExists ? said : said + ' Nothing was launched.';
  return raw || (coinExists ? 'That step failed.' : 'The launch failed. Nothing was launched.');
}

async function api(action, body) {
  const r = await fetch('/launchpad/arbitrum/' + action, body === undefined ? undefined : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, ...j };
}

function gameIdFrom(rc, game) {
  for (const log of (rc && rc.logs) || []) {
    if (String(log.address).toLowerCase() !== String(game).toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: ABI, data: log.data, topics: log.topics });
      if (ev.eventName === 'GameCreated') return Number(ev.args.gameId);
    } catch (_) { /* another event from the same contract */ }
  }
  return null;
}

const pctToBps = (v) => BigInt(Math.round(parseFloat(v) * 100));
const pct = (part, whole) => (whole > 0n ? (Number((part * 10000n) / whole) / 100).toFixed(2) + '%' : '—');
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

export default function LaunchArbitrumPage() {
  const c = chainOf(CHAIN);
  const wallet = useEvmWallet(CHAIN);
  const { provider, account, onChain: onRightChain, wantChain } = wallet;

  const [phase, setPhase] = useState('form');        // form | waiting | done
  const EMPTY = {
    name: '', symbol: '', description: '', websiteMode: 'none', website: '', twitter: '', telegram: '',
    devBuy: '', botFuel: '', bot: 'stall', winningsPolicy: 'pay_host',
    // ── the game, started on the same coin in the same sequence ── (salvadorMode 3 = Insanity, Base has VRF)
    roiPct: '100', hostFeePct: '1', timerMode: 'cumulative', timerMin: '60', timeIncrementMin: '5',
    salvadorMode: '1', salvadorBps: '1', salvadorStepBps: '0.2', salvadorCapBps: '2.5',
    allow5: false,
  };
  const [form, setForm] = useState(EMPTY);
  const [image, setImage] = useState(null);
  const [imagePreview, setImagePreview] = useState('');
  const [pin, setPin] = useState(null);
  const [held, setHeld] = useState(null);            // ETH, wei
  const [paidWei, setPaidWei] = useState(null);
  const [errors, setErrors] = useState({});
  const [step, setStep] = useState('');
  const [error, setError] = useState('');
  const [predicted, setPredicted] = useState('');
  const [rec, setRec] = useState(null);              // the server's launch record, public fields
  const [tier, setTier] = useState({ state: 'idle', msg: '' });   // idle | writing | ok | unavailable | error
  const [allow5, setAllow5] = useState(false);
  const [deposit, setDeposit] = useState('');
  const [game, setGame] = useState(null);
  const [unfinished, setUnfinished] = useState([]);
  const [botInfo, setBotInfo] = useState(null);      // { address, bot, winningsPolicy }
  const [botBal, setBotBal] = useState(null);        // ETH, wei
  const [setupBusy, setSetupBusy] = useState('');
  const [setupErr, setSetupErr] = useState('');
  const [fuelMore, setFuelMore] = useState('');
  const [tokensOut, setTokensOut] = useState(null);  // what the dev buy got, from the launch receipt
  // The waiting room's floors, priced off the coin's pool (CreateGame pricedFloor): the contract cannot price it.
  const [pricedFloor, setPricedFloor] = useState(null);
  // The contract's minimum bets in ETH wei, and whether this chain can roll Insanity's die (null = not known yet).
  const [minBetNative, setMinBetNative] = useState(MIN_BET_NATIVE_DEPLOYED);
  const [minBetInsanity, setMinBetInsanity] = useState(MIN_BET_INSANITY_DEPLOYED);
  const [vrfOk, setVrfOk] = useState(null);
  // The launchpad's terms, read off the contract (the deployed values until then).
  const [lp, setLp] = useState(TERMS_DEPLOYED);
  useEffect(() => { readTerms().then(setLp).catch(() => {}); }, []);
  useEffect(() => {
    if (!c.game) return;
    const pub = clientFor(CHAIN);
    pub.readContract({ address: c.game, abi: MIN_BET_ABI, functionName: 'MIN_BET_NATIVE' })
      .then((v) => { if (BigInt(v) > MIN_BET_NATIVE_DEPLOYED) setMinBetNative(BigInt(v)); }).catch(() => {});
    pub.readContract({ address: c.game, abi: MIN_BET_ABI, functionName: 'MIN_BET_NATIVE_INSANITY' })
      .then((v) => { if (BigInt(v) > MIN_BET_INSANITY_DEPLOYED) setMinBetInsanity(BigInt(v)); }).catch(() => {});
    vrfAvailable(CHAIN).then(setVrfOk).catch(() => {});
  }, [c.game]);
  // Anyone who had Insanity selected when the chain says it cannot roll is moved off it.
  useEffect(() => {
    if (vrfOk === false) setForm((f) => (f.salvadorMode === '3' ? { ...f, salvadorMode: '1' } : f));
  }, [vrfOk]);
  const sMode = Number(form.salvadorMode);
  const insanity = sMode === 3;
  // Stage 1: from 0.0005 ETH — the dev buy is the creator's own first coins; there is no pot yet.
  const minDevBuy = !WITH_GAME ? 500_000_000_000_000n : insanity ? MIN_DEV_BUY_INSANITY_WEI : MIN_DEV_BUY_WEI;
  const minBetWei = insanity ? minBetInsanity : minBetNative;
  const bands = salvadorBandsOf(CHAIN);

  const set = (k, transform) => (e) => {
    const v = transform ? transform(e.target.value) : e.target.value;
    setForm((f) => ({ ...f, [k]: v }));
    setErrors((x) => ({ ...x, [k]: null }));
  };

  useEffect(() => {
    fetch('/launchpad/pin-bnb').then((r) => r.json())
      .then((j) => setPin({ pinning: !!j.pinning, maxImageBytes: j.maxImageBytes || 5242880, accepts: j.accepts || [] }))
      .catch(() => setPin({ pinning: false, maxImageBytes: 0, accepts: [] }));
  }, []);

  useEffect(() => {
    let live = true;
    const read = async () => {
      try {
        const pub = clientFor(CHAIN);
        const [block, f] = await Promise.all([pub.getBlock(), pub.estimateFeesPerGas()]);
        if (live) setPaidWei(BigInt(block.baseFeePerGas || 0n) + BigInt(f.maxPriorityFeePerGas || 0n));
      } catch (_) { /* keep the last reading */ }
    };
    read();
    const t = setInterval(read, 15000);
    return () => { live = false; clearInterval(t); };
  }, []);

  const refreshWallet = useCallback(async () => {
    if (!account || !onRightChain) { setHeld(null); return; }
    try { setHeld(BigInt(await clientFor(CHAIN).getBalance({ address: account }))); } catch (_) { /* the preview shows dashes */ }
  }, [account, onRightChain]);

  useEffect(() => { refreshWallet(); }, [refreshWallet]);

  // ⭐ COME BACK TO A LAUNCH whose game did not get created — the waiting room finishes it.
  useEffect(() => {
    if (phase !== 'form' || !account || !onRightChain) { setUnfinished([]); return; }
    let live = true;
    fetch('/launchpad/arbitrum/unfinished?creator=' + account)
      .then((r) => r.json()).then((j) => { if (live) setUnfinished(j.launches || []); })
      .catch(() => {});
    return () => { live = false; };
  }, [phase, account, onRightChain]);

  useEffect(() => () => { if (imagePreview) URL.revokeObjectURL(imagePreview); }, [imagePreview]);

  function pickImage(e) {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    const accepts = (pin && pin.accepts) || [];
    if (accepts.length && !accepts.includes(f.type)) { setErrors((x) => ({ ...x, image: 'PNG, JPG, GIF or WEBP only' })); return; }
    if (pin && pin.maxImageBytes && f.size > pin.maxImageBytes) {
      setErrors((x) => ({ ...x, image: `Up to ${Math.floor(pin.maxImageBytes / 1048576)}MB` })); return;
    }
    if (imagePreview) URL.revokeObjectURL(imagePreview);
    setImage(f); setImagePreview(URL.createObjectURL(f));
    setErrors((x) => ({ ...x, image: null }));
  }

  const devBuy = parseEth(form.devBuy);
  const botFuel = parseEth(form.botFuel);
  const seed = parseEth(BOT_SEED_ETH) || 0n;
  const refuelMin = parseEth(BOT_REFUEL_MIN_ETH) || 0n;
  const gas = c.gas || {};
  // ⚠️ THE WHOLE SEQUENCE'S GAS, not just the launch: the launch, funding the bot, the pot's approval and createGame.
  const expectedGasWei = paidWei === null ? null
    : paidWei * (LAUNCH_GAS + (WITH_GAME ? BigInt(gas.create || 0n) + BigInt(gas.approve || 0n) + 40000n : 0n));
  // What has to stay for gas: twice the expected cost, because a wallet asks for its bound, not its estimate.
  const reserve = expectedGasWei === null ? null : expectedGasWei * 2n;
  const provision = WITH_GAME ? seed + (botFuel || 0n) : 0n;   // stage 1: no bot to fund
  // ⭐ HOW MANY BETS THE FUEL IS (operator, 2026-10-06: game #2 ended after Betty's 4 bets on 0.001 ETH, and nothing on
  //    Base trades a fresh coin to refill her). One bet costs the minimum bet in ETH, the curve's fees on the buy, and
  //    the bet's own gas (the indexer's BNB_BOT_BET_GAS_UNITS, 300k). An estimate: the curve's price moves as she buys.
  const perBetWei = (minBetWei * BigInt(10_000 + lp.creatorFeeBps + lp.platformFeeBps)) / 10_000n + (paidWei === null ? 0n : 300_000n * paidWei);
  const fuelBets = botFuel && botFuel > 0n && perBetWei > 0n ? botFuel / perBetWei : 0n;
  const maxSpend = held === null || reserve === null ? null : (held > reserve ? held - reserve : 0n);

  function validate() {
    const e = {};
    const name = form.name.trim();
    const symbol = form.symbol.trim();
    if (name.length < 3 || name.length > 30) e.name = 'Name must be 3-30 characters — it also names the game';
    if (symbol.length < 1 || symbol.length > 10) e.symbol = 'Ticker must be 1-10 characters';
    // ⛔ The launchpad counts BYTES (name ≤ 32, ticker ≤ 10): an emoji is 4 of them.
    const bytes = (x) => new TextEncoder().encode(x).length;
    if (!e.name && bytes(name) > 32) e.name = 'Too long once written: at most 32 bytes (an emoji counts as 4)';
    if (!e.symbol && bytes(symbol) > 10) e.symbol = 'Too long once written: at most 10 bytes (an emoji counts as 4)';
    if (!image) e.image = 'Pick an image — it is written into the coin';
    if (form.description.length > DESCRIPTION_MAX) e.description = `Up to ${DESCRIPTION_MAX} characters`;
    if (form.websiteMode === 'custom' && !form.website.trim()) e.website = 'Enter your site, or pick another option';
    for (const k of ['website', 'twitter', 'telegram']) {
      if (k === 'website' && form.websiteMode !== 'custom') continue;
      if (!oneLink(form[k])) e[k] = 'One full link, starting https:// — it cannot be changed after launch';
    }

    if (devBuy === null) e.devBuy = 'A number of ETH, e.g. 0.01';
    else if (devBuy < minDevBuy) {
      e.devBuy = insanity
        ? `An Insanity game needs a dev buy of at least ${fmt(minDevBuy, 18, 6)} ETH — its pot must cover the 0.01 ETH Insanity pool`
        : `Minimum dev buy is ${fmt(minDevBuy, 18, 6)} ETH — it becomes the prize pool`;
    } else if (devBuy > MAX_DEV_BUY_WEI) e.devBuy = `Up to ${fmt(MAX_DEV_BUY_WEI, 18, 6)} ETH here: a coin’s curve holds at most ${fmt(lp.cap, 18, 6)} ETH in all`;
    if (botFuel === null) e.botFuel = 'A number of ETH, e.g. 0.002';
    // ⚠️ Not a contract rule, and the symptom would be silence: under REFUEL_MIN above its floor the bot never buys,
    //    so it holds the money, logs out-of-fuel, and never bets. Same check as every launch page here.
    else if (botFuel > 0n && botFuel < refuelMin) {
      e.botFuel = `Under ${fmt(refuelMin, 18, 6)} ETH the bot buys nothing — it never spends below its gas floor. Use at least ${fmt(refuelMin, 18, 6)}, or 0 to skip`;
    }
    if (!e.devBuy && !e.botFuel && devBuy !== null && maxSpend !== null && devBuy + provision > maxSpend) {
      e.devBuy = `The dev buy, the bot's ${fmt(provision, 18, 6)} ETH and the gas come to more than you hold (${fmt(held || 0n, 18, 6)} ETH). The most you can dev-buy is ${fmt(maxSpend > provision ? maxSpend - provision : 0n, 18, 6)}`;
    }

    // ── the game: the contract's bounds, and the launch floors every launch page here carries ──
    const roi = parseFloat(form.roiPct);
    if (insanity) { if (!(roi >= 50 && roi <= 150)) e.roiPct = 'Insanity games need ROI between 50% and 150%'; }
    else if (!(roi >= 20 && roi <= 100)) e.roiPct = 'ROI must be 20-100%';
    const hf = parseFloat(form.hostFeePct);
    if (!(hf >= 1 && hf <= 5)) e.hostFeePct = 'Host fee must be 1-5%';
    // "Floors are about the coin, not the game": a launch that resolves in minutes gives nobody time to find it.
    const tm = parseFloat(form.timerMin);
    if (!(tm >= 20 && tm <= 1440)) e.timerMin = 'A launch timer is 20-1440 minutes';
    if (form.timerMode === 'cumulative') {
      const ti = parseFloat(form.timeIncrementMin);
      if (!(ti >= 5 && ti <= 120)) e.timeIncrementMin = 'Each bet adds 5-120 minutes';
    }
    const sb = parseFloat(form.salvadorBps);
    if (sMode === 1 && !(sb >= bands.fixed[0] && sb <= bands.fixed[1])) e.salvadorBps = `${bands.fixed[0]}-${bands.fixed[1]}%`;
    if (sMode === 2) {
      const st = parseFloat(form.salvadorStepBps), cp = parseFloat(form.salvadorCapBps);
      if (!(sb >= bands.base[0] && sb <= bands.base[1])) e.salvadorBps = `${bands.base[0]}-${bands.base[1]}%`;
      if (!(st >= bands.step[0] && st <= bands.step[1])) e.salvadorStepBps = `${bands.step[0]}-${bands.step[1]}%`;
      if (!(cp >= bands.cap[0] && cp <= bands.cap[1])) e.salvadorCapBps = `${bands.cap[0]}-${bands.cap[1]}%`;
    }
    if (insanity && vrfOk !== true) e.salvadorMode = 'Could not confirm that this chain can roll Insanity’s die. Pick another Salvador mode or reload';
    setErrors(e);
    return Object.keys(e).length === 0;
  }

  // ── the tier ──────────────────────────────────────────────────────────────────────────────────
  async function requestTier(token) {
    setTier({ state: 'writing', msg: '' });
    const r = await api('tier', { token });
    if (r.ok) { setTier({ state: 'ok', msg: '' }); return true; }
    setTier({ state: r.status === 503 ? 'unavailable' : 'error', msg: r.error || 'the tier could not be written' });
    return false;
  }

  const refreshSetup = useCallback(async (record) => {
    if (!record || !record.token) return;
    try {
      const b = await fetch(`/launchpad/arbitrum/bot?token=${record.token}`).then((r) => r.json()).catch(() => null);
      setBotInfo(b && b.address ? b : null);
      if (b && b.address) setBotBal(BigInt(await clientFor(CHAIN).getBalance({ address: b.address })));
    } catch (_) { /* the panel shows what it has */ }
  }, []);

  async function fuelBot(record, wei) {
    setSetupErr(''); setSetupBusy('fueling');
    try {
      const b = await fetch(`/launchpad/arbitrum/bot?token=${record.token}`).then((r) => r.json());
      if (!b.address) throw new Error('this coin has no bot');
      await sendEth(provider, account, b.address, wei, CHAIN);
      setFuelMore('');
    } catch (e) {
      setSetupErr(explain(e, true) || 'the fuel could not be sent');
    } finally { setSetupBusy(''); refreshSetup(record); }
  }

  async function enterWaitingRoom(record) {
    setRec(record);
    setPhase('waiting');
    setGame(null);
    refreshSetup(record);
    try {
      const [bal, info] = await Promise.all([
        balanceOfToken(record.token, record.creator, CHAIN), tokenInfo(record.token, CHAIN)]);
      const whole = BigInt(bal) / 10n ** BigInt(info.decimals || 18);
      setDeposit(whole > 0n ? whole.toString() : '');
      // ⭐ THE SAME FLOORS THE SEQUENCE SETS, for the form to prefill and enforce: the contract checks none of them here.
      const [n, ins, pool] = await Promise.all([
        quoteCoinForEth(record.token, minBetNative, CHAIN), quoteCoinForEth(record.token, minBetInsanity, CHAIN),
        quoteCoinForEth(record.token, INSANITY_POOL_WEI, CHAIN)]);
      const units = (x) => (x > 0n ? formatUnits(x, Number(info.decimals || 18)) : null);
      setPricedFloor(n > 0n ? { normal: units(n), insanity: units(ins), insanityPool: units(pool) } : null);
    } catch (_) { setDeposit(''); }
    if (record.tierBps === 400) setTier({ state: 'ok', msg: '' });
    else await requestTier(record.token);
  }

  async function verifyTier() {
    if (tier.state === 'ok') return;
    if (await requestTier(rec.token)) return;
    if (allow5) return;
    throw new Error('The 4% launch tier is not in place for this coin, so this game would pay 5%. '
      + 'Tick "create at 5% anyway" to go ahead, or try again once the tier is set.');
  }

  async function onGameCreated({ gameId, hash }) {
    setGame({ gameId, hash });
    setPhase('done');
    try { await api('game', { token: rec.token, txHash: hash }); } catch (_) { /* the game exists either way */ }
  }

  // ══ THE SEQUENCE ═════════════════════════════════════════════════════════════════════════════
  async function handleLaunch() {
    setError(''); setPredicted('');
    if (!validate()) return;
    const name = form.name.trim();
    const symbol = form.symbol.trim();
    let record = null;          // set the moment the coin exists: from then on, failures go to the waiting room

    try {
      // 1. The picture. Its own CID, never the metadata JSON's: a JSON file as a coin's picture would be wrong.
      setStep('pinning');
      const fd = new FormData();
      fd.append('image', image);
      fd.append('description', form.description.trim());
      fd.append('website', '');
      fd.append('twitter', form.twitter.trim());
      fd.append('telegram', form.telegram.trim());
      fd.append('creator', account);
      const r = await fetch('/launchpad/pin-bnb', { method: 'POST', body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((j.detail || j.error || 'the image could not be pinned') + '. Nothing was launched.');
      // ⭐ OUR OWN PIN FIRST: the backend pins the image bytes on our Pinata account and Pinata confirms it (imageMirror).
      //    flap's read-back (imageCid) is what a flap coin needs, and flap's gateway can lag its own upload — twice on
      //    2026-10-06 it failed a Base launch whose picture was pinned on our account all along. Same bytes, same CID.
      const cid = j.imageMirror || j.imageCid;
      if (!cid) {
        throw new Error('The image was uploaded but could not be confirmed as pinned, so it may not show '
          + '— nothing was launched. Try again in a moment.');
      }
      const logo = webImage(cid);   // an https link: clanker.world shows no picture for ipfs://bafy… (DUSTPAN)

      // 2. The server files the launch record, draws the salt, writes the metadata and "this coin's page", and mints
      //    the coin's bot, which the launch names as its fee recipient and reward admin.
      setStep('checking');
      const prep = await api('prepare', {
        creator: account, name, symbol, logo, withGame: WITH_GAME, bot: form.bot, winningsPolicy: form.winningsPolicy,
        description: form.description.trim(), websiteMode: form.websiteMode,
        socials: {
          website: form.websiteMode === 'custom' ? form.website.trim() : '',
          twitter: form.twitter.trim(), telegram: form.telegram.trim(),
        },
      });
      if (!prep.ok) throw new Error((prep.error || 'the launch could not be prepared') + '. Nothing was launched.');
      if (WITH_GAME && (!prep.feeRecipient || String(prep.feeRecipient).toLowerCase() === String(account).toLowerCase())) {
        throw new Error('the coin’s bot could not be created. Nothing was launched.');
      }

      // 3. The launch: exactly what the record holds, simulated first; the coin's address shows before signing.
      setStep('launching');
      const out = await launchOnCurve(provider, account, {
        name, symbol, image: logo, metadata: prep.metadata, feeRecipient: prep.feeRecipient, devBuyWei: devBuy,
        onPredicted: setPredicted,
        onSent: (hash) => api('sent', { id: prep.id, txHash: hash }),
      });
      setTokensOut(out.tokensOut);

      // ⛔ FROM HERE THE COIN EXISTS.
      const landed = await api('launched', { id: prep.id, txHash: out.hash });
      record = landed.ok ? landed : {
        id: prep.id, token: out.token.toLowerCase(), creator: account, name, symbol, logo, status: 'launched',
        launchTx: out.hash, tierBps: null, description: prep.description, bot: WITH_GAME ? prep.feeRecipient : null, withGame: WITH_GAME,
      };
      if (!landed.ok) throw new Error('the launch could not be recorded (' + (landed.error || 'unknown') + ')');
      setRec(record);

      // ⭐ STAGE 1: the coin alone. No bot to fund, no tier, no game: done.
      if (!WITH_GAME) { setPhase('done'); return; }

      // 4. The bot funded: seed + fuel, one transfer. Its fees need no step: the launchpad credits them to it.
      if (provision > 0n) { setStep('funding'); await sendEth(provider, account, prep.feeRecipient, provision, CHAIN); }

      // 5. The 4% tier, before the game: the fee is snapshotted into the game at creation.
      setStep('tier');
      const t = await api('tier', { token: out.token });
      if (!t.ok && !form.allow5) {
        throw new Error('the 4% launch tier could not be set (' + (t.error || 'unavailable')
          + ') and "create at 5% anyway" was not ticked, so the game was not created');
      }
      if (t.ok) setTier({ state: 'ok', msg: '' });

      // 6. The pot is every coin the dev buy bought (the launchpad's own Trade event, exact). The min bet is
      //    MIN_BET_NATIVE worth at the curve's price right after the dev buy (quoteBuy: what that ETH buys now).
      setStep('pricing');
      const pot = out.tokensOut;
      if (pot <= 0n) throw new Error('the dev buy left you no coins to deposit');
      const minBet = await quoteCoinForEth(out.token, minBetWei);
      if (minBet <= 0n) throw new Error('the coin’s curve could not be priced for the minimum bet');
      const roiBps = pctToBps(form.roiPct);
      // The contract's own arithmetic, integer division first: (deposit / minBet) * roiBps >= 50,000.
      if ((pot / minBet) * roiBps < 50000n) {
        throw new Error(`the pot is only ${pot / minBet} minimum bets, too few for ${form.roiPct}% ROI`);
      }

      // 7. Approve the pot, create the game. A curve coin has no launch window the game knows of, so it opens at
      //    creation.
      if ((await allowanceOf(out.token, account, CHAIN)) < pot) {
        setStep('approving-pot');
        await approve(provider, account, out.token, pot, CHAIN);
      }
      setStep('creating');
      const cumulative = form.timerMode === 'cumulative';
      // Insanity configures nothing: its rate comes from the contract's table, and createGame refuses anything else.
      const salvador = sMode === 1 ? [1, Number(pctToBps(form.salvadorBps)), 0, 0]
        : sMode === 2 ? [2, Number(pctToBps(form.salvadorBps)), Number(pctToBps(form.salvadorStepBps)), Number(pctToBps(form.salvadorCapBps))]
        : sMode === 3 ? [3, 0, 0, 0]
        : [0, 0, 0, 0];
      const rc = await createGame(provider, account, [
        out.token, pot, minBet, roiBps, pctToBps(form.hostFeePct),
        cumulative ? 1n : 0n, BigInt(Math.round(parseFloat(form.timerMin) * 60)),
        cumulative ? BigInt(Math.round(parseFloat(form.timeIncrementMin) * 60)) : 0n, salvador,
      ], undefined, CHAIN);
      const gameId = gameIdFrom(rc, c.game) ?? Number(await gameCount(CHAIN));
      setGame({ gameId, hash: rc.transactionHash });
      try { await api('game', { token: out.token, txHash: rc.transactionHash }); } catch (_) { /* the game exists either way */ }

      // 8. Name and picture: cosmetic, so best effort, and never a failed launch. The ledger has to see the game
      //    first (base-indexer, a few seconds): twelve tries at 2.5 s, as every launch page here.
      setStep('naming');
      for (let i = 0; i < 12; i++) {
        try {
          const nr = await fetch(`${API}/api/bnb/games/${gameId}/name?chain=${CHAIN}`, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name, txHash: rc.transactionHash }),
          });
          const nj = await nr.json().catch(() => ({}));
          if ((nr.ok && nj.ok) || !nj.retry) break;
        } catch (_) { /* retried below */ }
        await sleep(2500);
      }
      for (let i = 0; i < 12; i++) {
        try {
          const ifd = new FormData();
          ifd.append('image', image);
          const ir = await fetch(`${API}/api/bnb/games/${gameId}/image?chain=${CHAIN}`, { method: 'POST', body: ifd });
          if (ir.ok || ir.status !== 404) break;
        } catch (_) { /* retried below */ }
        await sleep(2500);
      }
      setPhase('done');
    } catch (e) {
      if (record) {
        // ⭐ THE COIN IS LIVE AND YOURS: finish its game in the waiting room, never a dead end.
        const why = explain(e, true).replace(/^([A-Z])/, (m) => m.toLowerCase());
        setError('Your coin is live, but ' + (/[.!?]$/.test(why) ? why : why + '.')
          + ' Finish its game below — nothing about the coin is lost.');
        await enterWaitingRoom(record);
      } else {
        setError(explain(e, false));
      }
    } finally {
      setStep('');
      refreshWallet();
    }
  }

  function startOver() {
    setPhase('form'); setRec(null); setGame(null); setPredicted(''); setError('');
    setTier({ state: 'idle', msg: '' }); setAllow5(false); setDeposit('');
    setBotInfo(null); setBotBal(null); setSetupErr(''); setFuelMore(''); setTokensOut(null); setPricedFloor(null);
    setForm(EMPTY);
    if (imagePreview) URL.revokeObjectURL(imagePreview);
    setImage(null); setImagePreview('');
  }

  // ── styles, lifted from /launch/arc so the pages read as one site ─────────────────────────────
  const inputStyle = (key) => ({
    width: '100%', background: 'var(--bg)', border: `1px solid ${errors[key] ? 'var(--accent-red)' : 'var(--border)'}`,
    color: 'var(--text-primary)', padding: '12px 16px', fontSize: '16px', fontFamily: 'var(--font-body)', outline: 'none', transition: 'border-color 0.2s',
  });
  const labelStyle = { fontSize: '11px', color: 'var(--text-muted)', letterSpacing: '0.1em', marginBottom: '8px', display: 'block' };
  const errorStyle = { fontSize: '11px', color: 'var(--accent-red)', marginTop: '6px' };
  const hintStyle = { fontSize: '11px', color: 'var(--text-muted)', marginTop: '6px', lineHeight: 1.6 };
  const fieldStyle = { marginBottom: '24px' };
  const card = { border: '1px solid var(--border)', background: 'var(--bg-card)', padding: '20px 24px', marginBottom: '24px' };
  const link = { color: 'var(--accent)', textDecoration: 'none' };
  const eth = (v, dp = 6) => (v === null || v === undefined ? '—' : `${fmt(v, 18, dp)} ETH`);
  const small = (key) => ({ ...inputStyle(key), padding: '10px 12px', fontSize: '14px' });
  const fieldErr = (k) => (errors[k] ? <div style={errorStyle}>{errors[k]}</div> : null);

  const busy = !!step;
  const pinningOff = pin !== null && !pin.pinning;
  const buttonOff = busy || !account || !onRightChain || pinningOff;
  const STEP_LABEL = {
    pinning: 'PINNING THE IMAGE…', checking: 'CHECKING THE LAUNCH…', launching: 'CONFIRM THE LAUNCH…',
    funding: 'FUND THE BOT…', tier: 'SETTING THE 4% TIER…', pricing: 'SETTING THE MIN BET…',
    'approving-pot': 'APPROVE THE POT…', creating: 'CONFIRM THE GAME…', naming: 'NAMING THE GAME…',
  };
  const buttonLabel = !account ? 'CONNECT A WALLET'
    : !onRightChain ? 'SWITCH TO ' + String(wantChain.label).toUpperCase()
    : pinningOff ? 'IMAGE PINNING IS UNAVAILABLE'
    : step ? (STEP_LABEL[step] || 'WORKING…')
    : WITH_GAME ? 'LAUNCH AND START THE GAME' : 'LAUNCH THE COIN';

  const coinHeader = (r) => (
    <div style={{ display: 'grid', gap: '6px', fontSize: '13px', color: 'var(--text-secondary)' }}>
      <div style={{ fontFamily: 'var(--font-display)', fontSize: '26px', color: 'var(--accent)' }}>{r.name} ({r.symbol})</div>
      {r.description ? <div style={{ fontSize: '14px', color: 'var(--text-primary)', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{r.description}</div> : null}
      <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', alignItems: 'center' }}>
        <CopyAddr value={r.token} title="Click to copy the coin address" />
        <a href={'/arbitrum/coin/' + String(r.token).toLowerCase()} style={{ ...link, fontWeight: 700 }}>Buy and sell →</a>
        <a href={explorerTokenUrl(r.token)} target="_blank" rel="noreferrer" style={link}>Arbiscan ↗</a>
        <a href={'/launch/arbitrum/fees/' + r.token} style={link}>Trading fees →</a>
        {r.launchTx ? <a href={c.explorer + '/tx/' + r.launchTx} target="_blank" rel="noreferrer" style={link}>Launch tx ↗</a> : null}
      </div>
    </div>
  );

  // ══ WAITING ROOM — the recovery path for a coin whose game was not created ════════════════════
  if (phase === 'waiting' && rec) {
    const wrongWallet = account && rec.creator && account.toLowerCase() !== String(rec.creator).toLowerCase();
    return (
      <>
        <Navbar />
        <main style={{ maxWidth: '900px', margin: '0 auto', padding: '40px 24px' }}>
          <div style={{ marginBottom: '16px', fontSize: '13px' }}>
            <button onClick={startOver} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 0, font: 'inherit' }}>← Launch a different coin</button>
          </div>
          <h1 className="h-display-lg" style={{ marginBottom: '8px' }}>HOST ITS GAME</h1>
          {error ? <div style={{ ...card, borderColor: 'var(--status-warn-fg)', color: 'var(--status-warn-fg)', fontSize: '14px', lineHeight: 1.6 }}>{error}</div> : null}
          <p style={{ color: 'var(--text-secondary)', marginBottom: '24px', fontSize: '14px' }}>
            Your coin is live. Create its game now: it opens as soon as it exists.
          </p>
          <div style={{ marginBottom: '24px' }}><WalletBar wallet={wallet} /></div>

          <div style={card}>
            {coinHeader(rec)}
            <div style={{ marginTop: '16px', display: 'grid', gap: '10px', fontSize: '14px' }}>
              <div>
                <span style={labelStyle}>PLATFORM FEE</span>
                {tier.state === 'writing' ? <span>Setting this coin&apos;s 4% launch tier…</span>
                  : tier.state === 'ok' ? <span style={{ color: 'var(--accent)' }}>✓ 4% — the launch tier is set for this coin.</span>
                  : tier.state === 'idle' ? <span>—</span>
                  : (
                    <div style={{ color: 'var(--status-warn-fg)', lineHeight: 1.6 }}>
                      {tier.msg}. Without it this game pays the 5% default, and a game keeps the fee it was created with.
                      <div style={{ marginTop: '8px', display: 'flex', gap: '14px', alignItems: 'center', flexWrap: 'wrap' }}>
                        <button onClick={() => requestTier(rec.token)} style={{ background: 'transparent', border: '1px solid var(--accent)', color: 'var(--accent)', padding: '6px 12px', cursor: 'pointer', fontFamily: 'inherit' }}>TRY AGAIN</button>
                        <label style={{ fontSize: '12px', color: 'var(--text-secondary)', display: 'inline-flex', gap: '6px', alignItems: 'center', cursor: 'pointer' }}>
                          <input type="checkbox" checked={allow5} onChange={(e) => setAllow5(e.target.checked)} /> create at 5% anyway
                        </label>
                      </div>
                    </div>
                  )}
              </div>
            </div>
          </div>

          <div style={card}>
            <span style={labelStyle}>THE COIN&apos;S BOT<Tooltip>It bets this coin&apos;s trading fees into the game. The launch named it the coin&apos;s fee recipient, so the launchpad credits its share of every trade to it, in ETH.</Tooltip></span>
            {botInfo ? (
              <div style={{ display: 'grid', gap: '10px', fontSize: '14px' }}>
                <div style={{ display: 'flex', gap: '14px', flexWrap: 'wrap', alignItems: 'center' }}>
                  <strong>{BOT_NAME[botInfo.bot] || botInfo.bot}</strong>
                  <span style={{ color: 'var(--text-secondary)' }}>winnings: {botInfo.winningsPolicy === 'pay_host' ? 'paid to you' : botInfo.winningsPolicy}</span>
                  <CopyAddr value={botInfo.address} title="Click to copy the bot's address" />
                  <span style={{ color: 'var(--text-secondary)' }}>fuel {botBal === null ? '—' : eth(botBal)}</span>
                </div>
                <div><span style={{ color: 'var(--accent)' }}>✓ This coin&apos;s trading fees go to its bot, set in the launch itself.</span></div>
                <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <input type="text" inputMode="decimal" value={fuelMore} onChange={(e) => setFuelMore(e.target.value)} placeholder="ETH"
                    style={{ ...inputStyle('fuelMore'), width: '120px', padding: '8px 10px', fontSize: '14px' }} />
                  <button disabled={!!setupBusy || !parseEth(fuelMore)} onClick={() => fuelBot(rec, parseEth(fuelMore))}
                    style={{ background: 'transparent', border: '1px solid var(--accent)', color: 'var(--accent)', padding: '8px 14px', cursor: 'pointer', fontFamily: 'inherit', opacity: setupBusy || !parseEth(fuelMore) ? 0.5 : 1 }}>
                    {setupBusy === 'fueling' ? 'CONFIRM IN YOUR WALLET…' : 'FUEL THE BOT'}
                  </button>
                  <span style={hintStyle}>Optional. Without it the bot waits for fees to arrive.</span>
                </div>
                {setupErr ? <div style={errorStyle}>{setupErr}</div> : null}
              </div>
            ) : (
              <div style={{ color: 'var(--text-muted)', fontSize: '14px' }}>No bot was created for this coin.</div>
            )}
          </div>

          {wrongWallet ? (
            <div style={{ ...card, color: 'var(--status-warn-fg)' }}>
              This coin was launched by {String(rec.creator).slice(0, 6)}…{String(rec.creator).slice(-4)}. Connect that wallet to host its game — the pot is in it.
            </div>
          ) : tier.state === 'writing' || tier.state === 'idle' ? (
            <div style={{ color: 'var(--text-muted)', fontSize: '14px' }}>Preparing the host form…</div>
          ) : (
            <CreateGame
              key={rec.token + ':' + tier.state}
              chain={CHAIN}
              embedded
              presetToken={rec.token}
              presetName={rec.name}
              presetDeposit={deposit}
              presetImage={image}
              pricedFloor={pricedFloor}
              openAt={0}
              beforeCreate={verifyTier}
              beforeCreateLabel="CHECKING THE FEE TIER…"
              onCreated={onGameCreated}
            />
          )}
        </main>
      </>
    );
  }

  // ══ DONE ═══════════════════════════════════════════════════════════════════════════════════
  // STAGE 1 — the coin alone, live: its trading fees are the creator's, claimed on its fees page.
  if (phase === 'done' && rec && !WITH_GAME) {
    return (
      <>
        <Navbar />
        <main style={{ maxWidth: '760px', margin: '0 auto', padding: '40px 24px' }}>
          <h1 className="h-display-lg" style={{ marginBottom: '20px' }}>YOUR COIN IS LIVE</h1>
          <div style={{ ...card, borderColor: 'var(--accent)', background: 'var(--accent-dim)' }}>
            {coinHeader(rec)}
            {tokensOut ? <div style={{ ...hintStyle, fontSize: '13px', marginTop: '12px' }}>The dev buy bought {pct(tokensOut, SUPPLY)} of the supply, now in your wallet.</div> : null}
            <div style={{ ...hintStyle, marginTop: '14px' }}>Its trading fees are yours, in ETH: claim them on its Trading fees page. Buy and sell it on its page. Games on coins launched here come next.</div>
          </div>
          <button onClick={startOver} style={{ background: 'transparent', border: '1px solid var(--accent)', color: 'var(--accent)', padding: '10px 18px', cursor: 'pointer', fontFamily: 'inherit', letterSpacing: '0.06em' }}>
            LAUNCH ANOTHER
          </button>
        </main>
      </>
    );
  }

  if (phase === 'done' && rec && game) {
    return (
      <>
        <Navbar />
        <main style={{ maxWidth: '760px', margin: '0 auto', padding: '40px 24px' }}>
          <h1 className="h-display-lg" style={{ marginBottom: '20px' }}>YOUR COIN AND ITS GAME ARE LIVE</h1>
          <div style={{ ...card, borderColor: 'var(--accent)', background: 'var(--accent-dim)' }}>
            {coinHeader(rec)}
            {tokensOut ? <div style={{ ...hintStyle, fontSize: '13px', marginTop: '12px' }}>The dev buy bought {pct(tokensOut, SUPPLY)} of the supply, all of it now the pot.</div> : null}
            <div style={{ marginTop: '18px', fontSize: '15px' }}>
              <Link href={'/arbitrum/' + game.gameId} style={{ ...link, fontWeight: 700, fontSize: '18px' }}>Game #{game.gameId} →</Link>
            </div>
            <div style={{ ...hintStyle, marginTop: '14px' }}>Your coin&apos;s trading fees go to its bot, which bets them into the game while it plays. When the game is over, the bot hands the fees back to you.</div>
          </div>
          <button onClick={startOver} style={{ background: 'transparent', border: '1px solid var(--accent)', color: 'var(--accent)', padding: '10px 18px', cursor: 'pointer', fontFamily: 'inherit', letterSpacing: '0.06em' }}>
            LAUNCH ANOTHER
          </button>
        </main>
      </>
    );
  }

  // ══ FORM ═══════════════════════════════════════════════════════════════════════════════════
  const salvadorText = sMode === 1 ? `Fixed ${form.salvadorBps || '?'}%`
    : sMode === 2 ? `Progressive ${form.salvadorBps || '?'}% +${form.salvadorStepBps || '?'}% to ${form.salvadorCapBps || '?'}%`
    : sMode === 3 ? 'Insanity' : 'Off';
  const rows = [
    { label: 'NAME', value: form.name.trim() || '—' },
    { label: 'TICKER', value: form.symbol.trim() || '—' },
    { label: 'IMAGE', value: image ? '✓' : '—' },
    { label: 'WEBSITE', value: form.websiteMode === 'coin' ? 'this coin’s page' : form.websiteMode === 'custom' ? (form.website.trim() || '—') : 'none' },
    { label: 'DEV BUY = THE POT', value: devBuy && devBuy > 0n ? eth(devBuy) : '—' },
    { label: 'MIN BET', tip: 'Set for you at launch: the contract’s real-money floor, converted to the coin at its curve price right after the dev buy.', value: `${fmt(minBetWei, 18, 6)} ETH worth` },
    { label: 'GAME', value: `${form.roiPct || '?'}% ROI · ${form.timerMin || '?'} min${form.timerMode === 'cumulative' ? ` +${form.timeIncrementMin || '?'}/bet` : ' reset'} · ${salvadorText}` },
    { label: 'PLATFORM FEE', tip: 'Coins launched from this page get the 4% launch tier, written before the game is created.', value: form.allow5 ? '4% (5% if the tier fails)' : '4%' },
    { label: 'BOT', value: `${BOT_NAME[form.bot]} · ${form.winningsPolicy === 'pay_host' ? 'pays you' : form.winningsPolicy}` },
    { label: 'BOT SEED + FUEL', tip: 'The seed is the bot’s gas floor, always sent, so it can always act. Fuel on top is what it buys the coin with.', value: fuelBets > 0n ? `${eth(provision)} · ≈ ${fuelBets} bets` : eth(provision) },
    { label: 'TRADING FEE', tip: WITH_GAME ? 'Charged in ETH on every buy and sale on this coin’s curve, the same for every coin launched here: to the coin’s bot as fuel, and to The Crazy Game.' : 'Charged in ETH on every buy and sale on this coin’s curve, the same for every coin launched here: to you, and to The Crazy Game.', value: `${lp.creatorFeeBps / 100}% to ${WITH_GAME ? 'its bot' : 'you'} + ${lp.platformFeeBps / 100}% platform` },
    { label: 'CURVE', tip: 'Your coin trades on its own bonding curve here: buys raise the price, sales lower it, and the curve always buys back. It holds at most this much real ETH; there is no move to a DEX yet.', value: `${fmt(lp.cap, 18, 4)} ETH cap` },
    { label: 'LAUNCH FEE', tip: 'The launchpad charges none: only the trading fees.', value: 'none' },
    { label: 'GAS (EXPECTED)', tip: WITH_GAME ? 'The launch (~1M gas), funding the bot, the pot’s approval and the game.' : 'The launch with your dev buy in it (~1M gas).', value: expectedGasWei === null ? '—' : eth(expectedGasWei) },
    { label: 'YOUR ETH', value: account && onRightChain ? eth(held) : '—' },
  ];

  return (
    <>
      <Navbar />
      <main style={{ maxWidth: '900px', margin: '0 auto', padding: '40px 24px' }}>
        {/* The same staging-only plaque as /launch/arc: production shows none. */}
        {STAGING ? (
          <div style={{ border: '1px solid var(--border)', background: 'var(--bg-card)', padding: '10px 14px', marginBottom: '20px', fontSize: '12px', color: 'var(--text-secondary)' }}>
            <strong style={{ color: 'var(--accent)' }}>ARBITRUM MAINNET.</strong> Real funds. Coins launch on our own launchpad —{' '}
            <a href={c.explorer + '/address/' + LAUNCHPAD} target="_blank" rel="noreferrer" style={{ ...link, fontFamily: 'monospace' }}>launchpad {LAUNCHPAD.slice(0, 6)}…{LAUNCHPAD.slice(-4)}</a>
          </div>
        ) : null}

        <h1 className="h-display-lg" style={{ marginBottom: '8px' }}>LAUNCH A COIN</h1>
        <p style={{ color: 'var(--text-secondary)', marginBottom: '24px', fontSize: '14px' }}>
          {WITH_GAME ? 'Your coin goes live on its own bonding curve on our launchpad, and its dev buy becomes the pot of its first game. You sign every transaction.'
            : 'First stage on Arbitrum: your coin goes live on its own bonding curve on our launchpad, with your dev buy, and its trading fees are yours. Its game comes in the next stage, so the game settings below are not used yet. You sign every transaction.'}
        </p>

        <div style={{ marginBottom: '24px' }}><WalletBar wallet={wallet} /></div>

        {unfinished.length ? (
          <div style={{ ...card, borderColor: 'var(--accent)' }}>
            <span style={labelStyle}>LAUNCHED, NO GAME YET</span>
            {unfinished.map((u) => (
              <div key={u.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', alignItems: 'center', padding: '8px 0', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '14px' }}>{u.name} ({u.symbol})</span>
                <button onClick={() => enterWaitingRoom(u)} style={{ background: 'var(--accent)', color: '#000', border: 'none', padding: '8px 14px', cursor: 'pointer', fontFamily: 'inherit', letterSpacing: '0.05em' }}>
                  HOST ITS GAME →
                </button>
              </div>
            ))}
          </div>
        ) : null}

        <div className="grid-form-preview" style={{ gap: '32px' }}>
          <div>
            {/* ── the coin ── */}
            <div style={fieldStyle}>
              <label style={labelStyle}>NAME<Tooltip>3 to 30 characters. It also names the coin&apos;s game, and a game name has to fit that range.</Tooltip></label>
              <input type="text" value={form.name} onChange={set('name')} placeholder="e.g. Arbitrum Crazy" maxLength={30} style={inputStyle('name')} />
              {fieldErr('name')}
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>TICKER</label>
              <input type="text" value={form.symbol} onChange={set('symbol', (v) => v.toUpperCase().replace(/\s/g, ''))} placeholder="e.g. CRAZY" maxLength={10} style={{ ...inputStyle('symbol'), fontFamily: 'monospace' }} />
              {fieldErr('symbol')}
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>IMAGE<Tooltip>Pinned to IPFS and written into the coin as a web link.</Tooltip></label>
              <div style={{ display: 'flex', gap: '14px', alignItems: 'center' }}>
                <div style={{ width: '72px', height: '72px', borderRadius: '12px', overflow: 'hidden', background: 'var(--bg)', border: `1px dashed ${errors.image ? 'var(--accent-red)' : 'var(--border)'}`, flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  {imagePreview ? <img src={imagePreview} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    : <span style={{ color: 'var(--text-muted)', fontSize: '24px', lineHeight: 1 }}>+</span>}
                </div>
                <div style={{ minWidth: 0 }}>
                  <label style={{ display: 'inline-block', cursor: busy ? 'not-allowed' : 'pointer', border: '1px solid var(--accent)', color: 'var(--accent)', borderRadius: '6px', padding: '8px 16px', fontSize: '12px', letterSpacing: '0.06em', fontWeight: 700 }}>
                    {image ? 'CHANGE IMAGE' : 'UPLOAD IMAGE'}
                    <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={pickImage} disabled={busy} style={{ display: 'none' }} />
                  </label>
                  <div style={hintStyle}>
                    {pin === null ? 'Checking the pinning service…'
                      : pin.pinning ? 'PNG, JPG, GIF or WEBP, up to ' + Math.floor(pin.maxImageBytes / 1048576) + 'MB.'
                      : 'Image pinning is not configured on this server, so nothing can be launched from here yet.'}
                  </div>
                </div>
              </div>
              {fieldErr('image')}
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>DESCRIPTION<Tooltip>Written into the coin on chain, and shown on this coin&apos;s page and its game here.</Tooltip></label>
              <textarea value={form.description} onChange={set('description')} rows={3} maxLength={DESCRIPTION_MAX}
                placeholder="What this coin is" style={{ ...inputStyle('description'), resize: 'vertical' }} />
              <div style={hintStyle}>{form.description.length}/{DESCRIPTION_MAX}. Written into the coin, shown on its page and game here.</div>
              {fieldErr('description')}
            </div>

            <div style={{ ...fieldStyle, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '14px' }}>
              <div>
                <label style={labelStyle}>WEBSITE</label>
                <select value={form.websiteMode} onChange={set('websiteMode')} disabled={busy} style={{ ...small('websiteMode'), cursor: 'pointer' }}>
                  <option value="none">NONE</option>
                  <option value="coin">THIS COIN&apos;S PAGE — recommended for a real coin</option>
                  <option value="custom">MY OWN SITE</option>
                </select>
                {form.websiteMode === 'custom' ? (
                  <input type="text" value={form.website} onChange={set('website')} placeholder="https://…" style={{ ...small('website'), marginTop: '8px' }} />
                ) : null}
                <div style={hintStyle}>
                  {form.websiteMode === 'coin'
                    ? 'The coin gets a page here showing its game, written into the coin as its website. It is keyed on this launch, so it never goes stale.'
                    : form.websiteMode === 'custom' ? 'Your own link. The coin page still exists either way.'
                    : 'No website on the coin. The right choice for a test.'}
                </div>
                {fieldErr('website')}
              </div>
              <div>
                <label style={labelStyle}>X / TWITTER</label>
                <input type="text" value={form.twitter} onChange={set('twitter')} placeholder="https://x.com/…" style={small('twitter')} />
                {fieldErr('twitter')}
              </div>
              <div>
                <label style={labelStyle}>TELEGRAM</label>
                <input type="text" value={form.telegram} onChange={set('telegram')} placeholder="https://t.me/…" style={small('telegram')} />
                {fieldErr('telegram')}
              </div>
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>DEV BUY (ETH) — BECOMES THE POT<Tooltip>Buys your own coin inside the launch transaction, at the curve&apos;s opening price, before anyone else can trade. Every coin it buys becomes the game&apos;s pot.</Tooltip></label>
              <input type="text" inputMode="decimal" value={form.devBuy} onChange={set('devBuy')} placeholder={'min ' + fmt(minDevBuy, 18, 6)} style={inputStyle('devBuy')} />
              {errors.devBuy ? fieldErr('devBuy')
                : <div style={hintStyle}>{WITH_GAME ? 'This becomes the prize pool. ' : 'Your first coins, bought inside the launch. '}Minimum {fmt(minDevBuy, 18, 6)} ETH{insanity ? ' for an Insanity game' : ''}.{maxSpend !== null ? ` You can spend up to ${fmt(maxSpend > provision ? maxSpend - provision : 0n, 18, 6)} after gas and the bot.` : ''}</div>}
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>TRADING FEE</label>
              <div style={{ fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.7 }}>
                {WITH_GAME
                  ? `Every buy and sale on the coin’s curve pays ${lp.creatorFeeBps / 100}% to the coin’s bot, as fuel, and ${lp.platformFeeBps / 100}% to The Crazy Game, in ETH. When the game is over the bot hands the fees over to you.`
                  : `Every buy and sale on the coin’s curve pays ${lp.creatorFeeBps / 100}% to you and ${lp.platformFeeBps / 100}% to The Crazy Game, in ETH. They build up on the launchpad and you claim them on the coin’s Trading fees page.`}
                {' '}Not a field: it is the same for every coin launched here.
              </div>
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>BOT FUEL (ETH) — OPTIONAL</label>
              <input type="text" inputMode="decimal" value={form.botFuel} onChange={set('botFuel')} placeholder="0" disabled={busy} style={inputStyle('botFuel')} />
              {errors.botFuel ? fieldErr('botFuel') : (
                <div style={hintStyle}>
                  {fuelBets > 0n ? (
                    <div style={{ color: 'var(--accent)', fontSize: '12px', marginBottom: '4px' }}>
                      ≈ {String(fuelBets)} {fuelBets === 1n ? 'bet' : 'bets'} at the {fmt(minBetWei, 18, 6)} ETH minimum, before any trading fees come in.
                    </div>
                  ) : null}
                  Sent to your bot so it can play. Your trading fees feed it afterwards, but only once people trade the coin — fresh
                  coins on Arbitrum see little outside trading, so this is most of what the bot has to play with. It also always gets a
                  {' '}{fmt(seed, 18, 6)} ETH seed for its gas. At least {fmt(refuelMin, 18, 6)} if you add fuel; about
                  {' '}{fmt(perBetWei, 18, 6)} ETH per bet.
                </div>
              )}
            </div>

            {/* ── who plays ── */}
            <div style={{ ...fieldStyle, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '14px' }}>
              <div>
                <label style={labelStyle}>BOT<Tooltip>Every coin gets its own bot, which bets the coin&apos;s trading fees into the game.</Tooltip></label>
                <select value={form.bot} onChange={set('bot')} disabled={busy} style={{ ...inputStyle('bot'), fontSize: '14px', cursor: 'pointer' }}>
                  {BOTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </div>
              <div>
                <label style={labelStyle}>WINNINGS<Tooltip>When the bot&apos;s bets win (ROI, a salvation or the jackpot), this decides where the profit goes. The bot always keeps its own stake so it can keep playing.</Tooltip></label>
                <select value={form.winningsPolicy} onChange={set('winningsPolicy')} disabled={busy} style={{ ...inputStyle('winningsPolicy'), fontSize: '14px', cursor: 'pointer' }}>
                  {POLICIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
                <div style={hintStyle}>{POLICY_HINT[form.winningsPolicy]}</div>
              </div>
            </div>

            {/* ── the game, in the same sequence ── */}
            <div style={{ ...card, padding: '18px 20px' }}>
              <label style={{ ...labelStyle, fontSize: '12px', color: 'var(--accent)' }}>START A GAME ON THIS COIN, IN THE SAME SEQUENCE</label>
              <div style={{ ...hintStyle, marginTop: 0, marginBottom: '14px' }}>
                Launch, fund the bot, approve, start — one flow. Your dev buy becomes the prize pool and the minimum bet is set for you,
                so there is nothing here to size wrong. The game opens as soon as it is created.
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '12px' }}>
                <div>
                  <label style={labelStyle}>ROI %</label>
                  <input style={small('roiPct')} value={form.roiPct} onChange={set('roiPct')} inputMode="decimal" />
                  {errors.roiPct ? fieldErr('roiPct') : <div style={hintStyle}>{insanity ? '50% to 150% for Insanity' : '20% to 100%'}</div>}
                </div>
                <div>
                  <label style={labelStyle}>HOST FEE %</label>
                  <input style={small('hostFeePct')} value={form.hostFeePct} onChange={set('hostFeePct')} inputMode="decimal" />
                  {fieldErr('hostFeePct')}
                </div>
                <div>
                  <label style={labelStyle}>TIMER MODE</label>
                  <select style={{ ...small('timerMode'), cursor: 'pointer' }} value={form.timerMode} onChange={set('timerMode')}>
                    <option value="cumulative">CUMULATIVE — each bet adds time</option>
                    <option value="fixed">FIXED — resets to full on each bet</option>
                  </select>
                </div>
                <div>
                  <label style={labelStyle}>TIMER (MINUTES)</label>
                  <input style={small('timerMin')} value={form.timerMin} onChange={set('timerMin')} inputMode="numeric" />
                  {fieldErr('timerMin')}
                </div>
                {form.timerMode === 'cumulative' ? (
                  <div>
                    <label style={labelStyle}>EACH BET ADDS (MIN)</label>
                    <input style={small('timeIncrementMin')} value={form.timeIncrementMin} onChange={set('timeIncrementMin')} inputMode="numeric" />
                    {fieldErr('timeIncrementMin')}
                  </div>
                ) : null}
                <div>
                  <label style={labelStyle}>SALVADOR<Tooltip>Insanity pays random salvations, from 0.2% to 50% of the pool, rolled by Chainlink VRF. Its game needs a bigger pot and minimum bet.</Tooltip></label>
                  <select style={{ ...small('salvadorMode'), cursor: 'pointer' }} value={form.salvadorMode} onChange={set('salvadorMode')}>
                    <option value="1">Fixed</option>
                    <option value="2">Progressive</option>
                    {vrfOk !== false ? <option value="3">Insanity</option> : null}
                    <option value="0">Off</option>
                  </select>
                  {fieldErr('salvadorMode')}
                </div>
                {sMode === 1 ? (
                  <div>
                    <label style={labelStyle}>SALVATION REWARD (%)</label>
                    <input style={small('salvadorBps')} value={form.salvadorBps} onChange={set('salvadorBps')} inputMode="decimal" />
                    {errors.salvadorBps ? fieldErr('salvadorBps') : <div style={hintStyle}>{bands.fixed[0]}% to {bands.fixed[1]}%</div>}
                  </div>
                ) : null}
                {sMode === 2 ? (
                  <>
                    <div>
                      <label style={labelStyle}>STARTING BOUNTY (%)</label>
                      <input style={small('salvadorBps')} value={form.salvadorBps} onChange={set('salvadorBps')} inputMode="decimal" />
                      {errors.salvadorBps ? fieldErr('salvadorBps') : <div style={hintStyle}>{bands.base[0]}% to {bands.base[1]}%</div>}
                    </div>
                    <div>
                      <label style={labelStyle}>STEP INCREASE (%)</label>
                      <input style={small('salvadorStepBps')} value={form.salvadorStepBps} onChange={set('salvadorStepBps')} inputMode="decimal" />
                      {errors.salvadorStepBps ? fieldErr('salvadorStepBps') : <div style={hintStyle}>{bands.step[0]}% to {bands.step[1]}%</div>}
                    </div>
                    <div>
                      <label style={labelStyle}>CAP (%)</label>
                      <input style={small('salvadorCapBps')} value={form.salvadorCapBps} onChange={set('salvadorCapBps')} inputMode="decimal" />
                      {errors.salvadorCapBps ? fieldErr('salvadorCapBps') : <div style={hintStyle}>{bands.cap[0]}% to {bands.cap[1]}%</div>}
                    </div>
                  </>
                ) : null}
                {sMode === 3 ? (
                  <div style={{ gridColumn: '1 / -1', ...hintStyle, marginTop: 0 }}>
                    Insanity: random salvations rolled by Chainlink VRF. Minimum bet {fmt(minBetInsanity, 18, 6)} ETH worth, dev buy at
                    least {fmt(MIN_DEV_BUY_INSANITY_WEI, 18, 6)} ETH, ROI 50-150%.
                  </div>
                ) : null}
              </div>
              <label style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', marginTop: '14px', fontSize: '12px', color: 'var(--text-secondary)', cursor: 'pointer', lineHeight: 1.5 }}>
                <input type="checkbox" checked={form.allow5} onChange={(e) => setForm((f) => ({ ...f, allow5: e.target.checked }))} disabled={busy} style={{ marginTop: '2px' }} />
                If the 4% launch tier cannot be set, create the game at the 5% default anyway. Unticked, the sequence stops before the game
                and you finish it once the tier is in place.
              </label>
            </div>

            <button
              onClick={buttonOff ? undefined : handleLaunch}
              disabled={buttonOff}
              style={{ width: '100%', background: 'var(--accent)', color: '#000', border: 'none', padding: '20px', fontFamily: 'var(--font-display)', fontSize: '26px', letterSpacing: '0.05em', cursor: buttonOff ? 'not-allowed' : 'pointer', opacity: buttonOff ? 0.5 : 1 }}
            >{buttonLabel}</button>
            {!busy && account && onRightChain ? (
              <div style={{ ...hintStyle, textAlign: 'center', marginTop: '10px' }}>
                {WITH_GAME ? 'Launch (with the dev buy in it), fund the bot, approve the pot and start the game. The minimum bet is priced from the curve right after the launch.'
                  : 'One transaction: the coin and your dev buy together.'}
              </div>
            ) : null}
            {predicted && busy ? <div style={{ ...hintStyle, textAlign: 'center' }}>Your coin will be at <span style={{ fontFamily: 'monospace' }}>{predicted}</span></div> : null}
            {error ? <div style={{ ...errorStyle, fontSize: '13px', marginTop: '14px', lineHeight: 1.5 }}>{error}</div> : null}
          </div>

          <div style={{ position: 'sticky', top: '80px', alignSelf: 'start' }}>
            <div style={{ border: '1px solid var(--border)', background: 'var(--bg-card)', padding: '24px' }}>
              <h3 style={{ fontSize: '20px', marginBottom: '20px' }}>PREVIEW</h3>
              {rows.map((row) => (
                <div key={row.label} style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', padding: '10px 0', borderBottom: '1px solid var(--border)', fontSize: '13px' }}>
                  <span style={{ fontSize: '11px', color: 'var(--text-muted)', letterSpacing: '0.05em', display: 'inline-flex', alignItems: 'center' }}>{row.label}{row.tip && <Tooltip>{row.tip}</Tooltip>}</span>
                  <span style={{ color: row.value === '—' ? 'var(--text-muted)' : 'var(--text-primary)', textAlign: 'right', wordBreak: 'break-word' }}>{row.value}</span>
                </div>
              ))}
            </div>
            <div style={{ marginTop: '16px', padding: '12px', background: 'var(--bg)', border: '1px solid var(--border)', fontSize: '11px', color: 'var(--text-muted)', lineHeight: 1.6 }}>
              <div style={{ fontFamily: 'var(--font-display)', fontSize: '12px', color: 'var(--text-primary)', marginBottom: '6px', letterSpacing: '0.05em' }}>THE CURVE</div>
              Your coin trades on its own bonding curve, on our launchpad: every buy raises the price, every sale lowers it, and the
              curve always buys coins back. It opens at a {fmt((BigInt(lp.vEth) * SUPPLY) / BigInt(lp.vTok), 18, 2)} ETH market cap and
              holds at most {fmt(lp.cap, 18, 4)} ETH. Your dev buy is its first trade, inside the launch, so nobody buys ahead of you.
            </div>
          </div>
        </div>
      </main>
    </>
  );
}
