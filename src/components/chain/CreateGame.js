'use client';
// Host a game on whichever EVM deployment it is handed — /bnb/create and /arc/create are the
// same component with one different word. See components/chain/GamesList for why that matters.
//
// ⛔⛔ THIS PAGE IS A PORT OF /create (the Solana page), FIELD FOR FIELD, AND MUST STAY ONE.
// It was first built as its own design (boxes, dropdowns, a prefilled 5% host fee, every error
// pooled at the bottom of the page, no image) and the operator rejected it in one line: "there is a
// solana version and looks like you didn't copy it and instead made a new page. Again." The launch
// page went the same way on 2026-08-27. So: same field order, same labels, same single column with a
// sticky PREVIEW, same per-field errors, same EMPTY defaults. When /create changes, change this too.
//
// Where it DOES differ, the chain forces it, and each difference is marked `BNB:` below:
//   · the token is a pasted address, not a curated list (BNB has no onboarding step)
//   · the min-bet floor comes from the CONTRACT (minBetFloorFor), never from a number computed here
//   · the timer floor is 5 minutes, not 1 (CrazyGame.createGame requires timerDuration >= 300)
//   · an ERC-20 needs an allowance, so creating can be two wallet prompts instead of one
//   · the anti-farm check uses the chain's own integer division, so the preview and the chain cannot
//     disagree about a borderline game
//   · the name is attached by the API after the game exists (the contract takes no name)
//
// ⭐ THE WORDING IS SOLANA'S, VERBATIM, em-dashes included. (The no-em-dash rule is for social posts
//    only, operator 2026-09-11. An earlier version of this page swapped them for colons, which made
//    the port diverge from its source for no reason.)
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { decodeEventLog } from 'viem';
import toast from 'react-hot-toast';
import Navbar from '@/components/Navbar';
import Tooltip from '@/components/Tooltip';
import { ChainBanner } from '@/components/chain/GamesList';
import WalletBar from '@/components/bnb/WalletBar';
import { useEvmWallet } from '@/lib/evmWallet';
import {
  tokenInfo, allowanceOf, approve, createGame, gameCount, ABI,
  spendableOf, ensureWrappedFor, isWrappedNative, listableTokens, symbolOf,
  minBetFloor, insanityPoolFloor, feeBpsFor, vrfAvailable,
  fmt as fmtUnits, parse, chainOf, clientFor, salvadorBandsOf, listedFloor, gasCoinNeed, gasCoinText,
} from '@/lib/bnbGame';
import { curveFloor } from '@/lib/tcgLaunchpad';
import { coinMarket } from '@/lib/flap';
import { acceptance, acceptedText } from '@/lib/evmAccept';

// NEXT_PUBLIC_* is inlined at BUILD time; empty means same-origin, which is how staging serves the API.
const API = process.env.NEXT_PUBLIC_API_URL || '';
const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

// Same two modes, same words as /create. BNB: value 'vanilla' is contract timerMode 0, 'cumulative' is 1.
const TIMER_MODES = [
  { value: 'vanilla', label: 'FIXED', desc: 'Timer resets to full on each bet' },
  { value: 'cumulative', label: 'CUMULATIVE', desc: 'Each bet adds a fixed amount of time' },
];

const GAME_MODES = [
  { value: 'off', label: 'VANILLA', desc: 'Classic mode — last bettor wins the pool' },
  { value: 'fixed', label: 'THE SALVADOR — FIXED', desc: 'Save another player, earn a fixed % of the pool as a reward' },
  { value: 'progressive', label: 'THE SALVADOR — PROGRESSIVE', desc: 'Salvation rewards grow with each save' },
  { value: 'random', label: 'THE SALVADOR — INSANITY', desc: 'Random Salvations. From 0.2% to 50% of the pool. More info in FAQ.' },
];
const SALVADOR_NUM = { off: 0, fixed: 1, progressive: 2, random: 3 };

function pf(val) {
  return parseFloat(String(val).replace(',', '.'));
}

function parseError(e, gasSym) {
  const raw = String((e && (e.shortMessage || e.message)) || e || '');
  const msg = raw.toLowerCase();
  if (msg.includes('user rejected') || msg.includes('user denied') || msg.includes('rejected the request')) return 'Transaction cancelled';
  if (msg.includes('insufficient funds')) return `Not enough ${gasSym} in your wallet for gas`;
  if (msg.includes('minbetbelowfloor')) return 'Minimum bet is below the floor for this token';
  if (msg.includes('badparams')) return 'The contract rejected these settings. Check the fields above.';
  return raw || 'Transaction failed. Please try again.';
}

// BNB: the new game's id comes from its own GameCreated event. "The latest game count" is only a
// fallback: if anyone else creates a game in the same moment, the count names THEIR game, and the
// name and picture would be attached to it.
// ⛔ `game` IS A PARAMETER. It read `c.game` here — at module scope, where `c` does not exist;
//    it is declared inside the component. ReferenceError after a perfectly good createGame, so the
//    new game's id was never read and the redirect never happened.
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

