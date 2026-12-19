'use client';
// /launch/bnb — launch a coin on flap.sh (BNB) from our own UI. On prod since 2026-12-19 (it was staging-only
// until then: built before the World's Fair hackathon, so it stayed off the public site during it).
//
// Deliberately a SEPARATE page from /launch rather than a chain selector on it: the Solana launch
// path is live and earning, and there is no reason to put it at risk while this is being built.
//
// Unlike Solana, the backend does NOT co-sign — an EVM launch is one transaction the user signs, so
// this page builds the whole thing client-side. Only the IPFS pinning goes through the server,
// because a pinning key in the browser would be a public key.
//
// ⚠️ The first version of this page silently fell back to a hardcoded placeholder CID, so the first
// real launch came out wearing another coin's picture. The placeholder is now stated on screen and
// the field is never filled behind the user's back.
import { useState, useEffect } from 'react';
import { approve, createGame, gameCount, balanceOfToken, publicClient, fmt,
         GAME_ADDRESS, ABI } from '@/lib/bnbGame';
import Navbar from '@/components/Navbar';
import Tooltip from '@/components/Tooltip';
import { buildLaunch, grindSalt, explainRevert, PORTAL, BSC_CHAIN_ID , quoteBuyTokens } from '@/lib/flap';

// ⛔ 1% ONLY, DELIBERATELY. flap allows 1/3/5/10 and this offered all four. A 3% tax is 6% on a
//    round trip and 10% is 20% — and the ONLY reason to launch on someone else's board is
//    DISCOVERY, so a punitive tax is the fastest way to repel the traders discovery brings. It
//    reads as more fuel and delivers less. User, 2026-08-28: "10% is crazy … everything more is
//    probably completely unsustainable."  ⚠️ The rate is IMMUTABLE once launched.
const TAX_OPTIONS = [
  { bps: 100, label: '1%', creator: '0.90%' },
];

// ⛔ NEITHER OF THESE IS A FORM FIELD. BENEFICIARY receives 100% of the tax and is IRREVERSIBLE per
//    token — it is the fuel line, not a preference, and on Solana the host never sees it because
//    /prepare MINTS THE BOT and wires the address in. Asking a host to paste it invites exactly one
//    mistake, and that mistake is permanent and SILENT: the coin trades perfectly and the bot is
//    never fed. COMMISSION RECEIVER is our own integrator cut, ~0.06% of lifetime volume, and was
//    never the host's decision.
// ⚠️ INTERIM, AND IT DIFFERS FROM SOLANA: one SHARED bot wallet, where Solana mints a fresh bot per
//    launch. Per-coin minting needs a server-side keystore and a bot that can hold many keys.
const BOT_BENEFICIARY = process.env.NEXT_PUBLIC_BNB_BOT_ADDRESS || '';
const COMMISSION_RECEIVER = process.env.NEXT_PUBLIC_BNB_COMMISSION_RECEIVER || '';
// ── THE FLOORS, PORTED FROM SOLANA'S SHAPE, NOT REINVENTED ───────────────────────────────────
// Solana pairs TWO numbers and the ratio between them falls out; it is never configured directly:
//   KEEPER_MIN_BET_SOL 0.01   -> minBetFloor = (0.01 * solUsd / tokenUsd) * unit   (indexer)
//   MIN_DEV_BUY_SOL    0.5    -> ratio 50    | MIN_DEV_BUY_SOL_INSANITY 1.0 -> ratio 100
//
// 🩸 A FLAT MIN_BET_NATIVE OF 0.0005 WITH NO DEV-BUY FLOOR IS WHAT BROKE THIS. The ratio then
//    depends on dev-buy size: 0.01 BNB / 0.0005 = 20, and the contract wants >= 50 for Insanity.
//    Two coins launched on mainnet with no game attached (2026-08-28) before anyone noticed.
//    The floors are what hold the ratio; neither number does the job alone.
//
// The BNB values come from the user's profitability rule, not a dollar conversion: a bet must be
// worth enough that gas is not a meaningful share of it. At 0.05 gwei a placeBet is ~333k gas
// = 0.0000167 BNB, so min bet = 10x that (20x for Insanity) and dev buy = 1000x (2000x).
const MIN_BET_NATIVE          = process.env.NEXT_PUBLIC_BNB_MIN_BET_NATIVE || '0.0002';
const MIN_BET_NATIVE_INSANITY = process.env.NEXT_PUBLIC_BNB_MIN_BET_NATIVE_INSANITY || '0.0004';
const MIN_DEV_BUY_BNB          = parseFloat(process.env.NEXT_PUBLIC_BNB_MIN_DEV_BUY || '0.02');
const MIN_DEV_BUY_BNB_INSANITY = parseFloat(process.env.NEXT_PUBLIC_BNB_MIN_DEV_BUY_INSANITY || '0.04');
// Both pairs give deposit/minBet = 100, clearing the contract's >= 50 Insanity gate with room, and
// 100 x 10000bps = 1,000,000 against the 50,000 anti-farm floor. A CONSTANT, not a literal, so the
// validation and the helper text under the field cannot drift apart — same rule as Solana's.
// ⚠️ MUST TRACK BNB_BOT_GAS_FLOOR_WEI in the indexer .env (1e15 = 0.001 BNB). The bot never
//    spends below this, so fuel at or under it buys nothing. Two numbers in two repos again.
// ⚠️ MUST TRACK BNB_BOT_GAS_FLOOR_WEI in the indexer .env (2e14 = 0.0002 BNB). Measured
// from real bets: ~0.0000165 BNB each, so this is ~12 transactions of headroom. It was
// 0.001, which stranded a fifth of a typical provision for no reason.
const BOT_GAS_FLOOR_BNB = parseFloat(process.env.NEXT_PUBLIC_BNB_BOT_GAS_FLOOR || "0.0002");
// ⛔ HEADROOM OVER THE CONTRACT FLOOR, AND IT IS NOT OPTIONAL — but it is DERIVED, not guessed.
//
// ⚠️ NOT because the price might drift against us. At launch the host is the FIRST buyer, so the
// price only rises, and a higher price means 0.04 BNB buys FEWER tokens - the floor DROPS. Curve
// movement is on our side. Two structural gaps are what make the minimum unreachable:
//
//   1. THE 1% TAX. Pay 0.04 and only 0.0396 reaches the curve, while the contract prices its
//      floor from the untaxed 0.04.
//   2. SPOT vs AVERAGE. The contract says it itself, at CrazyGame.sol:863: the floor is priced
//      from st.price, "the SPOT price, not the average a buy of this size would actually get".
//      A real buy pays a rising price across the trade and lands fewer tokens than spot implies.
//
// Measured on 0xEBa8aD0F (2026-09-09): 7,022,890 held against a 7,120,753 floor. 1.374% short on a
// deposit that was EXACTLY the stated minimum - unreachable by construction. 1.0% of that is tax,
// leaving ~0.37% of price impact for a 0.04 BNB buy on a fresh curve.
//
// ⚠️ Gap 2 SCALES WITH TRADE SIZE, so this is not a fixed percentage: a larger dev buy has a larger
// gap. Hence a cushion rather than pricing to the exact measured figure.
//
// ⚠️ It cannot be zero and the contract cannot meet us half way: INSANITY_MIN_POOL_NATIVE is
// `uint256 public constant` (CrazyGame.sol:194) and the contract has NO admin functions at all -
// no owner, no setters. Lowering 0.04 means a new deployment. Until then this is the only lever.
const DEV_BUY_TAX = 0.01;      // the 1% flap tax on the dev buy itself
const DEV_BUY_IMPACT = 0.02;   // spot-vs-average on the dev buy; ~0.37% measured, cushioned
const minBetNativeFor  = (mode) => (Number(mode) === 3 ? MIN_BET_NATIVE_INSANITY : MIN_BET_NATIVE);
// ⚠️ Rounded UP to 3 decimals, never down: rounding a floor down reintroduces the exact failure
// this margin exists to prevent. 0.04 -> 0.042.
const withMargin = (v) => Math.ceil((v / (1 - DEV_BUY_TAX)) * (1 + DEV_BUY_IMPACT) * 1000) / 1000;
const box = { background: 'var(--bg-card)', border: '1px solid var(--border)', padding: '20px', marginBottom: '18px' };
const label = { fontSize: '10px', letterSpacing: '0.08em', color: 'var(--text-muted)', display: 'block', marginBottom: '6px' };
const input = { width: '100%', padding: '10px 12px', background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--text-primary)', fontSize: '14px' };
const note = { fontSize: '11px', color: 'var(--text-muted)', marginTop: '6px', lineHeight: 1.6 };


/**
 * Attach a name to a game that has just been created.
 *
 * Returns a note for the result panel, never throws: by the time this runs the game exists and is
 * playing, so a failed name is cosmetic and must not read as a failed launch.
 */
// ⚠️ Same definition the game page uses. NEXT_PUBLIC_* is inlined at BUILD time, so an
// empty value means same-origin, which is how staging serves the API.
const API = process.env.NEXT_PUBLIC_API_URL || '';

async function nameGame(api, gameId, name, txHash) {
  if (!name) return null;
  // The indexer usually has the row within a couple of seconds; this covers a slow pass.
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const r = await fetch(api + '/api/bnb/games/' + gameId + '/name', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, txHash }),
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.ok) return null;
      // Only "not indexed yet" is worth waiting for. Every other refusal is final.
      if (!j.retry) return j.error || 'the name could not be set';
    } catch (e) { /* network hiccup — the retry below covers it */ }
    await new Promise((res) => setTimeout(res, 2500));
  }
  return 'the name could not be set — the ledger did not catch up in time';
}

export default function LaunchBnbPage() {
  const [form, setForm] = useState({
    name: '', symbol: '', devBuy: '0.01', taxBps: 100,
    description: '', website: '', twitter: '', telegram: '',
    // ⭐ EMPTY BY DEFAULT, exactly as on Solana, and the user works the same way: blank for test
    //    coins, the coin page for real ones. Defaulting to the coin link would quietly publish a
    //    URL on every throwaway launch, and coin metadata is PERMANENT.
    websiteMode: 'none',
    // ── the game, started on the same coin in the same sequence ──
    startGame: true,
    // ⭐ THE DEV BUY IS THE PRIZE POOL, exactly as on Solana — there is no separate "deposit" to
    //    size. The tokens the dev buy yields ARE what the game pays out.
    // ⭐ BOT FUEL is native BNB so the bot can make its first move. Solana's version is blunt about
    //    why it is not really optional: a bot with nothing "hoards instead of playing". EVM has no
    //    rent, so this only covers gas and a first buy — far smaller than Solana's.
    botFuelBnb: '',
    roiPct: '100', hostFeePct: '1', timerMin: '60', timeIncrementMin: '5',
    timerMode: 'cumulative', salvadorMode: '3',
    // ⭐ WHICH bot plays this coin — a character, not a setting. Same roster and same default as
    // Solana. Previously BNB had no field at all: one env var set the mode for the whole fleet.
    bot: 'stall',
    // ⭐ What the bot does with its profit. Independent of the character: any bot can burn, pay
    // out, or reinvest. Default matches Solana's form.
    winningsPolicy: 'pay_host',
    // Defaults copied from the live Solana form rather than chosen here.
    salvadorBps: '1', salvadorStepBps: '0.25', salvadorCapBps: '3',
  });
  // ⭐ THE FLOOR THE CHAIN ACTUALLY ENFORCES, not a copy of it. INSANITY_MIN_POOL_NATIVE is
  // denominated in BNB, so it can be read before the coin exists - unlike the token-denominated
  // floors, which need a coin to price against.
  const [chainPoolNative, setChainPoolNative] = useState(null);
  // Insanity: the chain's own constant plus headroom. Other modes are gated by ratio, not by a
  // pool floor, so their minimum stays as configured.
  const minDevBuyFor = (mode) => (Number(mode) === 3
    ? withMargin(chainPoolNative != null ? chainPoolNative : MIN_DEV_BUY_BNB_INSANITY)
    : MIN_DEV_BUY_BNB);
  useEffect(() => {
    let alive = true;
    publicClient.readContract({ address: GAME_ADDRESS, abi: ABI, functionName: 'INSANITY_MIN_POOL_NATIVE' })
      .then((v) => { if (alive && v > 0n) setChainPoolNative(Number(v) / 1e18); })
      .catch(() => { /* fall back to the constant below */ });
    return () => { alive = false; };
  }, []);

  const [image, setImage] = useState(null);
  const [preview, setPreview] = useState('');
  const [pinning, setPinning] = useState(null);   // null = still asking
  const [wallet, setWallet] = useState(null);
  // ⚠️ NEVER use window.ethereum here. Phantom injects an EVM provider too, so with both extensions
  //    installed window.ethereum is whichever one won the injection race — pressing "connect" opened
  //    Phantom instead of MetaMask. EIP-6963 is the fix: wallets announce themselves and the user
  //    picks. `provider` below is the chosen EIP-1193 provider and is used for EVERY request.
  const [providers, setProviders] = useState([]);
  const [provider, setProvider] = useState(null);
  const [walletName, setWalletName] = useState('');
  const [status, setStatus] = useState('');
  const [tries, setTries] = useState(0);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [predicted, setPredicted] = useState('');   // known before signing: CREATE2 is deterministic
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  useEffect(() => {
    fetch('/launchpad/pin-bnb')
      .then(r => r.json())
      .then(j => setPinning(!!j.pinning))
      .catch(() => setPinning(false));
  }, []);

  // EIP-6963 discovery. Every installed wallet answers `requestProvider` with its own announcement,
  // so we get a real list instead of guessing at window.ethereum.
  useEffect(() => {
    const found = new Map();
    const onAnnounce = (e) => {
      const d = e.detail;
      if (!d || !d.info || !d.provider) return;
      found.set(d.info.uuid, d);
      setProviders([...found.values()]);
    };
    window.addEventListener('eip6963:announceProvider', onAnnounce);
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    // Wallets that predate EIP-6963 never announce. Only then is window.ethereum a reasonable guess.
    const t = setTimeout(() => {
      if (found.size === 0 && typeof window !== 'undefined' && window.ethereum) {
        setProviders([{ info: { uuid: 'legacy', name: 'Injected wallet', rdns: 'legacy' }, provider: window.ethereum }]);
      }
    }, 700);
    return () => { window.removeEventListener('eip6963:announceProvider', onAnnounce); clearTimeout(t); };
  }, []);

  function pickImage(e) {
    const f = e.target.files && e.target.files[0];
    setImage(f || null);
    setPreview(f ? URL.createObjectURL(f) : '');
  }

  async function connect(entry) {
    setError('');
    if (!entry || !entry.provider) return setError('No EVM wallet found. Install MetaMask or Rabby.');
    const p = entry.provider;
    try {
      const accounts = await p.request({ method: 'eth_requestAccounts' });
      const chain = await p.request({ method: 'eth_chainId' });
      if (parseInt(chain, 16) !== BSC_CHAIN_ID) {
        // 0x38 = 56. If the wallet has never seen BSC this throws 4902; the user adds the network
        // themselves rather than us pushing a chain config at them.
        await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x38' }] });
      }
      setProvider(p);
      setWalletName(entry.info.name || 'wallet');
      setWallet(accounts[0]);
    } catch (e) { setError(e.message || String(e)); }
  }

  async function launch() {
    setError(''); setResult(null); setTries(0);
    if (!wallet) return setError('Connect a wallet first.');
    if (!form.name || !form.symbol) return setError('Name and symbol are required.');
    if (image && !pinning) return setError('An image was chosen but the upload service is unreachable, so it cannot be attached. Try again shortly, or remove the image to launch without metadata.');

    // ⛔ EVERY CHECK THAT CAN RUN BEFORE THE LAUNCH RUNS HERE, because the coin is the irreversible
    //    part. The gate check further down saves a signature; this saves the coin. Solana validates
    //    the dev-buy on the form for exactly this reason.
    const devBuyNum = parseFloat(form.devBuy || '0');
    const modeNum = Number(form.salvadorMode);
    const devFloor = minDevBuyFor(modeNum);
    if (!(devBuyNum > 0)) return setError('The dev buy must be greater than 0 — it becomes the prize pool.');
    if (devBuyNum < devFloor) {
      return setError(modeNum === 3
        ? 'Insanity needs a dev buy of at least ' + MIN_DEV_BUY_BNB_INSANITY + ' BNB (' + MIN_DEV_BUY_BNB + ' BNB for other modes) — the pool must divide into at least 50 minimum bets.'
        : 'Minimum dev buy is ' + MIN_DEV_BUY_BNB + ' BNB — this becomes the prize pool.');
    }
    // ⚠️ NOT a Solana rule: fuel below the bot's own gas floor buys NO ammunition at all, because
    //    the bot never spends below it. 0.001 was accepted silently and the bot could not play.
    // ⭐ PORTED FROM SOLANA'S LAUNCH FORM, which has carried this bound and this reasoning for
    //    months while the BNB page had no timer validation of any kind. Solana's comment:
    //      "FLOORS ARE ABOUT THE COIN, NOT THE GAME. The contract happily accepts a 1-minute timer
    //       and the game plays fine - but the coin dies with it. A launch that resolves in three
    //       minutes gives nobody time to find the coin, buy in, or bet."
    //    ⚠️ A GUARDRAIL, not a security control - the transaction is built client-side, so a
    //    hand-rolled request can still set anything the contract allows.
    if (form.timerMode === 'cumulative') {
      const ti = parseFloat(form.timeIncrementMin);
      if (!(ti >= 5 && ti <= 120)) return setError('Each bet must add between 5 and 120 minutes.');
    }

    // ⭐ Bands are the CONTRACT's (identical to Solana's). Checked here so a bad number is a form
    // error rather than a BadParams() revert after the coin is already permanent.
    const m = Number(form.salvadorMode);
    const sb = parseFloat(form.salvadorBps);
    if (m === 1 && !(sb >= 0.5 && sb <= 3)) return setError('Salvation reward must be between 0.5% and 3%.');
    if (m === 2) {
      const st = parseFloat(form.salvadorStepBps), cp = parseFloat(form.salvadorCapBps);
      if (!(sb >= 0.5 && sb <= 1)) return setError('Starting bounty must be between 0.5% and 1%.');
      if (!(st >= 0.1 && st <= 0.5)) return setError('Step increase must be between 0.1% and 0.5%.');
      if (!(cp >= 2 && cp <= 5)) return setError('Cap must be between 2% and 5%.');
    }
    // ⭐ THE COIN'S NAME IS THE GAME'S NAME, as on Solana — whose own token-name validation says
    // "(it also names the game)". So the coin name has to satisfy the game-name rule too, or a
    // launch succeeds and then cannot name its own game.
    const gn = (form.name || '').trim();
    if (gn.length < 3 || gn.length > 30) return setError('Name must be 3-30 characters — it also names the game.');

    const fuelNum = parseFloat(form.botFuelBnb || '0');
    if (form.botFuelBnb !== '' && !(fuelNum >= 0)) return setError('Bot fuel must be zero or a positive number.');
    if (fuelNum > 0 && fuelNum <= BOT_GAS_FLOOR_BNB) {
      return setError('Bot fuel of ' + fuelNum + ' BNB is at or below the bot gas floor (' + BOT_GAS_FLOOR_BNB
        + ' BNB), which it never spends — so it would buy no tokens and never bet. Use at least ' + (BOT_GAS_FLOOR_BNB * 5) + ' BNB, or 0 to skip fuelling.');
    }
    let beneficiary = null;   // minted per coin, after the address is ground
    let botFunded = false;          // did the seed (and any fuel) actually land?
    let botFundingError = null;     // if not, the host must be told, not a console

    try {
      // 1. Grind FIRST. The CREATE2 address is deterministic from the salt, so doing this before
      //    pinning means the metadata can carry a `website` pointing at THIS coin's own page —
      //    the same trick the Solana launcher uses to turn every launchpad listing into a link
      //    back to the game. flap renders that link (verified on a live token), so it is free
      //    distribution on their own coin page.
      setStatus('grinding a 7777 address');
      const ground = await grindSalt({ seed: form.symbol + ':' + Date.now(), onProgress: setTries });
      setPredicted(ground.address);

      // ⭐ ONE COIN, ONE BOT — minted here, for this coin, before anything is launched.
      //
      //    The address is ground BEFORE the launch (CREATE2 is deterministic), which is what
      //    makes this possible at all: a bot can be created for a coin that does not exist yet,
      //    and its address baked in as the beneficiary in the very same transaction.
      //
      //    A shared wallet was the alternative and it is worse, for attribution above all. With
      //    one bot per coin you can open a block explorer and see exactly what THAT game bot did.
      //    With one wallet for everything, every balance is a sum of unrelated games and no bug
      //    is traceable to the coin that caused it. That is how the Solana bugs were found.
      //
      // ⛔ IF THIS FAILS, STOP. Launching without it pays the tax to an address we do not control,
      //    permanently — a beneficiary cannot be changed after the fact.
      setStatus("minting this coin's bot wallet");
      try {
        // ⚠️ Sent at MINT time, because that is when the keystore entry is written and it is
        // created with flag 'wx' — there is no second chance to add fields to it later.
        const br = await fetch("/launchpad/bnb-bot", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token: ground.address, bot: form.bot, winningsPolicy: form.winningsPolicy }),
        });
        const bj = await br.json();
        if (!br.ok || !bj.address) throw new Error(bj.error || "no address returned");
        beneficiary = bj.address;
      } catch (e) {
        setStatus("");
        return setError("Could not create a bot wallet for this coin, so nothing was launched. "
          + "Launching anyway would pay the tax to an address we do not control, permanently. "
          + (e.message || String(e)));
      }
      // ⭐ THE COIN'S OWN PAGE, and this is why the address is ground BEFORE anything is pinned:
      //    /bnb/coin/<address> is knowable before the coin exists, so the metadata can carry a link
      //    back to the game. flap renders it on their own board, which is free distribution.
      //
      // ⭐ KEYED ON THE TOKEN, NEVER A GAME ID. A coin is a SERIES of games; an id would be stale
      //    within hours and is not even known at launch. The coin page forwards to whatever is
      //    current, so a stranger arriving from flap months later still lands somewhere true.
      //
      // ⚠️ NOT DEFAULTED ON. Metadata is permanent, and a test coin should not publish a link.
      const SITE_ORIGIN = process.env.NEXT_PUBLIC_SITE_URL || 'https://thecrazygame.fun';
      const coinPage = SITE_ORIGIN + '/bnb/coin/' + ground.address;

      // 2. Metadata. Only pin when there is actually something to pin.
      let metaCid = '';
      if (image) {
        setStatus('pinning image and metadata');
        const fd = new FormData();
        fd.append('image', image);
        fd.append('description', form.description);
        fd.append('website',
          form.websiteMode === 'coin' ? coinPage
          : form.websiteMode === 'custom' ? (form.website || '')
          : '');
        fd.append('twitter', form.twitter);
        fd.append('telegram', form.telegram);
        fd.append('creator', wallet);
        const r = await fetch('/launchpad/pin-bnb', { method: 'POST', body: fd });
        const j = await r.json();
        if (!r.ok) { setStatus(''); return setError(j.detail || j.error || 'pinning failed'); }
        metaCid = j.metaCid;
        // gatewayOk means flap's own gateway served the metadata back. If it did not, the coin
        // would launch and trade fine but render blank on flap.sh — and `meta` is permanent, so
        // stopping here is far better than discovering it afterwards.
        if (!j.gatewayOk) {
          setStatus('');
          return setError('The metadata was uploaded but flap’s gateway did not serve it back, which means the coin would show no picture on flap.sh. Nothing has been launched. Try again in a moment.');
        }
      }

      setStatus('building the transaction');
      const devBuyWei = BigInt(Math.round(parseFloat(form.devBuy || '0') * 1e18));
      const tx = buildLaunch({
        name: form.name,
        symbol: form.symbol,
        meta: metaCid,                       // empty when no image was supplied — never a stand-in
        devBuyWei,
        beneficiary,
        commissionReceiver: COMMISSION_RECEIVER || undefined,
        taxBps: Number(form.taxBps),
        mktBps: 10000,
        salt: ground.salt,
      });

      // Simulate before touching the wallet: a revert here is readable, a wallet failure is not.
      setStatus('simulating');
      try {
        await provider.request({ method: 'eth_call', params: [{
          from: wallet, to: tx.to, data: tx.data, value: '0x' + tx.value.toString(16) }, 'latest'] });
      } catch (e) { setStatus(''); return setError('Simulation failed: ' + explainRevert(e)); }

      setStatus('waiting for your wallet');
      const hash = await provider.request({ method: 'eth_sendTransaction', params: [{
        from: wallet, to: tx.to, data: tx.data, value: '0x' + tx.value.toString(16) }] });

      // ⛔ WAIT FOR THE RECEIPT. Until the launch is mined the token does not exist, so every
      //    step below — reading a balance, approving, createGame — would fail against an address
      //    with no code. The old flow ended at the hash and left the rest to a human.
      setStatus('waiting for the launch to confirm');
      await publicClient.waitForTransactionReceipt({ hash });

      const base = { hash, address: ground.address, beneficiary, taxBps: Number(form.taxBps), metaCid };
      if (!form.startGame) { setStatus(''); return setResult(base); }

      // The dev buy is what leaves the launcher holding tokens, and it is the ONLY source of a
      // deposit for a coin that is seconds old. Read what actually arrived rather than assuming.
      setStatus('reading what the dev buy left you');
      const bal = await balanceOfToken(ground.address, wallet);
      if (bal <= 0n) {
        setStatus('');
        return setResult({ ...base, gameError: 'The coin launched, but the dev buy left you no tokens, so there is nothing to deposit. Buy some on flap and start the game from /bnb/create.' });
      }

      // ⭐ THE WHOLE DEV BUY IS THE PRIZE POOL, as on Solana. Nothing is held back: the tokens it
      //    bought are the prize, which is why there is no deposit field to get wrong.
      const deposit = bal;

      // ⭐ minBet IS A REAL-MONEY FLOOR, NOT A HOST CHOICE — Solana derives it from
      //    KEEPER_MIN_BET_SOL and never asks. Convert the native floor to tokens at the launch
      //    price, then clamp: the contract rejects a deposit more than 1000x the min bet, and a
      //    dust min bet freezes the accumulator, so the floor is raised rather than the game lost.
      // ⭐ ASK THE CONTRACT, DO NOT RECOMPUTE. minBetFloorFor is the SAME code createGame runs, so
      //    the form and the chain cannot disagree. Deriving it here independently is exactly what
      //    shipped a wrong MIN_BET_NATIVE and left two coins launched with no game attached.
      let minBet = 0n;
      let chainPriced = false;
      try {
        const [floorTokens, priced] = await publicClient.readContract({
          address: GAME_ADDRESS,
          abi: ABI,
          functionName: 'minBetFloorFor',
          args: [ground.address, Number(form.salvadorMode) === 3],
        });
        if (priced && floorTokens > 0n) { minBet = floorTokens; chainPriced = true; }
      } catch (e) { /* fall through to the local estimate below */ }

      // Fallback only for a token the contract cannot price — then it enforces the ratio gates
      // instead, and this estimate just has to clear those.
      try {
        if (!chainPriced) {
        const floorWei = BigInt(Math.round(parseFloat(minBetNativeFor(form.salvadorMode)) * 1e18));
        minBet = await quoteBuyTokens(publicClient, ground.address, floorWei);
        }
        // ⚠️ MARGIN, BECAUSE THE FLOOR IS A LIVE PRICE AND THIS IS A RACE.
        //    Once the contract enforces the floor it recomputes it from the price AT THE MOMENT THE
        //    TRANSACTION LANDS. Quote a floor, build a transaction, and if the price has drifted
        //    down in between, the contract's floor is now HIGHER than the number we signed and
        //    createGame reverts. On a coin that is seconds old, on a curve that moves with every
        //    trade, that is not a rare case - it is the normal one, and it would present as a
        //    random unexplained failure.
        //    Submitting slightly ABOVE the floor costs the host nothing (it is a minimum, and the
        //    ratio has ~90x of room at these sizes) and removes the whole class of failure.
        minBet = (minBet * 110n) / 100n;
      } catch (e) { minBet = 0n; }
      if (minBet <= 0n) minBet = deposit / 200n;               // nothing could price it: a sane ratio
      // 🩸 A `deposit / minBet > 1000` clamp used to live here, mirroring MAX_DEPOSIT_TO_MIN_BET.
      //    That constant is gone from the contract, so clamping to it would only ever push minBet
      //    DOWN below the floor the chain now enforces - the form fighting the chain.
      if (minBet <= 0n) {
        setStatus('');
        return setResult({ ...base, gameError: 'The dev buy was too small to support a minimum bet. The coin is yours — start a game from /bnb/create once you hold more of it.' });
      }

      const roiBps = BigInt(Math.round(parseFloat(form.roiPct) * 100));
      const hostFeeBps = BigInt(Math.round(parseFloat(form.hostFeePct) * 100));
      const timerDuration = BigInt(Math.round(parseFloat(form.timerMin) * 60));
      const cumulative = form.timerMode === 'cumulative';
      const timeIncrement = cumulative ? BigInt(Math.round(parseFloat(form.timeIncrementMin) * 60)) : 0n;
      const mode = Number(form.salvadorMode);

      // ⭐⭐ SEED THE BOT. ALWAYS. This is the port of Solana's `costs.botSeedSol`, which is not a
      //    form field there either: the host never types it and therefore can never forget it, and
      //    the launch total simply includes it. BNB had the optional FUEL field but no seed, so a
      //    bot could be born holding nothing — which is the only reason topping a bot up by hand
      //    was ever a step in this flow.
      //
      // ⭐ THE SEED EQUALS THE BOT'S GAS FLOOR, exactly as Solana's seed equals AGENT_OPS_FLOOR_SOL
      //    (both 0.025 there). Born at its floor, the bot can always act; everything above the
      //    floor is spendable on ammunition. ⚠️ These two numbers live in DIFFERENT SERVICES —
      //    NEXT_PUBLIC_BNB_BOT_SEED here and BNB_BOT_GAS_FLOOR_WEI in the indexer — and must move
      //    together. Defaulting the seed FROM the floor is what keeps them in step by default.
      //
      // ⚠️ Seed and fuel go in ONE transfer. On BNB both are native BNB landing in the same
      //    wallet, so they are indistinguishable on arrival: the floor is enforced by the BOT
      //    (GAS_FLOOR_WEI), never by which transaction the money came in on. Two transfers would
      //    be two signatures and two failure modes for no gain.
      const seedBnb = parseFloat(process.env.NEXT_PUBLIC_BNB_BOT_SEED || String(BOT_GAS_FLOOR_BNB));
      const provisionWei = BigInt(Math.round(seedBnb * 1e18))
                         + BigInt(Math.round((parseFloat(form.botFuelBnb) || 0) * 1e18));
      if (provisionWei > 0n) {
        try {
          setStatus('funding the bot');
          await provider.request({ method: 'eth_sendTransaction', params: [{
            from: wallet, to: beneficiary, value: '0x' + provisionWei.toString(16) }] });
          botFunded = true;
        } catch (e) {
          // ⛔ NOT SILENT. This used to be a console.warn, so a launch could report success while
          // the bot held nothing and would never move — the failure and its symptom are hours
          // apart, which is the worst possible shape. The result screen now says so.
          console.warn('bot funding failed', e);
          botFundingError = (e && e.message) ? e.message : String(e);
        }
      }
      // Carry the outcome into whatever result we end up returning, rather than repeating it at
      // each setResult below: there are three, and one of them would eventually be missed.
      base.botFunded = botFunded;
      base.botFundingError = botFundingError;

      // ⭐ CHECK THE CONTRACT'S GATES BEFORE SPENDING A SIGNATURE, not after. createGame reverts
      //    everything as one undifferentiated BadParams(), so a failure here would tell the host
      //    nothing — and by then they have already launched a permanent coin.
      const ratio = minBet > 0n ? Number(deposit / minBet) : 0;
      const gate = minBet <= 0n ? 'the deposit is too small to divide into bets'
        : ratio > 1000 ? 'deposit may be at most 1,000x the min bet (currently ' + ratio + 'x)'
        : ratio * Number(roiBps) < 50000 ? 'deposit / minBet x ROI must reach 50,000 (currently ' + (ratio * Number(roiBps)).toLocaleString() + ')'
        : mode === 3 && ratio < 50 ? 'Insanity needs a deposit of at least 50x the min bet (currently ' + ratio + 'x)'
        : '';
      if (gate) {
        setStatus('');
        return setResult({ ...base, gameError: 'The coin launched fine, but those game numbers would be rejected on chain: ' + gate + '. Start the game from /bnb/create with different numbers — the coin is already yours.' });
      }

      // ⛔ [2026-09-09] ASK THE CONTRACT FOR THE INSANITY POOL FLOOR, BEFORE PAYING FOR AN APPROVE.
      //    The dev-buy minimum used to be only a local constant, and when it drifted below
      //    INSANITY_MIN_POOL_NATIVE the page happily accepted a deposit the chain then refused with
      //    PoolBelowInsanityFloor — after the coin was permanently launched. Same shape as the
      //    stale MIN_BET_NATIVE that orphaned two coins on 2026-08-28.
      //    Checked HERE and not on the form because the floor is priced off the coin, which does
      //    not exist until the launch has landed and the dev buy has moved the curve.
      if (mode === 3) {
        try {
          const [poolFloor, priced] = await publicClient.readContract({
            address: GAME_ADDRESS, abi: ABI, functionName: 'insanityPoolFloorFor', args: [ground.address],
          });
          if (priced && poolFloor > 0n && deposit < poolFloor) {
            setStatus('');
            return setResult({ ...base, gameError:
              'The coin launched fine, but the dev buy is too small for Insanity: the pool holds '
              + fmt(deposit) + ' tokens and the contract requires at least ' + fmt(poolFloor)
              + '. Buy more of the coin, then start the game from /bnb/create — the coin is already yours.' });
          }
        } catch (e) { /* unpriceable: the gates below and the chain still protect it */ }
      }

      // ⚠️ FROM HERE THE COIN ALREADY EXISTS. Anything that fails below is recoverable from
      //    /bnb/create against the same token, so every failure says so rather than reading as
      //    'the launch broke'.
      try {
        setStatus('approving the deposit');
        await approve(provider, wallet, ground.address, deposit);

        setStatus('starting the game');
        // ⭐ [2026-09-08] FROM THE FORM, NOT PINNED. This used to send [1,300,0,0] and
        // [2,100,25,300], so a host could choose the MODE and never the numbers - while the
        // contract accepts a range on all three, and Solana has always let the host set them.
        // Bands are the contract's, which are identical to Solana's by design.
        const bps = (v) => Math.round(parseFloat(v) * 100);
        const salvador = mode === 1 ? [1, bps(form.salvadorBps), 0, 0]
          : mode === 2 ? [2, bps(form.salvadorBps), bps(form.salvadorStepBps), bps(form.salvadorCapBps)]
          : mode === 3 ? [3, 0, 0, 0] : [0, 0, 0, 0];
        const rc = await createGame(provider, wallet, [
          ground.address, deposit, minBet, roiBps, hostFeeBps,
          cumulative ? 1n : 0n, timerDuration, timeIncrement, salvador,
        ]);
        // gameId = ++gameCount, so the game just made is the new count.
        const gameId = Number(await gameCount());
        let nameNote = null;
        if (gn) {
          setStatus('naming the game');
          nameNote = await nameGame(API, gameId, gn, rc.transactionHash);
        }
        setStatus('');
        setResult({ ...base, gameId, deposit: String(deposit), minBet: String(minBet), nameNote,
          // only shown when it actually stuck — nameNote is set on every failure path
          gameName: nameNote ? null : (gn || null) });
      } catch (e) {
        setStatus('');
        setResult({ ...base, gameError: 'The coin launched and is yours, but starting the game failed: ' + explainRevert(e) + '. Retry from /bnb/create with this token address.' });
      }
    } catch (e) {
      setStatus('');
      setError(explainRevert(e));
    }
  }

  return (
    <>
      <Navbar />
      <main style={{ maxWidth: '720px', margin: '0 auto', padding: '40px 24px' }}>
        <h1 style={{ fontFamily: 'var(--font-display)', letterSpacing: '0.05em', color: 'var(--text-primary)', marginBottom: '4px' }}>
          LAUNCH ON BNB
        </h1>
        <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '24px' }}>
          Creates a flap.sh tax token on BNB Chain. The tax is pushed to the beneficiary as
          native BNB on every trade, with no claim transaction.
        </div>

        {/* The navbar's wallet button is the SOLANA adapter (Phantom) and has nothing to do with
            this page, which uses an EIP-6963-discovered EVM provider. Two separate connections showing two different
            addresses reads as a bug unless it is spelled out — the user hit exactly that. */}
        <div style={box}>
          <label style={label}>BNB WALLET — MetaMask or Rabby</label>
          {wallet ? (
            <div style={{ fontSize: '13px', color: 'var(--text-secondary)', wordBreak: 'break-all' }}>
              connected via <strong>{walletName}</strong><br />
              <span style={{ color: 'var(--accent)' }}>{wallet}</span>
            </div>
          ) : providers.length === 0 ? (
            <div style={{ ...note, marginTop: 0 }}>No EVM wallet detected. Install MetaMask or Rabby.</div>
          ) : (
            /* One button per wallet that announced itself. Phantom will appear here too — it does
               inject an EVM provider — so picking is the point, not a nuisance. */
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {providers.map((p) => (
                <button key={p.info.uuid} onClick={() => connect(p)}
                  style={{ ...input, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '10px',
                    background: 'var(--bg)', color: 'var(--text-primary)', fontWeight: 700, textAlign: 'left' }}>
                  {p.info.icon && <img src={p.info.icon} alt="" style={{ width: '20px', height: '20px' }} />}
                  CONNECT {String(p.info.name || '').toUpperCase()}
                </button>
              ))}
            </div>
          )}
          <div style={note}>
            The address in the top-right corner is your <strong>Solana</strong> wallet and is not used
            here. This page launches on BNB Chain and uses the wallet shown above.
          </div>
        </div>

        <div style={box}>
          <div style={{ marginBottom: '14px' }}>
            <label style={label}>NAME</label>
            <input style={input} value={form.name} onChange={set('name')} placeholder="e.g. BNB Crazy" />
            <p style={note}>3-30 characters. It also names the game.</p>
          </div>
          <div style={{ marginBottom: '14px' }}>
            <label style={label}>SYMBOL</label>
            <input style={input} value={form.symbol} onChange={set('symbol')} placeholder="e.g. CRAZY" />
          </div>

          <div style={{ marginBottom: '14px' }}>
            <label style={label}>IMAGE</label>
            {pinning === false ? (
              <div style={{ ...note, color: '#e0a030', marginTop: 0 }}>
                The upload service is unreachable right now, so no image can be attached. You can
                still launch, but the coin will have <strong>no metadata at all</strong> — no picture,
                no description — and that cannot be changed afterwards.
              </div>
            ) : (
              <>
                <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" onChange={pickImage}
                  style={{ ...input, padding: '8px' }} />
                {preview && <img src={preview} alt="" style={{ marginTop: '10px', maxWidth: '120px', border: '1px solid var(--border)' }} />}
                <div style={note}>
                  PNG, JPEG, GIF or WebP, up to 5 MB. Without an image the coin has no metadata.
                  {' '}IPFS is content-addressed, so uploading the same file again produces the same
                  CID as before — that is normal, not a stale upload.
                </div>
              </>
            )}
          </div>

          <div style={{ marginBottom: '14px' }}>
            <label style={label}>DESCRIPTION</label>
            <input style={input} value={form.description} onChange={set('description')} placeholder="what this coin is" />
          </div>
          <div style={{ display: 'flex', gap: '10px', marginBottom: '14px' }}>
            <div style={{ flex: 1 }}>
              <label style={label}>WEBSITE</label>
              <select style={{ ...input, cursor: 'pointer' }} value={form.websiteMode} onChange={set('websiteMode')}>
                <option value="none">NONE</option>
                <option value="coin">THIS COIN&apos;S PAGE — recommended for a real coin</option>
                <option value="custom">MY OWN SITE</option>
              </select>
              {form.websiteMode === 'custom' && (
                <input style={{ ...input, marginTop: '8px' }} value={form.website} onChange={set('website')} placeholder="https://..." />
              )}
            <p style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '6px', lineHeight: 1.7 }}>
              {form.websiteMode === 'coin'
                ? 'The coin gets a page here showing its live game, and flap renders that link on their own board. The URL is keyed on the token, so it never goes stale as games come and go.'
                : form.websiteMode === 'custom'
                ? 'Your own link. The coin page still exists either way.'
                : 'No website on the coin. The right choice for a test — this is written into permanent metadata.'}
            </p>
            </div>
            <div style={{ flex: 1 }}>
              <label style={label}>TWITTER</label>
              <input style={input} value={form.twitter} onChange={set('twitter')} placeholder="https://x.com/" />
            </div>
            <div style={{ flex: 1 }}>
              <label style={label}>TELEGRAM</label>
              <input style={input} value={form.telegram} onChange={set('telegram')} placeholder="https://t.me/" />
            </div>
          </div>

          <div style={{ marginBottom: '14px' }}>
            <label style={label}>DEV BUY (BNB)</label>
            <input style={input} value={form.devBuy} onChange={set('devBuy')} />
            <p style={note}>
              This becomes the prize pool. Minimum{' '}
              {Number(form.salvadorMode) === 3
                ? minDevBuyFor(3) + ' BNB for Insanity (' + MIN_DEV_BUY_BNB + ' BNB for other modes)'
                : MIN_DEV_BUY_BNB + ' BNB (' + minDevBuyFor(3) + ' BNB for Insanity)'}
              {' '}— below that the pool cannot divide into enough minimum bets and the chain refuses the game.
            </p>
          </div>
          {/* ⛔ [2026-09-08] NOT A CHOICE. TAX_OPTIONS held exactly ONE entry, so this was a
              picker with a single button - it asked a question whose answer was already settled
              at 1%. Stated instead, because the host still needs to know it is charged both ways
              and that the beneficiary gets all of it. */}
          <div style={{ marginBottom: '14px' }}>
            <label style={label}>TAX</label>
            <p style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '6px', lineHeight: 1.7 }}>
              1% on every buy AND sell, all of it to your bot. You keep {TAX_OPTIONS[0].creator} after
              the platform cut.
            </p>
          </div>
          <div style={{ marginBottom: '14px' }}>
            <label style={label}>BOT FUEL (BNB) — OPTIONAL</label>
            <input style={input} value={form.botFuelBnb} onChange={set('botFuelBnb')} placeholder="0" inputMode="decimal" />
            <p style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '6px', lineHeight: 1.7 }}>
              Sent to your bot so it can make the opening move. The tax feeds it afterwards, but tax
              only flows once people trade — so with nothing in hand the bot waits for its own
              funding and the game never starts. There is no rent on BNB, so a little goes far.
            </p>
          </div>
          <div style={{ fontSize: '11px', color: 'var(--text-muted)', lineHeight: 1.7 }}>
            The tax goes to <strong>your bot</strong>, and our integrator cut is set for you — neither
            is a field, because both are permanent for the life of the coin and neither is a choice
            a host should have to make correctly on the first try.
          </div>
        </div>

        <div style={box}>
          {/* ⛔ NOT A CHECKBOX ANY MORE. A coin with no game attached is the exact broken state
              this project has reached by ACCIDENT three times — twice on 2026-08-28 and again on
              2026-09-09 — and each time it left a permanent coin that can never be undone. There
              is no reason to offer it as a deliberate choice as well. The panel stays; the opt-out
              is gone, and form.startGame is simply always true. */}
          {/* ⭐ WHO PLAYS, AND WHAT IT DOES WITH WHAT IT WINS. Both are per-coin and permanent
              for this bot: the keystore entry is written once, with flag 'wx'. */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px', marginBottom: '18px' }}>
            <div>
              <label style={label}>BOT</label>
              <select style={input} value={form.bot} onChange={set('bot')}>
                <option value="asap">MacBet — bets all it has, as soon as it can</option>
                <option value="stall">Betty — holds the clock, outbids late</option>
                <option value="never">Stringer Bet — never outbids itself, takes the w</option>
              </select>
            </div>
            <div>
              <label style={label}>WINNINGS<Tooltip>An AI agent bets this coin's trading rewards into the game. When those bets win (ROI, a salvation, or the jackpot), this setting decides where the profit goes. The bot always keeps its own stake so it can keep playing.</Tooltip></label>
              {/* ⭐ SOLANA'S WORDING (app/launch/page.js), because since 2026-09-11 the BNB bot does exactly what
                  Solana's does with each policy: the policy applies to each paid bet's PROFIT mid-game, and at
                  the jackpot burn returns the host's deposit first while reinvest and pay_host pay it all out.
                  ⛔ Except the reinvest hint: Solana's still says a jackpot win burns the rest, which its own
                  bot stopped doing on 2026-08-06 (settle.js payAll). Copied as the code behaves, not as the
                  stale sentence reads. */}
              <select style={input} value={form.winningsPolicy} onChange={set('winningsPolicy')}>
                <option value="burn">BURN — profit is burned (deflation for holders)</option>
                <option value="pay_host">PAY ME — profit is sent to your wallet</option>
                <option value="reinvest">REINVEST — profit becomes more betting fuel</option>
              </select>
              <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '6px', lineHeight: 1.7 }}>
                {form.winningsPolicy === 'burn' && 'Winnings are burned. If the bot wins the whole jackpot, your initial deposit is returned to you and only the rest is burned.'}
                {form.winningsPolicy === 'pay_host' && 'All of the bot’s winnings come to your wallet, including the full jackpot if it wins. Nothing is burned.'}
                {form.winningsPolicy === 'reinvest' && 'Winnings stay with the bot as betting fuel instead of being burned or paid out, so it keeps playing longer. If it wins the jackpot, all of it comes to your wallet.'}
              </div>
            </div>
          </div>

          <label style={{ ...label, fontSize: '12px', color: 'var(--accent)' }}>
            START A GAME ON THIS COIN, IN THE SAME SEQUENCE
          </label>
          <p style={{ fontSize: '11px', color: 'var(--text-muted)', margin: '6px 0 14px', lineHeight: 1.6 }}>
            Fund the bot, launch, approve, start — four signatures, one flow. Your dev buy becomes
            the prize pool and the minimum bet is read from the contract itself, so there is nothing
            here to size wrong.
          </p>
          {form.startGame && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '12px' }}>
                <div>
                  <label style={label}>ROI %</label>
                  <input style={input} value={form.roiPct} onChange={set('roiPct')} inputMode="decimal" />
                </div>
                <div>
                  <label style={label}>HOST FEE %</label>
                  <input style={input} value={form.hostFeePct} onChange={set('hostFeePct')} inputMode="decimal" />
                </div>
                <div>
                  <label style={label}>TIMER MODE</label>
                  <select style={input} value={form.timerMode} onChange={set('timerMode')}>
                    <option value="cumulative">CUMULATIVE — each bet adds time</option>
                    <option value="fixed">FIXED — resets to full on each bet</option>
                  </select>
                </div>
                <div>
                  <label style={label}>TIMER (MINUTES)</label>
                  <input style={input} value={form.timerMin} onChange={set('timerMin')} inputMode="numeric" />
                </div>
                {form.timerMode === 'cumulative' && (
                  <div>
                    <label style={label}>EACH BET ADDS (MIN)</label>
                    <input style={input} value={form.timeIncrementMin} onChange={set('timeIncrementMin')} inputMode="numeric" />
                  </div>
                )}
                <div>
                  <label style={label}>SALVADOR</label>
                  <select style={input} value={form.salvadorMode} onChange={set('salvadorMode')}>
                    <option value="3">Insanity</option>
                    <option value="1">Fixed</option>
                    <option value="2">Progressive</option>
                    <option value="0">Off</option>
                  </select>
                </div>
                {Number(form.salvadorMode) === 1 && (
                  <div>
                    <label style={label}>SALVATION REWARD (%)</label>
                    <input style={input} value={form.salvadorBps} onChange={set('salvadorBps')} inputMode="decimal" />
                    <p style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '6px' }}>0.5% to 3%</p>
                  </div>
                )}
                {Number(form.salvadorMode) === 2 && (
                  <>
                    <div>
                      <label style={label}>STARTING BOUNTY (%)</label>
                      <input style={input} value={form.salvadorBps} onChange={set('salvadorBps')} inputMode="decimal" />
                      <p style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '6px' }}>0.5% to 1%</p>
                    </div>
                    <div>
                      <label style={label}>STEP INCREASE (%)</label>
                      <input style={input} value={form.salvadorStepBps} onChange={set('salvadorStepBps')} inputMode="decimal" />
                      <p style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '6px' }}>0.1% to 0.5%</p>
                    </div>
                    <div>
                      <label style={label}>CAP (%)</label>
                      <input style={input} value={form.salvadorCapBps} onChange={set('salvadorCapBps')} inputMode="decimal" />
                      <p style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '6px' }}>2% to 5%</p>
                    </div>
                  </>
                )}
              </div>
              <p style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '10px', lineHeight: 1.6 }}>
                Your dev buy becomes the prize pool — the whole of it, so there is no deposit to size.
                The minimum bet is set for you from a real-money floor at the launch price, the same
                way it works on Solana, because a min bet in tokens means nothing on its own.
              </p>
            </>
          )}
        </div>

        <button onClick={launch} disabled={!!status}
          style={{ ...input, cursor: status ? 'wait' : 'pointer', background: 'var(--accent)', color: 'var(--bg)', fontWeight: 700, letterSpacing: '0.05em' }}>
          {status ? status.toUpperCase() + (tries ? ' ... ' + tries.toLocaleString('en-US') + ' tries' : '') : 'LAUNCH'}
        </button>

        {error && <div style={{ ...box, marginTop: '18px', borderColor: '#c0392b', color: '#e74c3c', fontSize: '13px', wordBreak: 'break-all' }}>{error}</div>}

        {result && (
          <div style={{ ...box, marginTop: '18px', borderColor: 'var(--accent)' }}>
            <div style={{ fontFamily: 'var(--font-display)', color: 'var(--accent)', marginBottom: '10px' }}>LAUNCHED</div>
            <div style={{ fontSize: '12px', lineHeight: 1.9, color: 'var(--text-secondary)', wordBreak: 'break-all' }}>
              token <span style={{ color: 'var(--text-primary)' }}>{result.address}</span><br />
              tx <a href={'https://bscscan.com/tx/' + result.hash} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent)' }}>{result.hash}</a><br />
              beneficiary {result.beneficiary}<br />
              {result.botFundingError ? (
                <span style={{ color: 'var(--danger, #ff6b6b)' }}>
                  ⚠️ the bot was NOT funded ({result.botFundingError}) — it holds nothing and will
                  never make a move. Send it BNB and it starts on its own.<br />
                </span>
              ) : result.botFunded ? (
                <span>bot funded, it can act as soon as the game is live<br /></span>
              ) : null}
              tax {result.taxBps / 100}% both ways, all of it to the beneficiary<br />
              metadata {result.metaCid || 'none'}

              {/* ⛔ THE GAME'S OUTCOME. Everything above describes the COIN, which launches fine
                  even when the game does not — so a panel that stops here reads as unqualified
                  success on exactly the runs that need explaining most. */}
              {result.gameError ? (
                <>
                  <br /><br />
                  <span style={{ color: 'var(--warning, #e6b800)' }}>
                    ⚠️ The coin is yours, but NO GAME was started.
                  </span><br />
                  <span style={{ color: 'var(--text-primary)' }}>{result.gameError}</span>
                </>
              ) : result.gameId ? (
                <>
                  <br /><br />
                  game <a href={'/bnb/' + result.gameId} style={{ color: 'var(--accent)' }}>#{result.gameId}</a>
                  {result.gameName ? <span style={{ color: 'var(--text-primary)' }}>{' · ' + result.gameName}</span> : null}
                  {/* A name that did not attach is cosmetic: the game is real and playing. Said
                      plainly rather than swallowed, and never as a launch failure. */}
                  {result.nameNote ? (
                    <><br /><span style={{ color: 'var(--text-muted)' }}>the game is running, but {result.nameNote}</span></>
                  ) : null}
                </>
              ) : null}
            </div>
          </div>
        )}

        <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '20px', lineHeight: 1.8 }}>
          Portal {PORTAL}. The address is ground client-side to end in 7777 because the Portal rejects
          any other salt. Metadata is not validated on chain, so a coin without an image still launches.
        </div>
      </main>
    </>
  );
}