export default function CreateGame({
  chain = 'bsc',
  // ⭐ EMBEDDING, for the launchpad. Every prop below is optional, and absent means exactly the page
  //    /arc/create and /bnb/create render today. See the note at the top of this component's props.
  embedded = false,
  presetToken = '',
  presetName = '',
  presetDeposit = '',
  presetImage = null,
  // ⭐ A FLOOR FOR A COIN THE CONTRACT CANNOT PRICE (a Clanker coin on Base): { normal, insanity, insanityPool }, whole
  //    coins as decimal strings, priced by the launch page off the coin's own pool. CrazyGame enforces NO floor on an
  //    unpriced coin, so without this the waiting room left the min bet to a guess. Prefills the min bet and is
  //    enforced; ignored whenever the contract has a price of its own.
  pricedFloor = null,
  openAt = 0,
  beforeCreate = null,
  beforeCreateLabel = '',
  onCreated = null,
} = {}) {
  // ⚠️ EVERYTHING chain-specific comes from here: the contract, the coin's name, the URL
  //    prefix, and whether there is an indexer to name a game with.
  const c = chainOf(chain);
  const onChain = chain;
  const router = useRouter();
  const wallet = useEvmWallet(chain);
  const { provider, account, onChain: onRightChain, wantChain } = wallet;
  // '' | 'approving' | 'creating' | 'naming' | 'uploading'
  const [loading, setLoading] = useState('');
  const [tokenAddr, setTokenAddr] = useState(presetToken || '');
  // BNB: the address field used to be the ONLY way in. Solana reads an onboarding registry for its
  // list; there is none here, so lib/bnbGame derives one — see listableTokens. null = still reading.
  const [tokens, setTokens] = useState(null);
  // A preset coin is entered like a pasted address, so the list effect below stands aside for it.
  const [customMode, setCustomMode] = useState(!!presetToken);
  const [token, setToken] = useState(null);
  const [tokenState, setTokenState] = useState('idle'); // idle | checking | ok | bad | refused
  // ⛔ THE EVM TOKEN GATE (lib/evmAccept): why a real token was refused, shown where its verdict would be.
  const [refusal, setRefusal] = useState(null);
  // BNB: { tokens, priced } from the contract. undefined while reading, null if the read failed.
  const [floor, setFloor] = useState(null);
  // ⭐ A LISTED coin's floors (EURC, cirBTC on Arc): priced off its own pool, since the contract prices nothing for it.
  const [listedFl, setListedFl] = useState(null);
  const [priceUsd, setPriceUsd] = useState(null);
  const [platformFeeBps, setPlatformFeeBps] = useState(null);
  const [poolFloor, setPoolFloor] = useState(null);
  // How the gate let the coin in (lib/evmAccept: native, curated, listed, pad): an Arbitrum launchpad coin must be priced.
  const [tokenKind, setTokenKind] = useState(null);
  // ⛔ null = not read yet or unreadable. Only an explicit false hides a game mode: a chain we
  //    could not ask keeps the full list, because hiding a mode on a failed read would quietly
  //    remove Insanity from BSC the first time an RPC hiccuped.
  const [vrfOk, setVrfOk] = useState(null);
  const [allowance, setAllowance] = useState(0n);
  const [balance, setBalance] = useState(0n);
  // The BREAKDOWN, not just the total: deciding whether to send value needs the native half on its
  // own, because the payable path takes the whole stake from native and never touches the wrapper.
  const [spend, setSpend] = useState(null);
  // ⛔ The gas coin, when the deposit is another coin (gasCoinNeed): { need, have } on Arc for EURC / cirBTC, else null.
  const [gasNeed, setGasNeed] = useState(null);
  const [imageFile, setImageFile] = useState(null);
  const [imagePreview, setImagePreview] = useState(null);
  // ⭐ The launchpad's presets. A deposit read from the chain arrives after mount, so it fills the field
  //    when it arrives — but never over a number the host has already typed.
  useEffect(() => {
    if (presetDeposit && presetDeposit !== '0') {
      setForm((f) => (f.initialDeposit ? f : { ...f, initialDeposit: String(presetDeposit) }));
    }
  }, [presetDeposit]);
  useEffect(() => {
    if (!presetImage) return undefined;
    setImageFile((f) => f || presetImage);
    const url = URL.createObjectURL(presetImage);
    setImagePreview((p) => p || url);
    return () => URL.revokeObjectURL(url);
  }, [presetImage]);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    if (!openAt) return undefined;
    const t = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, [openAt]);
  const waitSecs = openAt ? Math.max(0, Number(openAt) - nowSec + 1) : 0;
  const [form, setForm] = useState({
    name: presetName || '',
    initialDeposit: '',
    minBet: '',
    roiPct: '',
    timerDuration: '',
    hostFeePct: '',
    timerMode: 'vanilla',
    timeIncrement: '',
    salvadorMode: 'off',
    salvadorBps: '',
    salvadorStepBps: '',
    salvadorCapBps: '',
  });
  const [errors, setErrors] = useState({});

  function set(key, value) {
    const sanitized = typeof value === 'string' ? value.replace(',', '.') : value;
    setForm(f => ({ ...f, [key]: sanitized }));
    setErrors(e => ({ ...e, [key]: null }));
  }

  const insanity = form.salvadorMode === 'random';

  // ⛔ BNB: THE PLATFORM FEE IS PER TOKEN since the 2026-09-12 deployment — 5% default, 4% by
  //    registry, 3% curated — so it is read for the token actually selected. This used to read the
  //    chain-wide platformFeeBps() once at mount, which quotes 5% on a BNB game that costs 3%, and
  //    the number feeds the net-bet line right under it.
  useEffect(() => {
    const t = tokenAddr.trim();
    if (!c.game || !ADDR_RE.test(t)) { setPlatformFeeBps(null); return; }
    let live = true;
    feeBpsFor(t, onChain).then(v => { if (live) setPlatformFeeBps(v); }).catch(() => { if (live) setPlatformFeeBps(null); });
    return () => { live = false; };
  }, [tokenAddr]);

  // ⛔ ARC HAS NO VRF, SO IT HAS NO INSANITY — and the chain says so itself.
  useEffect(() => {
    let live = true;
    vrfAvailable(onChain).then((v) => { if (live) setVrfOk(v); }).catch(() => {});
    return () => { live = false; };
  }, [onChain]);

  // Anyone who had Insanity selected when the answer arrives is moved off it, so the form can never
  // submit a mode the chain will refuse.
  useEffect(() => {
    if (vrfOk === false) setForm((f) => (f.salvadorMode === 'random' ? { ...f, salvadorMode: 'off' } : f));
  }, [vrfOk]);

  // ⭐ THE COIN IS ON THE LIST, AND IT IS FIRST. Starting a BNB game was impossible from this page:
  //    the only way past the first field was a pasted contract address, and the address of BNB is
  //    the address of a wrapper no player should ever have to learn.
  useEffect(() => {
    if (!c.game) return;
    let live = true;
    listableTokens(account, onChain)
      // ⛔ ONLY COINS THAT CAN HOST (lib/evmAccept). The list is every coin ever played here, and a game made against
      //    the contract directly can have put any coin on it.
      .then(async (list) => {
        const ok = await Promise.all(list.map((t) => acceptance(t.address, onChain).then((a) => a.ok).catch(() => false)));
        if (live) setTokens(list.filter((_, i) => ok[i]));
      })
      .catch(() => { if (live) setTokens([]); });
    return () => { live = false; };
  }, [account]);

  // Same as /create, which opens on list[0] rather than on an empty field. Never overrides a choice
  // already made, and stands aside entirely while a custom address is being pasted.
  useEffect(() => {
    if (!tokens || !tokens.length || customMode) return;
    setTokenAddr((prev) => prev || tokens[0].address);
  }, [tokens, customMode]);

  // BNB: resolve the token the moment the address is complete, so the minimum is on screen before
  // any amount is typed (the operator's ask: "we enter the mint, the page shows us the min").
  useEffect(() => {
    const t = tokenAddr.trim();
    setErrors(e => ({ ...e, token: null }));
    setRefusal(null);
    if (!ADDR_RE.test(t)) { setToken(null); setPriceUsd(null); setTokenState(t ? 'bad' : 'idle'); return; }
    let live = true;
    setTokenState('checking');
    (async () => {
      try {
        const code = await clientFor(onChain).getBytecode({ address: t });
        if (!code || code === '0x') throw new Error('no contract');
        const i = await tokenInfo(t, onChain);
        // tokenInfo falls back to '???' when symbol() fails, which is what a non-token answers.
        if (i.symbol === '???') throw new Error('not a token');
        // ⛔ A REAL TOKEN IS NOT YET A HOSTABLE ONE (lib/evmAccept): the chain's own coin, its curated tokens, or a coin
        //    launched on its pad. Refused here, saying what IS accepted, before a single amount is typed.
        const a = await acceptance(t, onChain);
        if (!a.ok) { if (live) { setToken(null); setRefusal(a.why); setTokenState('refused'); } return; }
        if (live) { setToken(i); setTokenKind(a.kind); setTokenState('ok'); }
      } catch (_) {
        if (live) { setToken(null); setTokenState('bad'); }
      }
    })();
    coinMarket(clientFor(onChain), t)
      .then(m => { if (live) setPriceUsd(m && m.priceUsd != null ? m.priceUsd : null); })
      .catch(() => {});
    return () => { live = false; };
  }, [tokenAddr]);

  // BNB: the floor is the contract's own number, and Insanity has a higher one, so re-read on both.
  useEffect(() => {
    const t = tokenAddr.trim();
    if (!ADDR_RE.test(t) || !c.game) { setFloor(null); return; }
    let live = true;
    setFloor(undefined);
    minBetFloor(t, insanity, onChain)
      .then((f) => { if (live) setFloor(f); })
      .catch(() => { if (live) setFloor(null); });
    // ⛔ And the Insanity pool floor, which the contract enforces for every token EXCEPT the one
    //    it cannot price. 50× the min bet happens to be stricter today (0.05 BNB against 0.04), but
    //    that is an accident of two numbers and not a rule, so the floor is read rather than assumed.
    insanityPoolFloor(t, onChain)
      .then((f) => { if (live) setPoolFloor(f); })
      .catch(() => { if (live) setPoolFloor(null); });
    setListedFl(null);
    // ⭐ ARBITRUM (2026-11-26): a coin from our launchpad is priced on its own curve (lib/tcgLaunchpad curveFloor), as a
    //    listed coin is on its pool: the contract can price neither, so the floors are ours.
    (onChain === 'arbitrum' ? curveFloor(t) : listedFloor(t, onChain))
      .then((f) => { if (live) setListedFl(f); })
      .catch(() => {});
    return () => { live = false; };
  }, [tokenAddr, insanity]);

  useEffect(() => {
    if (!token || !account) return;
    allowanceOf(token.address, account, onChain).then(setAllowance).catch(() => {});
    // ⭐ SPENDABLE, not merely held. On a native game the deposit comes out of BNB that gets
    //    wrapped at submit time, so reading the wrapper alone tells a full wallet it has nothing —
    //    which is what made "start a game" refuse a deposit the user could obviously afford.
    spendableOf(token.address, account, onChain, 'create')
      .then((s) => { setBalance(s.spendable); setSpend(s); })
      .catch(() => {});
    gasCoinNeed(token.address, account, onChain, 'create').then(setGasNeed).catch(() => setGasNeed(null));
  }, [token, account, loading]);

  const dec = token ? token.decimals : 18;
  // ⭐ symbolOf, not token.symbol: nobody holds "WBNB". They hold BNB.
  const sym = symbolOf(token, onChain);
  // ⛔ ON ARC THE GAS IS USDC, WHATEVER THE DEPOSIT IS IN (2026-10-23). Said under the deposit as soon as the coin is
  //    picked, and refused at submit, so a EURC host with no USDC hears it before the wallet does.
  const gasSym = c.viem.nativeCurrency.symbol;
  const gasShown = !!(account && token && gasNeed);
  const gasShort = gasShown && gasNeed.have < gasNeed.need;
  const gasNote = gasShort
    ? `Hosting in ${sym} still needs about ${gasCoinText(gasNeed.need, onChain, true)} ${gasSym} in this wallet for gas: `
      + `on ${c.label} the gas is paid in ${gasSym}, and this wallet holds ${gasCoinText(gasNeed.have, onChain)}. `
      + `Add a little ${gasSym}, then create the game.`
    : '';
  // The page's floor (a launch prices its own coin) or, for a listed coin, our own; ignored when the contract has a price.
  const poolPriced = pricedFloor || listedFl;
  const extFloor = !(floor && floor.priced) && poolPriced ? (insanity ? poolPriced.insanity : poolPriced.normal) || null : null;
  const floorUi = floor && floor.priced ? Number(floor.tokens) / 10 ** dec : extFloor ? Number(extFloor) : 0;
  const autoMinBet = useRef('');
  useEffect(() => {
    if (!extFloor) return;
    setForm((f) => (f.minBet && f.minBet !== autoMinBet.current ? f : { ...f, minBet: extFloor }));
    autoMinBet.current = extFloor;
  }, [extFloor]);
  // ⭐ Below 1, significant digits rather than six places (2026-10-23): cirBTC's floor is ~0.0000033, which six places
  //    printed as 0.000003 — under the real floor, so a host who typed what was shown was refused.
  const fmt = (n) => {
    const x = Number(n);
    return x > 0 && x < 1 ? x.toLocaleString('en-US', { maximumSignificantDigits: 6 }) : x.toLocaleString('en-US', { maximumFractionDigits: 6 });
  };
  // An example amount that clears a floor below 1: three significant digits, rounded UP.
  const ceilSig = (x) => {
    if (!(x > 0)) return 0;
    if (x >= 1) return Math.ceil(x);
    const p = 10 ** (2 - Math.floor(Math.log10(x)));
    return Math.ceil(x * p) / p;
  };
  const usd = (n) => (priceUsd != null && n > 0 ? ` (~$${(n * priceUsd).toFixed(2)})` : '');
  const wei = (s) => { try { return s ? parse(String(s).replace(',', '.'), dec) : null; } catch (_) { return null; } };
  const depositWei = wei(form.initialDeposit);
  // ⭐ HOST IN THE CHAIN'S OWN COIN, IN ONE TRANSACTION. Only when native alone covers the whole
  //    deposit plus gas: msg.value has to equal the deposit exactly, so this cannot top up a
  //    partial wrapper balance. Somebody already holding WBNB keeps the ERC-20 path, which is
  //    cheaper for them — no wrapping at all.
  const payNative = !!(token && spend && spend.wraps && depositWei
    && spend.native >= depositWei + spend.reserve);
  // ⛔ AND NO ALLOWANCE ON THAT PATH. The contract wraps into its OWN balance, so there is nothing
  //    for it to pull and nothing to approve.
  const needsApproval = !payNative && !!(token && depositWei && depositWei > allowance);

  function validate() {
    const e = {};
    if (!token) e.token = tokenState === 'refused' && refusal ? refusal
      : tokenAddr.trim() ? `That address is not a token on ${c.label}`
      : customMode ? 'Paste the token address first' : 'Pick a token first';
    if (!form.name || form.name.length < 3 || form.name.length > 30)
      e.name = 'Game name must be 3-30 characters';

    const depW = wei(form.initialDeposit);
    const minW = wei(form.minBet);
    if (!form.initialDeposit || !depW || depW <= 0n)
      e.initialDeposit = floorUi > 0 ? `Minimum deposit is ${fmt(floorUi)} ${sym}` : 'Enter a deposit';
    else if (floorUi > 0 && pf(form.initialDeposit) < floorUi)
      e.initialDeposit = `Minimum deposit is ${fmt(floorUi)} ${sym}`;
    if (!form.minBet || !minW || minW <= 0n)
      e.minBet = floorUi > 0 ? `Minimum bet is ${fmt(floorUi)} ${sym}` : 'Enter a minimum bet';
    // BNB: compare in base units against the contract's exact figure, not a rounded display value.
    else if (floor && floor.priced && minW < floor.tokens)
      e.minBet = `Minimum bet is ${fmt(floorUi)} ${sym}`;
    else if (extFloor && wei(extFloor) && minW < wei(extFloor))
      e.minBet = `Minimum bet is ${extFloor} ${sym} — the real-money floor at this coin’s pool price`;
    // ⛔ NEVER A LAUNCHPAD COIN WITHOUT ITS FLOOR: the contract enforces none on one, so a curve that could not be read
    //    just now must refuse the game, not let it through with any minimum at all.
    if (onChain === 'arbitrum' && tokenKind === 'pad' && !(floor && floor.priced) && !poolPriced) {
      e.minBet = 'This coin’s price on the launchpad could not be read yet, so its minimum bet cannot be set. Try again in a moment.';
    }
    if (pf(form.minBet) > pf(form.initialDeposit))
      e.minBet = 'Min bet cannot exceed initial deposit';

    // BNB: CrazyGame.createGame bands. Insanity 50-150, everything else 20-100.
    const roi = pf(form.roiPct);
    if (insanity) {
      if (!form.roiPct || !(roi >= 50 && roi <= 150)) e.roiPct = 'Insanity games need ROI between 50% and 150%';
    } else if (!form.roiPct || !(roi >= 20 && roi <= 100)) {
      e.roiPct = 'ROI must be between 20% and 100%';
    }
    // BNB: 5 minutes, not Solana's 1. The contract requires timerDuration >= 300.
    const tmin = parseInt(form.timerDuration);
    if (!form.timerDuration || !(tmin >= 5 && tmin <= 1440))
      e.timerDuration = 'Timer must be between 5 and 1440 minutes (24 hours)';
    if (!form.hostFeePct || pf(form.hostFeePct) < 1 || pf(form.hostFeePct) > 5)
      e.hostFeePct = 'Host fee must be between 1% and 5%';
    if (form.timerMode !== 'vanilla') {
      const inc = parseInt(form.timeIncrement);
      if (!form.timeIncrement || !(inc >= 1 && inc <= 120))
        e.timeIncrement = 'Time increment must be between 1 and 120 minutes';
      // BNB: the contract also requires the increment to be no longer than the timer.
      else if (tmin > 0 && inc > tmin)
        e.timeIncrement = 'Time increment cannot be longer than the timer';
    }

    // ⭐ PER CHAIN: Arc's contract enforces reduced bands since 2026-09-16, BSC's the original ones.
    const sb = salvadorBandsOf(onChain);
    if (form.salvadorMode === 'fixed') {
      const b = pf(form.salvadorBps);
      if (!form.salvadorBps || b < sb.fixed[0] || b > sb.fixed[1])
        e.salvadorBps = `Salvation reward must be between ${sb.fixed[0]}% and ${sb.fixed[1]}%`;
    }
    if (form.salvadorMode === 'progressive') {
      const b = pf(form.salvadorBps), st = pf(form.salvadorStepBps), c = pf(form.salvadorCapBps);
      if (!form.salvadorBps || b < sb.base[0] || b > sb.base[1])
        e.salvadorBps = `Starting bounty must be between ${sb.base[0]}% and ${sb.base[1]}%`;
      if (!form.salvadorStepBps || st < sb.step[0] || st > sb.step[1])
        e.salvadorStepBps = `Step increase must be between ${sb.step[0]}% and ${sb.step[1]}%`;
      if (!form.salvadorCapBps || c < sb.cap[0] || c > sb.cap[1])
        e.salvadorCapBps = `Cap must be between ${sb.cap[0]}% and ${sb.cap[1]}%`;
    }

    // BNB: the chain's own arithmetic, `(grossDeposit / minBet) * roiBps >= 50000`, integer division
    // included, so a game the preview calls fine is a game the contract accepts.
    if (depW && minW && minW > 0n && roi > 0) {
      const score = Number(depW / minW) * Math.round(roi * 100);
      if (score < 50000) e.minBet = 'Game parameters too easy to farm — increase ROI or reduce min bet ratio';
      // 🩸 A 50× DEPOSIT-TO-MIN-BET RULE WAS HERE AND IS DELETED. The contract's own ratio was
      //    deleted on 2026-09-15 for scaling with the min bet — picking a larger minimum multiplied
      //    the deposit demanded, where Solana gates the same mode on one absolute. This copy was
      //    worse than the contract's in a way nobody had noticed: the chain applied the ratio ONLY
      //    to tokens it could not price, and this applied it to every token, so the page refused
      //    games the chain would have accepted. The absolute pool floor below is the real rule.
    }
    if (insanity && depW && !(poolFloor && poolFloor.priced) && poolPriced && poolPriced.insanityPool
      && wei(poolPriced.insanityPool) && depW < wei(poolPriced.insanityPool) && !e.initialDeposit) {
      e.initialDeposit = `Insanity needs a starting pool of at least ${poolPriced.insanityPool} ${sym} (0.01 ETH at this coin’s pool price)`;
    }
    if (insanity && depW && poolFloor && poolFloor.priced && depW < poolFloor.tokens && !e.initialDeposit) {
      e.initialDeposit = `Insanity needs a starting pool of at least ${fmt(Number(poolFloor.tokens) / 10 ** dec)} ${sym}`;
    }
    if (account && token && depW && balance < depW && !e.initialDeposit) {
      // ⛔ Say which it is. On Arc a wallet can hold the whole deposit and still be unable to place
      //    it, because creating the game is paid for out of the same USDC.
      e.initialDeposit = spend && spend.reserve > 0n && spend.held >= depW
        ? `You hold ${fmtUnits(spend.held, dec)} ${sym}, but creating the game needs about `
          + `${fmtUnits(spend.reserve, dec)} of it for gas. The most you can deposit is ${fmtUnits(balance, dec)} ${sym}`
        : `Your balance is ${fmtUnits(balance, dec)} ${sym}, below the deposit`;
    }
    if (gasShort && !e.initialDeposit) e.initialDeposit = gasNote;

    setErrors(e);
    return Object.keys(e).length === 0;
  }

  async function handleSubmit() {
    if (!validate()) return;
    if (!account || !onRightChain) return;
    // Same moderation pre-check as /create, same endpoint and the same single word list server-side.
    // FAILS OPEN, deliberately: a positioning filter, not a safety gate.
    try {
      const modRes = await fetch(`${API}/api/moderation/name-check`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: form.name }),
      });
      const mod = await modRes.json();
      if (mod && mod.ok === false) return toast.error('That name contains a word we do not allow');
    } catch (_) { /* fail open */ }
    // Same duplicate check as /create, asked BEFORE anything is signed. A name is unique per host,
    // and a duplicate found only after the game exists leaves that game with no name at all.
    try {
      // ⭐ SCOPED BY CHAIN NOW. This used to be skipped off BSC because the endpoint resolved one
      //    hardcoded contract, so asking it about an Arc game answered about a different chain's.
      const t = await fetch(`${API}/api/bnb/games/name-taken?chain=${onChain}`
        + `&host=${account}&name=${encodeURIComponent(form.name.trim())}`);
      const tj = await t.json();
      if (tj && tj.taken) return toast.error(`You already have a game named "${form.name}"`);
    } catch (_) {
      // Don't block if check fails (as /create)
    }

    const depW = wei(form.initialDeposit);
    const minW = wei(form.minBet);
    const roiBps = Math.round(pf(form.roiPct) * 100);
    const hostFeeBps = Math.round(pf(form.hostFeePct) * 100);
    const timerMode = form.timerMode === 'vanilla' ? 0 : 1;
    const timerDuration = parseInt(form.timerDuration) * 60;
    const timeIncrement = timerMode === 1 ? parseInt(form.timeIncrement) * 60 : 0;
    const s = SALVADOR_NUM[form.salvadorMode];
    // Insanity configures NOTHING: its rate comes from the table, and createGame rejects a non-zero
    // rate rather than accept and silently ignore it.
    const salvador = s === 1 ? [1, Math.round(pf(form.salvadorBps) * 100), 0, 0]
      : s === 2 ? [2, Math.round(pf(form.salvadorBps) * 100), Math.round(pf(form.salvadorStepBps) * 100), Math.round(pf(form.salvadorCapBps) * 100)]
      : s === 3 ? [3, 0, 0, 0]
      : [0, 0, 0, 0];

    try {
      // ⛔ ONE TRANSACTION WHERE THE CHAIN'S OWN COIN CAN PAY FOR IT. The contract takes the value,
      //    wraps it itself and measures what arrived — so there is no wrap to sign and no allowance
      //    to grant. Everything else, including a native game funded from an existing wrapper
      //    balance, still wraps the shortfall and approves, exactly as before.
      // ⭐ THE LAUNCHPAD'S LAST CHECK, before anything is approved or sent. It throws to abort, and its
      //    message is what the host reads — so a refusal here costs nothing but a click.
      if (beforeCreate) {
        setLoading('preparing');
        await beforeCreate();
      }
      if (!payNative) {
        if (isWrappedNative(token.address, onChain)) {
          setLoading('wrapping');
          await ensureWrappedFor(provider, account, token.address, depW, onChain);
        }
        // BNB: an ERC-20 must be approved before createGame can pull the deposit.
        if (depW > allowance) {
          setLoading('approving');
          await approve(provider, account, token.address, depW, onChain);
        }
      }
      setLoading('creating');
      const rc = await createGame(provider, account, [
        token.address, depW, minW, BigInt(roiBps), BigInt(hostFeeBps),
        BigInt(timerMode), BigInt(timerDuration), BigInt(timeIncrement), salvador,
      ], payNative ? depW : undefined, onChain);
      const id = gameIdFrom(rc, c.game) ?? Number(await gameCount(onChain));
      toast.success('Game created! ✓');

      // BNB: the contract takes no name, so the API binds it to the creating transaction. Best
      // effort: the game is real and playing, and a name that did not attach is cosmetic.
      setLoading('naming');
      try {
        // ⚠️ TWELVE, NOT SIX. The name can only be bound once the game is IN THE LEDGER, and how
        //    long that takes is a property of the chain: Arc buries a block in about eight seconds
        //    and the poll adds three, so six attempts at 2.5s was a near miss. BSC's slower blocks
        //    made the old number fit by accident rather than by design. Same budget as the image
        //    upload below, which waits on exactly the same row.
        for (let i = 0; i < 12; i++) {
          const r = await fetch(`${API}/api/bnb/games/${id}/name?chain=${onChain}`, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name: form.name.trim(), txHash: rc.transactionHash }),
          });
          const j = await r.json().catch(() => ({}));
          if ((r.ok && j.ok) || !j.retry) break;   // only "not indexed yet" is worth waiting for
          await new Promise(res => setTimeout(res, 2500));
        }
      } catch (_) { /* cosmetic */ }

      // Optional custom image, exactly as /create does it: wait for the game to be indexed, then
      // POST the multipart. BNB's indexer trails the chain by its confirmations, so it gets a few
      // more tries than Solana's eight.
      if (imageFile) {
        setLoading('uploading');
        try {
          let uploaded = false;
          for (let attempt = 0; attempt < 12; attempt++) {
            const fd = new FormData();
            fd.append('image', imageFile);
            const r = await fetch(`${API}/api/bnb/games/${id}/image?chain=${onChain}`, { method: 'POST', body: fd });
            if (r.ok) { uploaded = true; break; }
            if (r.status !== 404) { const d = await r.json().catch(() => ({})); throw new Error(d.error || 'Upload failed'); }
            await new Promise(res => setTimeout(res, 2500));
          }
          toast[uploaded ? 'success' : 'error'](uploaded ? 'Image uploaded ✓' : 'Game is still indexing, the image did not attach');
        } catch (e) {
          toast.error('Image upload failed: ' + (e.message || 'try later'));
        }
      }
      if (onCreated) onCreated({ gameId: id, hash: rc.transactionHash });
      else router.push(c.home + '/' + id);
    } catch (e) {
      toast.error(parseError(e, c.viem.nativeCurrency.symbol));
    } finally {
      setLoading('');
    }
  }

  const inputStyle = (key) => ({
    width: '100%',
    background: 'var(--bg)',
    border: `1px solid ${errors[key] ? 'var(--accent-red)' : 'var(--border)'}`,
    color: 'var(--text-primary)',
    padding: '12px 16px',
    fontSize: '16px',
    fontFamily: 'var(--font-body)',
    outline: 'none',
    transition: 'border-color 0.2s',
  });

  const labelStyle = {
    fontSize: '11px',
    color: 'var(--text-muted)',
    letterSpacing: '0.1em',
    marginBottom: '8px',
    display: 'block',
  };

  const errorStyle = {
    fontSize: '11px',
    color: 'var(--accent-red)',
    marginTop: '6px',
  };

  const hintStyle = { fontSize: '11px', color: 'var(--text-muted)', marginTop: '6px' };

  const fieldStyle = {
    marginBottom: '24px',
  };

  const deposit = pf(form.initialDeposit) || 0;
  const minBet = pf(form.minBet) || 0;
  const roi = pf(form.roiPct) || 0;
  const hostFee = pf(form.hostFeePct) || 0;
  const platformFee = platformFeeBps != null ? platformFeeBps / 100 : 0;
  const totalFees = hostFee + platformFee;
  const netBet = minBet * (1 - totalFees / 100);
  // BNB: integer division on the ratio, as the contract does it.
  const minBetWei = wei(form.minBet);
  const formulaValue = depositWei && minBetWei && minBetWei > 0n ? Number(depositWei / minBetWei) * Math.round(roi) : 0;
  const formulaOk = formulaValue >= 500;
  const timerSecs = (parseInt(form.timerDuration) || 0) * 60;
  const timerDisplay = timerSecs >= 3600
    ? `${(timerSecs / 3600).toFixed(1)}h`
    : timerSecs >= 60
      ? `${Math.floor(timerSecs / 60)}m`
      : `${timerSecs}s`;
  const platformFeeLabel = platformFeeBps == null ? '—'
    : (platformFeeBps % 100 === 0 ? (platformFeeBps / 100).toString() : (platformFeeBps / 100).toFixed(1)) + '%';

  if (!account) {
    if (embedded) {
      return <div style={{ color: 'var(--text-secondary)', fontSize: '14px' }}>Connect your wallet to set up the game.</div>;
    }
    return (
      <>
        <Navbar />
        <main style={{ maxWidth: '600px', margin: '0 auto', padding: '80px 24px', textAlign: 'center' }}>
          <ChainBanner chain={onChain} />
          <div className="h-display-lg" style={{ fontFamily: 'var(--font-display)', marginBottom: '24px' }}>
            HOST A GAME
          </div>
          <p style={{ color: 'var(--text-secondary)', marginBottom: '32px' }}>
            Connect your wallet to create a game.
          </p>
          <WalletBar wallet={wallet} />
        </main>
      </>
    );
  }

  const buttonLabel = !c.game ? 'NOT CONFIGURED'
    : !onRightChain ? 'SWITCH TO ' + wantChain.label.toUpperCase()
    : loading === 'wrapping' ? 'WRAPPING…'
    : loading === 'approving' ? 'APPROVING…'
    : loading === 'creating' ? 'CREATING...'
    : loading === 'naming' ? 'NAMING…'
    : loading === 'uploading' ? 'UPLOADING IMAGE…'
    : loading === 'preparing' ? (beforeCreateLabel || 'CHECKING…')
    : waitSecs > 0 ? `OPENS IN ${Math.floor(waitSecs / 60)}m ${String(waitSecs % 60).padStart(2, '0')}s`
    : 'CREATE GAME';
  const buttonOff = !!loading || !onRightChain || !c.game || waitSecs > 0;
  // A <main> inside the launchpad's <main> is not valid HTML, so an embedded form renders in a <div>.
  const Shell = embedded ? 'div' : 'main';

  return (
    <>
      {!embedded && <Navbar />}
      <Shell style={embedded ? {} : { maxWidth: '900px', margin: '0 auto', padding: '40px 24px' }}>
        {!embedded && <ChainBanner chain={onChain} />}

        {!embedded && <h1 className="h-display-lg" style={{ marginBottom: '8px' }}>HOST A GAME</h1>}
        {!embedded && (
          <p style={{ color: 'var(--text-secondary)', marginBottom: '24px', fontSize: '14px' }}>
            Set your parameters. Your initial deposit starts the pool and is your first bet.
          </p>
        )}

        {/* BNB: the connect/network strip, which Solana gets from its Navbar wallet button. */}
        {!embedded && <div style={{ marginBottom: '32px' }}><WalletBar wallet={wallet} /></div>}

        <div className="grid-form-preview" style={{ gap: '32px' }}>

          {/* Form */}
          <div>
            <div style={fieldStyle}>
              <label style={labelStyle}>TOKEN<Tooltip>The token this game plays in: {acceptedText(onChain)}. The ones already played here are on the list, and a coin launched on the pad can be pasted as its contract address. Other coins are refused, because an EVM coin&apos;s code can let its owner mint more, freeze wallets or pause transfers.</Tooltip></label>
              {/* A preset coin is fixed: no picker, no paste box — the verdict below still names it. */}
              {presetToken ? null : tokens === null ? (
                <div style={{ color: 'var(--text-muted)', fontSize: '13px', padding: '12px 0' }}>Loading tokens…</div>
              ) : (
                <select
                  value={customMode ? '__custom__' : tokenAddr}
                  onChange={e => {
                    const v = e.target.value;
                    if (v === '__custom__') { setCustomMode(true); setTokenAddr(''); }
                    else { setCustomMode(false); setTokenAddr(v); }
                  }}
                  style={{ ...inputStyle('token'), fontSize: '14px', letterSpacing: '0.05em', cursor: 'pointer' }}
                >
                  {tokens.map(t => (
                    <option key={t.address} value={t.address}>
                      {symbolOf(t, onChain)}{t.spendable ? `  —  ${fmtUnits(t.spendable, t.decimals)}` : ''}
                    </option>
                  ))}
                  <option value="__custom__">＋ Custom token (paste address)</option>
                </select>
              )}
              {/* [onboarding UX, as /create] State the gate BEFORE they paste, so a refusal is never a surprise. */}
              {customMode && !presetToken && (
                <div style={{ marginTop: '10px', padding: '10px 12px', border: '1px solid var(--border)', background: 'var(--bg)', fontSize: '11px', color: 'var(--text-muted)', lineHeight: 1.7 }}>
                  <div style={{ color: 'var(--text-secondary)', fontWeight: '700', marginBottom: '4px', letterSpacing: '0.05em' }}>WHAT IS ACCEPTED</div>
                  • <b>{acceptedText(onChain)}</b><br />
                  • Other coins are refused — an EVM coin&apos;s code can let its owner <b>mint more, freeze wallets or pause transfers</b>, and that would trap the pot
                </div>
              )}
              {customMode && !presetToken && (
                <input
                  type="text"
                  placeholder="Paste the token contract address (0x…)"
                  value={tokenAddr}
                  onChange={e => setTokenAddr(e.target.value.trim())}
                  spellCheck={false}
                  autoFocus
                  style={{ ...inputStyle('token'), marginTop: '10px', fontFamily: 'monospace', fontSize: '13px' }}
                />
              )}
              {errors.token && <div style={errorStyle}>{errors.token}</div>}
              {!errors.token && tokenState === 'checking' && <div style={hintStyle}>Checking…</div>}
              {!errors.token && customMode && tokenState === 'bad' && <div style={errorStyle}>That doesn&apos;t look like a token contract on {c.label}</div>}
              {!errors.token && tokenState === 'refused' && refusal && <div style={errorStyle}>{refusal}</div>}
              {token && (
                <div style={{ marginTop: '10px', padding: '12px 14px', border: '1px solid var(--accent)', background: 'var(--accent-dim)', fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                  <div style={{ color: 'var(--accent)', fontWeight: '700' }}>✓ {sym}{token.name && !isWrappedNative(token.address, onChain) ? ` · ${token.name}` : ''}</div>
                  <div>
                    Min bet{insanity ? ' (Insanity)' : ''}:{' '}
                    {floor === undefined ? '…'
                      : floor && floor.priced ? `${fmt(floorUi)} ${sym}${usd(floorUi)}`
                      : floor && extFloor ? `${fmt(extFloor)} ${sym} (the real-money floor at this coin’s pool price)`
                      : floor ? 'no on-chain minimum, no price source knows this token (the anti-farming formula still applies)'
                      : 'could not be read right now (the contract still enforces it)'}
                  </div>
                  <div>Platform fee: {platformFeeLabel}</div>
                  <div>Your balance: {fmtUnits((spend && spend.wraps ? spend.held + spend.native : spend && spend.reserve > 0n ? spend.held : balance), dec)} {sym}</div>
                  <div style={{ marginTop: '6px', opacity: 0.8 }}>Games play in {sym}, which can be volatile — winning more {sym} can still be a loss in USD.</div>
                </div>
              )}
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>GAME IMAGE (OPTIONAL)<Tooltip>Upload a square image for your game, like a token logo. If you skip it, we use the token&apos;s own logo. PNG, JPG, WEBP or GIF, up to 3MB.</Tooltip></label>
              <div style={{ display: 'flex', gap: '14px', alignItems: 'center' }}>
                <div style={{ width: '72px', height: '72px', borderRadius: '12px', overflow: 'hidden', background: 'var(--bg)', border: '1px dashed var(--border)', flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  {imagePreview
                    ? <img src={imagePreview} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    : <span style={{ color: 'var(--text-muted)', fontSize: '24px', lineHeight: 1 }}>+</span>}
                </div>
                <div style={{ minWidth: 0 }}>
                  <label style={{ display: 'inline-block', cursor: 'pointer', border: '1px solid var(--accent)', color: 'var(--accent)', borderRadius: '6px', padding: '8px 16px', fontSize: '12px', letterSpacing: '0.06em', fontWeight: 700 }}>
                    {imageFile ? 'CHANGE IMAGE' : 'UPLOAD IMAGE'}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      onChange={e => { const f = e.target.files?.[0] || null; setImageFile(f); setImagePreview(prev => { if (prev) URL.revokeObjectURL(prev); return f ? URL.createObjectURL(f) : null; }); }}
                      style={{ display: 'none' }}
                    />
                  </label>
                  {imageFile && <button type="button" onClick={() => { setImageFile(null); setImagePreview(prev => { if (prev) URL.revokeObjectURL(prev); return null; }); }} style={{ marginLeft: '10px', background: 'none', border: 'none', color: 'var(--text-muted)', fontSize: '11px', cursor: 'pointer', textDecoration: 'underline' }}>remove</button>}
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '8px' }}>
                    {imageFile ? `${imageFile.name} (${Math.round(imageFile.size / 1024)} KB)` : 'Square recommended, e.g. 500×500. Shown as a coin-style avatar.'}
                  </div>
                </div>
              </div>
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>GAME NAME</label>
              <input
                type="text"
                placeholder="e.g. DEGEN HUNT"
                value={form.name}
                onChange={e => set('name', e.target.value)}
                style={inputStyle('name')}
              />
              {errors.name && <div style={errorStyle}>{errors.name}</div>}
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>INITIAL DEPOSIT ({sym})<Tooltip>Funds the starting pool. Goes into the game, minus the host and platform fees. You only get it back if you win the game yourself.</Tooltip></label>
              <input
                type="text"
                placeholder={floorUi > 0 ? `e.g. ${fmt(ceilSig(floorUi * 10))}` : 'e.g. 100'}
                value={form.initialDeposit}
                onChange={e => set('initialDeposit', e.target.value)}
                style={inputStyle('initialDeposit')}
              />
              {errors.initialDeposit && <div style={errorStyle}>{errors.initialDeposit}</div>}
              {!errors.initialDeposit && gasShown ? (gasShort
                ? <div style={{ ...hintStyle, color: 'var(--status-warn-fg)' }}>{gasNote}</div>
                : <div style={hintStyle}>Gas on {c.label} is paid in {gasSym}: about {gasCoinText(gasNeed.need, onChain, true)} {gasSym} to create this game, from the {gasCoinText(gasNeed.have, onChain)} {gasSym} in this wallet.</div>) : null}
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>MINIMUM BET ({sym})<Tooltip>Smallest bet a player can place. Lower min bet means more action but easier to farm; higher means fewer bets but more meaningful ones.</Tooltip></label>
              <input
                type="text"
                placeholder={floorUi > 0 ? `e.g. ${fmt(ceilSig(floorUi))}` : 'e.g. 1'}
                value={form.minBet}
                onChange={e => set('minBet', e.target.value)}
                style={inputStyle('minBet')}
              />
              {errors.minBet && <div style={errorStyle}>{errors.minBet}</div>}
              {token && floor && floor.priced && <div style={hintStyle}>On-chain minimum for {sym}: {fmt(floorUi)}{usd(floorUi)}</div>}
              {token && floor && !floor.priced && extFloor && <div style={hintStyle}>Minimum for {sym}: {fmt(extFloor)}, the real-money floor at this coin’s pool price.</div>}
              {token && floor && !floor.priced && !extFloor && <div style={hintStyle}>No on-chain minimum for {sym}: no price source knows this token.</div>}
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>ROI TARGET (%)<Tooltip>How much each bet must accumulate before the bettor can withdraw. Every new bet is split equally among the still-open prior bets — once a bet has earned (bet x ROI%) on top of itself, the bettor can cash out at bet + ROI. Higher % means harder to hit, but larger payout.</Tooltip></label>
              <input
                type="text"
                placeholder="e.g. 50"
                value={form.roiPct}
                onChange={e => set('roiPct', e.target.value)}
                style={inputStyle('roiPct')}
              />
              {errors.roiPct && <div style={errorStyle}>{errors.roiPct}</div>}
              <div style={hintStyle}>
                Players withdraw when their bet grows by this percentage
              </div>
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>HOST FEE (1-5%)<Tooltip>Your cut of every bet placed in this game. Deducted before the bet enters the pool and sent straight to your wallet.</Tooltip></label>
              <input
                type="text"
                placeholder="e.g. 2"
                value={form.hostFeePct}
                onChange={e => set('hostFeePct', e.target.value)}
                style={inputStyle('hostFeePct')}
              />
              {errors.hostFeePct && <div style={errorStyle}>{errors.hostFeePct}</div>}
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>TIMER MODE</label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {TIMER_MODES.map(mode => (
                  <div
                    key={mode.value}
                    onClick={() => set('timerMode', mode.value)}
                    style={{
                      border: `1px solid ${form.timerMode === mode.value ? 'var(--accent)' : 'var(--border)'}`,
                      background: form.timerMode === mode.value ? 'var(--accent-dim)' : 'var(--bg)',
                      padding: '12px 16px',
                      cursor: 'pointer',
                      transition: 'all 0.2s',
                    }}
                  >
                    <div style={{
                      fontSize: '13px',
                      color: form.timerMode === mode.value ? 'var(--accent)' : 'var(--text-primary)',
                      marginBottom: '2px',
                      letterSpacing: '0.05em',
                    }}>
                      {mode.label}
                    </div>
                    <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                      {mode.desc}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>
                {form.timerMode === 'vanilla' ? 'TIMER DURATION (MINUTES)' : 'INITIAL TIMER (MINUTES)'}
                <Tooltip>Minutes the timer starts at. In Fixed mode, every bet resets it to this value. In Cumulative, this is the starting time before any bets push it forward. At least 5 minutes.</Tooltip>
              </label>
              <input
                type="text"
                placeholder="e.g. 60"
                value={form.timerDuration}
                onChange={e => set('timerDuration', e.target.value)}
                style={inputStyle('timerDuration')}
              />
              {errors.timerDuration && <div style={errorStyle}>{errors.timerDuration}</div>}
            </div>

            {form.timerMode !== 'vanilla' && (
              <div style={fieldStyle}>
                <label style={labelStyle}>
                  TIME INCREMENT (MINUTES)
                  <Tooltip>Minutes added to the timer by each new bet.</Tooltip>
                </label>
                <input
                  type="text"
                  placeholder="e.g. 10"
                  value={form.timeIncrement}
                  onChange={e => set('timeIncrement', e.target.value)}
                  style={inputStyle('timeIncrement')}
                />
                {errors.timeIncrement && <div style={errorStyle}>{errors.timeIncrement}</div>}
              </div>
            )}

            <div style={{ marginBottom: '24px' }}>
              <label style={labelStyle}>
                GAME MODE
              </label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {GAME_MODES.filter(m => m.value !== 'random' || vrfOk !== false).map(mode => (
                  <div
                    key={mode.value}
                    onClick={() => set('salvadorMode', mode.value)}
                    style={{
                      border: `1px solid ${form.salvadorMode === mode.value ? 'var(--accent)' : 'var(--border)'}`,
                      background: form.salvadorMode === mode.value ? 'var(--accent-dim)' : 'var(--bg)',
                      padding: '12px 16px',
                      cursor: 'pointer',
                      transition: 'all 0.2s',
                    }}
                  >
                    <div style={{
                      fontSize: '13px',
                      color: form.salvadorMode === mode.value ? 'var(--accent)' : 'var(--text-primary)',
                      marginBottom: '2px',
                      letterSpacing: '0.05em',
                    }}>
                      {mode.label}
                    </div>
                    <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                      {mode.desc}
                    </div>
                  </div>
                ))}
              </div>
              {vrfOk === false && (
                <div style={{ ...hintStyle, marginTop: '8px' }}>
                  Insanity is not offered on {c.label}: it needs an on-chain randomness source, and this
                  chain has none. Every other mode works exactly as it does elsewhere.
                </div>
              )}
              {form.salvadorMode === 'fixed' && (
                <div style={{ marginTop: '12px' }}>
                  <label style={{ ...labelStyle, marginBottom: '4px' }}>SALVATION REWARD (% OF POOL)<Tooltip>% of the pool paid out when one player saves another (their bet pushes the previous bettor past ROI).</Tooltip></label>
                  <input type="text" placeholder="e.g. 2" value={form.salvadorBps} onChange={e => set('salvadorBps', e.target.value)} style={inputStyle('salvadorBps')} />
                  {errors.salvadorBps && <div style={errorStyle}>{errors.salvadorBps}</div>}
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '4px' }}>0.5-3% of the unreserved pool, paid to the bettor who saves another player</div>
                </div>
              )}
              {form.salvadorMode === 'progressive' && (
                <div style={{ marginTop: '12px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <div>
                    <label style={{ ...labelStyle, marginBottom: '4px' }}>STARTING BOUNTY % (0.5-1%)<Tooltip>Initial salvation reward. Grows by Step % with every save, up to the Cap.</Tooltip></label>
                    <input type="text" placeholder="e.g. 0.5" value={form.salvadorBps} onChange={e => set('salvadorBps', e.target.value)} style={inputStyle('salvadorBps')} />
                    {errors.salvadorBps && <div style={errorStyle}>{errors.salvadorBps}</div>}
                  </div>
                  <div>
                    <label style={{ ...labelStyle, marginBottom: '4px' }}>STEP INCREASE % (0.1-0.5%)<Tooltip>How much the bounty grows after each save.</Tooltip></label>
                    <input type="text" placeholder="e.g. 0.2" value={form.salvadorStepBps} onChange={e => set('salvadorStepBps', e.target.value)} style={inputStyle('salvadorStepBps')} />
                    {errors.salvadorStepBps && <div style={errorStyle}>{errors.salvadorStepBps}</div>}
                  </div>
                  <div>
                    <label style={{ ...labelStyle, marginBottom: '4px' }}>CAP % (2-5%)<Tooltip>Maximum the bounty can grow to. Hard-capped to keep salvation rewards from depleting the prize pool.</Tooltip></label>
                    <input type="text" placeholder={'e.g. ' + salvadorBandsOf(onChain).cap[1]} value={form.salvadorCapBps} onChange={e => set('salvadorCapBps', e.target.value)} style={inputStyle('salvadorCapBps')} />
                    {errors.salvadorCapBps && <div style={errorStyle}>{errors.salvadorCapBps}</div>}
                  </div>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>Bounty starts at {form.salvadorBps || '?'}%, increases by {form.salvadorStepBps || '?'}% each save, capped at {form.salvadorCapBps || '?'}%</div>
                </div>
              )}
              {form.salvadorMode === 'random' && (
                <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '10px', lineHeight: 1.6 }}>
                  Needs a starting deposit of at least 50× the minimum bet, and ROI between 50% and 150%.
                </div>
              )}
            </div>

            <button
              onClick={handleSubmit}
              disabled={buttonOff}
              style={{
                width: '100%',
                background: 'var(--accent)',
                color: '#000',
                border: 'none',
                padding: '20px',
                fontFamily: 'var(--font-display)',
                fontSize: '28px',
                letterSpacing: '0.05em',
                cursor: buttonOff ? 'not-allowed' : 'pointer',
                transition: 'opacity 0.2s',
                opacity: buttonOff ? 0.5 : 1,
              }}
              onMouseEnter={e => !buttonOff && (e.currentTarget.style.opacity = '0.85')}
              onMouseLeave={e => !buttonOff && (e.currentTarget.style.opacity = '1')}
            >
              {buttonLabel}
            </button>
            {/* BNB: say up front that an ERC-20 deposit means a second wallet prompt. */}
            {needsApproval && !loading && (
              <div style={{ ...hintStyle, textAlign: 'center', marginTop: '10px' }}>
                Two wallet prompts: approve the deposit, then create the game.
              </div>
            )}
          </div>

          {/* Live preview */}
          <div style={{ position: 'sticky', top: '80px', alignSelf: 'start' }}>
            <div style={{
              border: '1px solid var(--border)',
              background: 'var(--bg-card)',
              padding: '24px',
            }}>
              <h3 style={{ fontSize: '20px', marginBottom: '20px' }}>PREVIEW</h3>
              {[
                { label: 'INITIAL POOL', tip: 'Your initial deposit minus host + platform fees. This is what actually funds the pool at launch.', value: deposit > 0 ? `${fmt(deposit * (1 - totalFees / 100))} ${sym}` : '—' },
                { label: 'MIN BET', value: minBet > 0 ? `${fmt(minBet)} ${sym}` : '—' },
                { label: 'NET BET (AFTER FEES)', tip: 'Min bet minus host + platform fees. This is what actually enters the pool from each minimum bet.', value: netBet > 0 ? `${fmt(netBet)} ${sym}` : '—' },
                { label: 'TIMER', value: timerSecs > 0 ? timerDisplay : '—' },
                { label: 'HOST FEE', value: hostFee > 0 ? `${hostFee}%` : '—' },
                { label: 'PLATFORM FEE', tip: "Platform's cut of every bet.", value: platformFeeLabel },
                ...(form.salvadorMode !== 'off' ? [{ label: 'SALVADOR', value: form.salvadorMode === 'fixed' ? `FIXED ${form.salvadorBps || '?'}%` : form.salvadorMode === 'random' ? 'INSANITY (VRF)' : `PROGRESSIVE ${form.salvadorBps || '?'}%-${form.salvadorCapBps || '?'}%` }] : []),
                { label: 'THE ANTI-FARMING FORMULA', value: deposit > 0 && minBet > 0 && roi > 0 ? formulaValue.toString() : '—', special: true, ok: formulaOk },
              ].map(row => (
                <div key={row.label} style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  padding: '10px 0',
                  borderBottom: '1px solid var(--border)',
                  fontSize: '13px',
                }}>
                  <span style={{ fontSize: '11px', color: 'var(--text-muted)', letterSpacing: '0.05em', display: 'inline-flex', alignItems: 'center' }}>
                    {row.label}
                    {row.tip && <Tooltip>{row.tip}</Tooltip>}
                  </span>
                  <span style={{ color: row.special ? (row.value === '—' ? 'var(--text-muted)' : row.ok ? '#22c55e' : 'var(--accent-red)') : row.value === '—' ? 'var(--text-muted)' : 'var(--text-primary)' }}>
                    {row.special && row.value !== '—' ? (row.ok ? `${row.value} ✓` : `${row.value} ✗ (min 500)`) : row.value}
                  </span>
                </div>
              ))}
            </div>
            <div style={{ marginTop: '16px', padding: '12px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: '4px', fontSize: '11px', color: 'var(--text-muted)', lineHeight: '1.6' }}>
              <div style={{ fontFamily: 'var(--font-display)', fontSize: '12px', color: 'var(--text-primary)', marginBottom: '6px', letterSpacing: '0.05em' }}>THE ANTI-FARMING FORMULA</div>
              (Deposit / Min Bet) x ROI% must be at least 500. This prevents games that are too easy to farm. Increase deposit, raise ROI, or lower min bet to hit the threshold.
            </div>
          </div>

        </div>
      </Shell>
    </>
  );
}
