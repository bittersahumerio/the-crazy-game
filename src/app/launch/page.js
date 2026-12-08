'use client';

// [2026-07-22] /launch — ONE flow: launch a coin AND start its game, in a single submit.
//
// It used to be two forms: launch, then fill a second table to seed the game. That was an
// implementation detail leaking into the UX — `min_bet`'s floor is only knowable AFTER the coin exists
// (it's priced off the live bonding curve), so it got surfaced as a question instead of being defaulted.
// Hosting friction is the thing we least want, so now everything is derived and the host presses one
// button. Game settings live in a collapsed ADVANCED section for the minority who care.
//
// ⚠️ TWO WALLET SIGNATURES ARE UNAVOIDABLE, and the UI says so up front:
//   tx1 (host)  create coin + dev-buy
//   ...         onboard the mint  <- OPERATOR-signed, and it needs the coin to already exist
//   tx2 (host)  initialize_game + fund_game   <- requires the TokenConfig onboarding creates
//
// FIELD PARITY with pump.fun/create is deliberate (labels + helper copy verbatim) so a coin launched
// here is never second-class. No banner: that's a pump.fun website-side feature, unreachable from the
// SDK, and a control that silently did nothing would be worse than none.

import { useState, useEffect } from 'react';
import { confirmSignature } from '@/lib/confirmTx';
import { useWallet, useConnection, useAnchorWallet } from '@solana/wallet-adapter-react';
import dynamic from 'next/dynamic';
import { Transaction, VersionedTransaction, PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY } from '@solana/web3.js';
import { getAssociatedTokenAddress } from '@solana/spl-token';
import { BN } from '@coral-xyz/anchor';
import {
  getProgram, getGamePda, getGameVaultPda, getBetPda, getTokenConfigPda,
  getPlatformVaultPda, getHostFeeVaultPda, CONFIG_PDA, fundGameIx,
  OPERATOR_TREASURY, CUSTOM_TOKEN_ONBOARD_FEE_LAMPORTS,
} from '@/lib/program';
import Navbar from '@/components/Navbar';
import Tooltip from '@/components/Tooltip';
import toast from 'react-hot-toast';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_VIDEO_BYTES = 30 * 1024 * 1024;

// Both bounds are enforced server-side too; these exist so the host sees them before submitting.
//   MIN: the dev-buy BECOMES the prize pool, so below this a game isn't worth playing. Doubles as the
//        spam filter — launching here costs ~25x a bare pump.fun launch.
//   MAX: STRUCTURAL. ~85 SOL exhausts a fresh curve and the coin graduates to the AMM on creation,
//        breaking creator-fee accrual and curve pricing. 80 uses 98.1% and stays on the curve.
// ⚠️ THE LAUNCH TRANSACTION SITS A FEW BYTES UNDER SOLANA'S 1232-BYTE PACKET LIMIT, and the coin
// name and ticker are the only parts a host can grow. MEASURED 2026-08-03 with a real /prepare dry
// run (testMode, nothing broadcast), with a 3-character ticker:
//     13 chars -> 1217      20 -> 1224      26 -> 1230      30 -> 1234 (REJECTED)
// Perfectly linear: 1201 bytes of fixed overhead + 1 byte per character of name + 1 per ticker.
// So name and ticker together get ~31 characters, NOT the 30 the name field alone allows.
//
// The SERVER remains the authority — it rejects with an exact byte count and mints nothing. This
// estimate exists only to move that discovery from "after you filled the form and uploaded an image"
// to "while you are typing". ⚠️ If an instruction is ever added to the launch tx, TX_FIXED rises and
// this must be re-measured — there are only ~2 bytes of slack at a 26-character name.
const TX_LIMIT = 1232;
const TX_FIXED = 1201;
const TEXT_BUDGET = TX_LIMIT - TX_FIXED;   // characters shared between name + ticker

const MIN_DEV_BUY_SOL = 0.5;
const MAX_DEV_BUY_SOL = 80;

// ▶ REOPENED 2026-12-08: the bot (the coin's creator, exempt) now makes the dev buy, so the fee below
// no longer applies. Set back to true to pause new launches again.
// ⏸ NEW LAUNCHES PAUSED (operator, 2026-12-05). pump.fun's Block0 fee (live since 2026-12-04, ~1.3% at
// first; its rate is changed inside their program, without notice) is charged on the HOST's dev buy,
// which lands in the coin's creation block; only the coin's creator (our bot) is exempt. The SDK's
// createAndBuyInstructions allows 1% slippage, so every new launch now fails its simulation
// (TooMuchSolRequired). Finishing an UNFINISHED launch signs only signature 2 (the game), which the fee
// does not touch, so that path stays open. Set to false once the launch is fixed (memory:
// project-pumpfun-block0: the bot makes the dev buy, or more headroom).
const LAUNCH_PAUSED = false;
// Insanity needs a bigger pool than the others: the contract gates it on random_min_pool (0.5 SOL
// worth) and platform fees come off the deposit BEFORE it becomes the pool, so 0.5 yields only
// ~0.475 and is rejected on-chain. A CONSTANT, not a literal, so the validation and the helper text
// under the field cannot drift apart — they are the same number stated twice.
const MIN_DEV_BUY_SOL_INSANITY = 1;

// The contract's anti-farming gate: (deposit / min_bet) x ROI% must be >= 500.
const antiFarm = (dep, mb, roi) => (dep > 0 && mb > 0 && roi > 0 ? Math.round((dep / mb) * roi) : 0);

const WalletMultiButton = dynamic(
  () => import('@solana/wallet-adapter-react-ui').then(m => m.WalletMultiButton),
  { ssr: false }
);

export default function LaunchPage() {
  const { connected, publicKey } = useWallet();
  const anchorWallet = useAnchorWallet();
  const { connection } = useConnection();

  const [form, setForm] = useState({
    name: '', symbol: '', description: '',
    // Deliberately EMPTY, not 'coin'. The default comes from the server (`defaultWebsiteMode`),
    // because staging must not offer a link to itself — its URL would be pinned into public,
    // permanent coin metadata, and staging is unlisted. An empty value here means "not chosen yet",
    // so the server's default applies and an explicit pick by the host always wins over it.
    websiteMode: '',
    website: '', twitter: '', telegram: '',
    // NO DEFAULT, on purpose. Pre-filling the MINIMUM quietly recommends it, and the minimum is the
    // worst outcome for everyone: the platform earns on every trade, so a bigger prize pool is better
    // for the host, the players and us alike. Let them decide; the helper text states the bounds.
    devBuySol: '',
    botFuelSol: '',        // optional: host-funded bot fuel, in SOL
    // Game settings — full option set, but every one has a working default so the host can ignore
    // them entirely. Simplifying the REQUIRED path is the goal; removing the levers is not.
    roiPct: '100', hostFeePct: '1', timerDuration: '60', timeIncrement: '5',
    timerMode: 'cumulative',
    // ⭐ INSANITY IS THE DEFAULT (2026-08-21, user's call). It is the mode the product is actually
    // about, so the plain last-bettor game is now the deliberate downgrade rather than the
    // accidental norm. Safe as a default: roiPct already defaults to 100 (Insanity needs >=50 and
    // allows up to 150), and the >=1 SOL dev-buy requirement is surfaced by the helper text under
    // the selector the moment the form loads. Validation runs on submit, so the form does not open
    // in an error state.
    salvadorMode: 'random', salvadorBps: '1', salvadorStepBps: '0.25', salvadorCapBps: '3',
    // WHICH bot plays this coin. The host picks a character, not a setting — the roster and the
    // behaviour behind each name live server-side (routes/launch.js), so only the key travels.
    // Betty is the default deliberately: she is the hedge between the other two.
    bot: 'betty',
    // The AI bot's winnings policy — what it does with its profit (ROI + salvations + jackpot).
    // Independent of the character above: any bot can burn, pay out, or reinvest.
    // ⚠️ NOT 'burn'. Burning is the only policy that DESTROYS value rather than moving it, so it
    // must be a deliberate choice, never what you get for not opening the dropdown. It caught the
    // author on test 1 ("I forgot that we don't want to burn anything") — and a host who never looks
    // is exactly who a default protects.
    winningsPolicy: 'pay_host',
  });
  const [mediaFile, setMediaFile] = useState(null);
  const [mediaPreview, setMediaPreview] = useState(null);
  const [socialsOpen, setSocialsOpen] = useState(false);
  // The itemised costs collapse. The TOTAL stays visible either way — that was the whole point of
  // adding this (a host who meets 0.71 SOL for the first time in Phantom does not launch), but the
  // breakdown behind it is reference material and was eating half the form.
  const [costsOpen, setCostsOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [loading, setLoading] = useState(false);
  const [stage, setStage] = useState('');
  const [result, setResult] = useState(null);
  // WHAT THE WALLET WILL ACTUALLY BE ASKED FOR. Served from the same constants the launch route
  // charges, so the quote cannot drift from the bill. Fetched, not hardcoded, for that reason.
  const [costs, setCosts] = useState(null);

  // ⭐ A launch that got its COIN but never its GAME. The host signed #1 and stopped, so the coin is
  // real and already paid for — and before this there was no way back except launching again and
  // paying twice. Looked up per wallet; the backend proves the coin exists on chain AND that no game
  // references it before reporting one.
  const [resumeTarget, setResumeTarget] = useState(null);
  const [errors, setErrors] = useState({});

  const set = (k, v) => { setForm(f => ({ ...f, [k]: v })); setErrors(e => ({ ...e, [k]: null })); };

  // The effective website choice: the host's explicit pick if they made one, otherwise whatever the
  // server says is safe here. Derived rather than written into state so the server default can arrive
  // late (costs are fetched) without ever clobbering a choice the host already made.
  const coinLinkOffered = !costs || costs.coinLinkEnabled !== false;
  const websiteMode = form.websiteMode || (costs && costs.defaultWebsiteMode) || 'coin';

  useEffect(() => {
    let cancelled = false;
    // Never block the form on this: a host with nothing stranded is the normal case.
    fetch(`${API_URL}/api/launch/costs`)
      .then(r => r.ok ? r.json() : null)
      .then(j => { if (!cancelled && j) setCosts(j); })
      .catch(() => { /* the breakdown just doesn't render — never block the form on it */ });
    return () => { cancelled = true; };
  }, []);

  // ⚠️ ITS OWN EFFECT, KEYED ON publicKey — this lived inside the costs effect above, which has an
  // EMPTY dependency array and therefore runs once on mount. On a page load the wallet reconnects
  // AFTER mount, so publicKey was still null when it ran and the lookup never happened again: the
  // resume banner could not appear for the one situation it exists to rescue. Found the first time
  // it was tried for real.
  useEffect(() => {
    if (!publicKey) { setResumeTarget(null); return; }
    let cancelled = false;
    fetch(`/launchpad/unfinished?wallet=${publicKey.toBase58()}`)
      .then(r => r.json())
      .then(j => {
        if (cancelled) return;
        const u = (j.unfinished && j.unfinished[0]) || null;
        setResumeTarget(u);
        // ⚠️⚠️ PUT THE STORED SETTINGS BACK INTO THE FORM. Signature 2 is built from `form`, so
        // without this a resume silently used the DEFAULTS — the whole point of persisting
        // gameParams was lost, and the host got a game they never chose (observed live: a 20-minute
        // reset at low ROI came back as 60+5 at 100%). Storing them and not applying them was worse
        // than not storing them, because it looked like it worked.
        // Only the game settings are restored; coin fields (name, image) are irrelevant by now.
        if (u && u.gameParams) {
          const p = u.gameParams;
          setForm(prev => ({
            ...prev,
            roiPct: p.roiPct ?? prev.roiPct,
            hostFeePct: p.hostFeePct ?? prev.hostFeePct,
            timerDuration: p.timerDuration ?? prev.timerDuration,
            timeIncrement: p.timeIncrement ?? prev.timeIncrement,
            timerMode: p.timerMode ?? prev.timerMode,
            salvadorMode: p.salvadorMode ?? prev.salvadorMode,
            salvadorBps: p.salvadorBps ?? prev.salvadorBps,
            salvadorStepBps: p.salvadorStepBps ?? prev.salvadorStepBps,
            salvadorCapBps: p.salvadorCapBps ?? prev.salvadorCapBps,
            devBuySol: p.devBuySol ?? prev.devBuySol,
            botFuelSol: p.botFuelSol ?? prev.botFuelSol,
          }));
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [publicKey]);

  const inputStyle = (key) => ({
    width: '100%', background: 'var(--bg)',
    border: `1px solid ${errors[key] ? 'var(--accent-red)' : 'var(--border)'}`,
    color: 'var(--text-primary)', padding: '12px 16px', fontSize: '16px',
    fontFamily: 'var(--font-body)', outline: 'none', transition: 'border-color 0.2s',
  });
  const labelStyle = { fontSize: '11px', color: 'var(--text-muted)', letterSpacing: '0.1em', marginBottom: '8px', display: 'block' };
  const fieldStyle = { marginBottom: '24px' };
  const errorStyle = { fontSize: '11px', color: 'var(--accent-red)', marginTop: '6px' };
  const optionalStyle = { color: 'var(--text-muted)', letterSpacing: 'normal' };

  function acceptFile(f) {
    if (!f) return;
    const isVideo = f.type === 'video/mp4';
    const isImage = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(f.type);
    if (!isImage && !isVideo) { toast.error("Unsupported file type (.jpg, .gif, .png or .mp4)"); return; }
    if (isImage && f.size > MAX_IMAGE_BYTES) { toast.error('Image exceeds 15mb'); return; }
    if (isVideo && f.size > MAX_VIDEO_BYTES) { toast.error('Video exceeds 30mb'); return; }
    setMediaFile(f);
    setMediaPreview({ url: URL.createObjectURL(f), isVideo });
    setErrors(e => ({ ...e, media: null }));
  }

  // Every rule here also exists on-chain. Validating locally only turns a confusing failure into a
  // clear one — an out-of-range value reaching the chain comes back as a raw reject, which Phantom
  // surfaces to the user as "malicious transaction".
  // Mirrors FUEL_* in the backend's launch route. c = min-bet floor, r = the MEASURED net cost of a
  // bet. Component scope on purpose: BOTH validate() and the render below need these.
  // ⚠️ If the backend's values change, these must change with them, or the form quotes a split the
  // server will not honour.
  const FUEL_RENT_SHARE = 0.00264 / (0.01 + 0.00264);        // ~20.9% of the extra is rent
  const fuelSol = parseFloat(form.botFuelSol) || 0;
  const fuelAmmoSol = fuelSol * (1 - FUEL_RENT_SHARE);
  const fuelMoves = Math.round(fuelSol / (0.01 + 0.00264));  // ~80 moves per SOL
  // ⭐ THE BOT MAKES THE DEV BUY (2026-12-08), so pump.fun's first-block fee does not apply. Signature 1
  // also hands the bot the buy's slack and a small reserve (the backend's /costs says how much); what
  // it does not spend stays with it as fuel. 0 against an older backend that does not send them.
  const botBuyExtraSol = (dev) => costs
    ? ((Number.isFinite(dev) ? dev : 0) + fuelAmmoSol) * (costs.botBuySlackPct || 0) / 100 + (costs.botBuyReserveSol || 0)
    : 0;

  function validate() {
    const e = {};
    if (!form.name.trim() || form.name.trim().length < 3) e.name = 'At least 3 characters';
    else if (form.name.length > 30) e.name = 'Max 30 characters (it also names the game)';
    // The real ceiling is the packet limit, not 30 — and the ticker shares the budget. Blocked here
    // so nobody gets refused only after uploading an image; the server still checks exactly.
    else if (form.name.length + form.symbol.length > TEXT_BUDGET) {
      e.name = `Name + ticker must be ${TEXT_BUDGET} characters or fewer — the launch has to fit in one transaction`;
    }
    if (!form.symbol.trim()) e.symbol = 'Required';
    else if (form.symbol.length > 10) e.symbol = 'Max 10 characters';
    if (!mediaFile) e.media = 'An image or video is required';

  const d = parseFloat(form.devBuySol);
    if (!(d > 0)) e.devBuySol = 'Must be greater than 0';
    else if (d < MIN_DEV_BUY_SOL) e.devBuySol = `Minimum is ${MIN_DEV_BUY_SOL} SOL — this becomes the prize pool`;
    else if (d > MAX_DEV_BUY_SOL) e.devBuySol = `Maximum is ${MAX_DEV_BUY_SOL} SOL — above this the coin graduates off the curve on creation`;
    if (form.botFuelSol !== '' && !(fuelSol >= 0)) e.botFuelSol = 'Must be zero or a positive number';
    // The bot's ammunition is bought in the SAME buy, so it counts against the curve cap.
    else if (d > 0 && d + fuelAmmoSol > MAX_DEV_BUY_SOL) {
      e.botFuelSol = `Dev-buy + bot fuel would put ${(d + fuelAmmoSol).toFixed(2)} SOL through the curve (max ${MAX_DEV_BUY_SOL})`;
    }

    const roi = parseFloat(form.roiPct), hf = parseFloat(form.hostFeePct);
    const td = parseInt(form.timerDuration, 10), ti = parseInt(form.timeIncrement, 10);
    const insanity = form.salvadorMode === 'random';
    const maxRoi = insanity ? 150 : 100;

    if (!(roi >= 20 && roi <= maxRoi)) e.roiPct = `ROI must be between 20% and ${maxRoi}%`;
    if (!(hf >= 1 && hf <= 5)) e.hostFeePct = 'Host fee must be between 1% and 5%';
    // ⭐ FLOORS ARE ABOUT THE COIN, NOT THE GAME. The contract happily accepts a 1-minute timer
    // and the game plays fine — but the coin dies with it. A launch that resolves in three
    // minutes gives nobody time to find the coin, buy in, or bet, and the host is left holding a
    // dead token wondering what happened. Most people launching here will not have thought that
    // through, so the form will not let them: 20 minutes on the clock, 5 minutes added per bet.
    // ⚠️ This is a GUARDRAIL, not a security control — the timer lives in signature 2, which the
    // client builds, so a hand-rolled request can still set anything the contract allows.
    if (!(td >= 20 && td <= 1440)) e.timerDuration = 'Timer must be between 20 and 1440 minutes — under 20 the coin has no time to find buyers';
    if (form.timerMode === 'cumulative' && !(ti >= 5 && ti <= 120))
      e.timeIncrement = 'Each bet must add between 5 and 120 minutes';

    // Salvador ranges match the contract exactly. Without these an out-of-range value reaches the
    // chain as a raw InvalidSalvadorBps reject, which Phantom flags to the user as "malicious".
    if (form.salvadorMode === 'fixed') {
      const b = parseFloat(form.salvadorBps);
      if (!(b >= 0.5 && b <= 3)) e.salvadorBps = 'Salvation reward must be between 0.5% and 3%';
    }
    if (form.salvadorMode === 'progressive') {
      const b = parseFloat(form.salvadorBps), st = parseFloat(form.salvadorStepBps), c = parseFloat(form.salvadorCapBps);
      if (!(b >= 0.5 && b <= 1)) e.salvadorBps = 'Starting bounty must be between 0.5% and 1%';
      if (!(st >= 0.1 && st <= 0.5)) e.salvadorStepBps = 'Step increase must be between 0.1% and 0.5%';
      if (!(c >= 2 && c <= 3)) e.salvadorCapBps = 'Cap must be between 2% and 3%';   // [v15] (v14 allowed 5%)
    }
    if (insanity) {
      if (roi < 50) e.roiPct = 'Insanity games need at least 50% ROI (keeps the per-bet VRF fee fair)';
      // The contract gates Insanity on random_min_pool = 0.5 SOL worth, and platform fees come off the
      // deposit BEFORE it becomes the pool — so 0.5 SOL yields only ~0.475 and is rejected on-chain.
      if (d < MIN_DEV_BUY_SOL_INSANITY) e.devBuySol = `Insanity needs a dev-buy of at least ${MIN_DEV_BUY_SOL_INSANITY} SOL (the prize pool must clear the VRF floor)`;
    }

    setErrors(e);
    return Object.keys(e).length === 0;
  }

  // lastValidBlockHeight is what actually bounds a transaction's life — see lib/confirmTx.js.
  async function pollConfirm(sig, what, lastValidBlockHeight) {
    await confirmSignature(connection, sig, { lastValidBlockHeight, label: what });
  }

  async function handleLaunch() {
    if (!connected || !publicKey) { toast.error('Connect your wallet first'); return; }
    if (LAUNCH_PAUSED && !resumeTarget) { toast.error('New launches are paused for now'); return; }
    // A resume reuses settings the sidecar already holds — and validate() checks coin fields (image,
    // name, symbol) that a resume neither needs nor has, so it would block the one path that exists
    // to rescue a paid-for coin.
    if (!resumeTarget && !validate()) return;

    // ⚠️ CHECK THE WALLET COVERS *BOTH* SIGNATURES BEFORE STARTING.
    // Signature 1 creates a real coin and spends the dev-buy. Signature 2 starts the game.
    // Running out of SOL between them is the worst outcome the flow has: the coin exists, the
    // money is gone, and there is no game and no creator rewards. Far better to refuse up front.
    if (costs) {
      const isIns = form.salvadorMode === 'random';
      const seedSol = (isIns && costs.botSeedSolInsanity != null) ? costs.botSeedSolInsanity : costs.botSeedSol;
      // On a resume the dev-buy is ALREADY SPENT — only the game side is still to pay.
      const seedForResume = (resumeTarget && resumeTarget.botSeedSol != null) ? resumeTarget.botSeedSol : seedSol;
      const needed = resumeTarget
        ? seedForResume + costs.onboardFeeSol + costs.estChainSol
        : parseFloat(form.devBuySol) + (parseFloat(form.botFuelSol) || 0) + seedSol + costs.onboardFeeSol + costs.estChainSol
          + botBuyExtraSol(parseFloat(form.devBuySol));
      try {
        const have = (await connection.getBalance(publicKey)) / 1e9;
        if (have < needed) {
          toast.error(`Not enough SOL: this launch needs about ${needed.toFixed(3)} across BOTH transactions, your wallet has ${have.toFixed(3)}.`);
          return;
        }
      } catch (_) { /* if the balance cannot be read, do not block the launch on it */ }
    }

    setLoading(true);
    setResult(null);
    try {
      // Declared across the branch below: a RESUME skips straight to verification, so neither of
      // these is created on that path.
      let prepData;
      let sig1 = null;

      if (resumeTarget) {
        // The coin already exists and was paid for. Everything step 1 would have produced is either
        // already on chain or was stored on the sidecar at the original attempt.
        // ⚠️ /verify still runs below — it re-checks the on-chain creator, so resuming cannot be
        // used to attach a game to a coin this wallet does not actually own.
        setStage('Resuming — your coin already exists, starting its game…');
        prepData = {
          mint: resumeTarget.mint,
          creator: resumeTarget.bot,
          botWallet: resumeTarget.bot,
          botSeedSol: resumeTarget.botSeedSol,
          gameName: resumeTarget.gameName,
        };
      } else {
      // ── 1. metadata + coin creation tx (the backend hands back an UNSIGNED v0 transaction; the
      //       mint co-signs only after the wallet has had its turn, so Phantom can attach Lighthouse) ──
      setStage('Uploading metadata…');
      const fd = new FormData();
      fd.append('image', mediaFile);
      ['name', 'symbol', 'description', 'website', 'twitter', 'telegram', 'devBuySol', 'botFuelSol'].forEach(k => fd.append(k, form[k]));
      // The server owns the URL: it resolves this AFTER drawing the mint, so 'coin' can become a real
      // address. Sending only the mode keeps the coin page link impossible to forge from the client.
      fd.append('websiteMode', websiteMode);
      fd.append('wallet', publicKey.toBase58());
      // Tells the backend to apply the higher (1 SOL) minimum dev-buy for Insanity.
      if (form.salvadorMode === 'random') fd.append('insanity', 'true');
      // Only the key — the server owns the name/behaviour pairing so the two can never disagree.
      fd.append('bot', form.bot);
      fd.append('winningsPolicy', form.winningsPolicy);
      // ⭐ THE SETTINGS SIGNATURE 2 NEEDS, SENT AT SIGNATURE 1. They are used only when building
      // tx2, so the server never saw them — which is exactly why a launch abandoned between the
      // two signatures could not be resumed: the coin existed and was paid for, and nobody could
      // reconstruct the game. Stored on the sidecar so the launch can be finished later.
      // Advisory only: tx2 is still built and signed client-side, so these are for RECOVERY,
      // not enforcement.
      fd.append('gameParams', JSON.stringify({
        roiPct: form.roiPct, hostFeePct: form.hostFeePct,
        timerDuration: form.timerDuration, timeIncrement: form.timeIncrement,
        timerMode: form.timerMode, salvadorMode: form.salvadorMode,
        salvadorBps: form.salvadorBps, salvadorStepBps: form.salvadorStepBps,
        salvadorCapBps: form.salvadorCapBps, devBuySol: form.devBuySol, botFuelSol: form.botFuelSol,
      }));

      const prep = await fetch(`/launchpad/prepare`, { method: 'POST', body: fd });
      prepData = await prep.json();
      if (!prep.ok) throw new Error(prepData.error || 'Failed to prepare the launch');

      setStage('Signature 1 of 2 — creating the coin…');
      // ⚠️ v0, NOT legacy. The backend builds signature 1 against an Address Lookup Table so the
      // transaction leaves room for Phantom's Lighthouse assertions (1181 -> 915 of 1232 bytes).
      // Transaction.from() cannot parse a v0 message — if this line is ever reverted without also
      // reverting the backend, every launch dies at the wallet step. Signature 2 stays legacy.
      const tx1 = VersionedTransaction.deserialize(Buffer.from(prepData.txBase64, 'base64'));
      // The wallet signs FIRST and may append its own instructions while doing so — Phantom adds
      // Lighthouse assertions here to guarantee the preview it showed. That is why the mint has not
      // signed yet: appending would invalidate an existing signature, and a transaction Phantom
      // cannot append to is one it blocks as unguaranteeable.
      let signed1;
      try {
        signed1 = await anchorWallet.signTransaction(tx1);
      } catch (rejected) {
        // Rejecting the prompt leaves a drawn vanity key and a minted bot wallet held server-side.
        // Hand them straight back. Fire-and-forget: the backend reaper reclaims them within a
        // minute regardless, and this must never mask the real reason the launch stopped.
        fetch('/launchpad/abandon', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ mint: prepData.mint }),
        }).catch(() => {});
        throw rejected;
      }

      // Send it back so the mint can sign LAST. The backend re-checks every instruction it issued
      // is still present and unaltered before it co-signs, so the wallet round-trip cannot be used
      // to slip in a different coin, creator or amount.
      setStage('Finalising the transaction…');
      const cosignRes = await fetch('/launchpad/cosign', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          mint: prepData.mint,
          txBase64: Buffer.from(signed1.serialize()).toString('base64'),
        }),
      });
      const cosignData = await cosignRes.json().catch(() => ({}));
      if (!cosignRes.ok) throw new Error(cosignData.error || 'Could not finalise the transaction');

      const finalTx = VersionedTransaction.deserialize(Buffer.from(cosignData.txBase64, 'base64'));
      sig1 = await connection.sendRawTransaction(finalTx.serialize(), { maxRetries: 5 });
      setStage('Confirming the coin…');
      // /prepare already returns lastValidBlockHeight for exactly this — it was being discarded.
      await pollConfirm(sig1, 'Coin creation', prepData.lastValidBlockHeight);

      }

      // ── 2. verify on-chain who the creator actually is — never trust the tx we handed out ──
      setStage('Verifying…');
      const ver = await fetch(`/launchpad/verify`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mint: prepData.mint }),
      }).then(r => r.json()).catch(() => ({}));
      if (ver.creator && ver.creator !== prepData.creator) {
        throw new Error('On-chain creator does not match — stopping before creating a game');
      }

      // ── 3. onboard (operator-signed). initialize_game REQUIRES the TokenConfig this creates. ──
      setStage('Registering the coin as a game token…');
      const onb = await fetch(`${API_URL}/api/tokens/onboard`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mint: prepData.mint, dryRun: false }),
      });
      const onbJson = await onb.json().catch(() => ({}));
      if (!onb.ok || !onbJson.ok) throw new Error('Could not register the coin: ' + (onbJson.reason || 'try again'));

      // ── 4. derive the game's numbers. The host is never asked for these:
      //       deposit  = the whole dev-buy (that bag IS the prize)
      //       min_bet  = the on-chain floor onboarding just computed from the live curve price
      const dec = 10 ** onbJson.decimals;
      const tokenProgram = new PublicKey(ver.tokenProgram);
      const mint = new PublicKey(prepData.mint);
      const hostTokenAccount = await getAssociatedTokenAddress(mint, publicKey, false, tokenProgram);
      const bal = await connection.getTokenAccountBalance(hostTokenAccount);
      const depositBase = BigInt(bal.value.amount);
      const minBetBase = BigInt(onbJson.minBetFloor);
      if (depositBase <= 0n) throw new Error('No tokens from the dev-buy to fund the game with');

      const roi = parseFloat(form.roiPct);
      const af = antiFarm(Number(depositBase) / dec, Number(minBetBase) / dec, roi);
      if (af < 500) throw new Error(`Anti-farming gate: (deposit ÷ min bet) × ROI = ${af}, needs 500+. Raise the dev-buy or the ROI.`);

      // ── 5. initialize_game + fund_game, bundled atomically ──
      setStage('Signature 2 of 2 — starting the game…');
      const program = getProgram(anchorWallet, connection);
      // ⚠️ USE THE SERVER'S NAME, never re-derive it. The backend resolves collisions (a second game
      // on the same coin becomes "CHILL 2") and wrote the sidecar with that name — and the runner
      // derives the game PDA from it. Recomputing from the coin name here is how the two sides used
      // to disagree: the sidecar would say "CHILL 2" while this signed a PDA for "CHILL".
      const gameName = prepData.gameName || form.name.trim();
      const gamePda = getGamePda(publicKey, gameName);

      const timerMode = form.timerMode === 'vanilla' ? 0 : 1;
      const salvMode = { off: 0, fixed: 1, progressive: 2, random: 3 }[form.salvadorMode] ?? 0;
      const pctBps = (v) => Math.round(parseFloat(v || '0') * 100);

      const initIx = await program.methods
        .initializeGame(
          gameName, new BN(depositBase.toString()), new BN(minBetBase.toString()),
          new BN(Math.round(roi * 100)),
          new BN(parseInt(form.timerDuration, 10) * 60),
          new BN(Math.round(parseFloat(form.hostFeePct) * 100)),
          timerMode,
          new BN(timerMode === 1 ? parseInt(form.timeIncrement, 10) * 60 : 0),
          salvMode,
          (salvMode === 1 || salvMode === 2) ? pctBps(form.salvadorBps) : 0,
          salvMode === 2 ? pctBps(form.salvadorStepBps) : 0,
          salvMode === 2 ? pctBps(form.salvadorCapBps) : 0
        )
        .accounts({
          game: gamePda, initialBet: getBetPda(gamePda, 0), host: publicKey, tokenMint: mint,
          config: CONFIG_PDA, tokenConfig: getTokenConfigPda(mint), systemProgram: SystemProgram.programId,
        }).instruction();

      // [v15] fund_game_ata once v15 is live (a pad coin's host fee goes to the host's own token account), else
      // fund_game — lib/program.js fundGameIx reads which program is live.
      const fundIx = await fundGameIx(program, connection, { gamePda, host: publicKey, mint, hostTokenAccount, tokenProgram });

      const ixs = [];
      if (onbJson.wasNewOnboard === true) {
        ixs.push(SystemProgram.transfer({
          fromPubkey: publicKey, toPubkey: OPERATOR_TREASURY, lamports: CUSTOM_TOKEN_ONBOARD_FEE_LAMPORTS,
        }));
      }
      // Seed this coin's bot with its working float. This MOVED here from signature 1 on 2026-08-06:
      // as a lone SOL transfer to a brand-new address next to a token creation, Phantom's simulator
      // read it as a drainer and blocked every launch. Here it sits beside real program calls, which
      // is what an ordinary funding step looks like. See the long note in the backend launch route.
      if (prepData.botWallet && prepData.botSeedSol > 0) {
        ixs.push(SystemProgram.transfer({
          fromPubkey: publicKey,
          toPubkey: new PublicKey(prepData.botWallet),
          lamports: Math.round(prepData.botSeedSol * 1e9),
        }));
      }
      ixs.push(initIx, fundIx);

      const tx2 = new Transaction().add(...ixs);
      tx2.feePayer = publicKey;
      const bh2 = await connection.getLatestBlockhash('confirmed');
      tx2.recentBlockhash = bh2.blockhash;
      const signed2 = await anchorWallet.signTransaction(tx2);
      const sig2 = await connection.sendRawTransaction(signed2.serialize(), { maxRetries: 5 });
      setStage('Confirming the game…');
      await pollConfirm(sig2, 'Game creation', bh2.lastValidBlockHeight);

      setResult({
        mint: prepData.mint,
        creator: ver.creator || prepData.creator,
        creatorMatches: !ver.creator || ver.creator === prepData.creator,
        gamePda: gamePda.toBase58(),
        coinSig: sig1, gameSig: sig2,
        depositUi: Number(depositBase) / dec,
        minBetUi: Number(minBetBase) / dec,
        ratio: Math.round(Number(depositBase) / Number(minBetBase)),
        paidOnboardFee: onbJson.wasNewOnboard === true,
      });
      toast.success('Coin launched and game is live ✓');
    } catch (err) {
      console.error(err);
      toast.error(err.message || 'Launch failed');
    } finally {
      setLoading(false);
      setStage('');
    }
  }

  return (
    <>
      <Navbar />
      <main style={{ maxWidth: '900px', margin: '0 auto', padding: '40px 24px' }}>
        <h1 className="h-display-lg" style={{ marginBottom: '8px' }}>LAUNCH A COIN</h1>
        <p style={{ color: 'var(--text-secondary)', marginBottom: '32px', fontSize: '14px' }}>
          Creates the coin and starts a game in it. Your dev-buy becomes the prize pool.
        </p>

        {LAUNCH_PAUSED && (
          <div style={{
            border: '2px solid #f0b400', borderRadius: '8px', padding: '14px 16px',
            marginBottom: '24px', background: 'rgba(240,180,0,0.08)', fontSize: '13px', lineHeight: 1.55,
          }}>
            <div style={{ color: '#f0b400', fontWeight: 700, marginBottom: '6px' }}>NEW LAUNCHES ARE PAUSED</div>
            pump.fun added a new fee on a coin’s first block on December 4, and our launch is being updated for it.
            {' '}New launches will be back soon. If you already started a launch, you can still finish it here.
          </div>
        )}

        {!connected ? (
          <div style={{ padding: '40px 0' }}><WalletMultiButton /></div>
        ) : result ? (
          <div>
            <div style={{ padding: '20px', border: '1px solid var(--border)', background: 'var(--bg)', marginBottom: '20px' }}>
              <div style={{ fontSize: '11px', color: 'var(--text-muted)', letterSpacing: '0.1em', marginBottom: '12px' }}>LIVE</div>
              <Row label="MINT" value={result.mint} mono />
              <Row label="GAME" value={result.gamePda} mono />
              <Row label="PRIZE POOL" value={`${result.depositUi.toLocaleString('en-US')} (min bet ${result.minBetUi.toLocaleString('en-US')} — ${result.ratio.toLocaleString('en-US')}× the entry)`} />
              <Row label="CREATOR VERIFIED" value={result.creatorMatches ? 'YES ✓' : 'MISMATCH ✗'}
                   color={result.creatorMatches ? 'var(--text-primary)' : 'var(--accent-red)'} />
              {result.paidOnboardFee && (
                <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '8px' }}>
                  Included the one-time 0.01 SOL token-registration fee.
                </div>
              )}
            </div>
            <div style={{ display: 'flex', gap: '18px', fontSize: '13px' }}>
              <a href={`/games/${result.gamePda}`} style={{ color: 'var(--text-primary)', textDecoration: 'underline' }}>Open the game →</a>
              {/* Our OWN coin page. It was missing, so the only coin link on the success screen
                  sent people straight to pump.fun — off our site, at the exact moment they are
                  most engaged. ours first, theirs second. */}
              <a href={`/coin/${result.mint}`} style={{ color: 'var(--text-primary)', textDecoration: 'underline' }}>Coin page →</a>
              <a href={`https://pump.fun/coin/${result.mint}`} target="_blank" rel="noopener noreferrer"
                 style={{ color: 'var(--text-secondary)', textDecoration: 'underline' }}>View on pump.fun ↗</a>
            </div>
            <div style={{ marginTop: '28px' }}>
              <button onClick={() => { setResult(null); setMediaFile(null); setMediaPreview(null); }} style={btnSecondary}>
                LAUNCH ANOTHER
              </button>
            </div>
          </div>
        ) : (
          <div style={{ maxWidth: '620px' }}>
            <div style={{ marginBottom: '8px', fontSize: '14px', color: 'var(--text-primary)', fontWeight: '700', letterSpacing: '0.05em' }}>COIN DETAILS</div>
            <div style={{ marginBottom: '24px', fontSize: '12px', color: 'var(--text-muted)' }}>
              Choose carefully, these can&apos;t be changed once the coin is created
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>COIN NAME</label>
              <input value={form.name} onChange={e => set('name', e.target.value)} maxLength={30}
                     placeholder="Name your coin" style={inputStyle('name')} />
              <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '6px' }}>Also names the game.</div>
              {/* Live headroom against the packet limit — see the note on TX_BUDGET. Counts the
                  ticker too, because the two share one budget and a long ticker shortens the name. */}
              {(() => {
                const used = form.name.length + form.symbol.length;
                const over = used > TEXT_BUDGET;
                const close = !over && used >= TEXT_BUDGET - 4;
                if (!used) return null;
                return (
                  <div style={{
                    fontSize: '11px', marginTop: '4px', lineHeight: 1.6,
                    color: over ? 'var(--accent-red)' : close ? '#f0c040' : 'var(--text-muted)',
                  }}>
                    Name + ticker: {used} of {TEXT_BUDGET} characters that fit in one transaction
                    {over && ' — too long to launch, shorten by ' + (used - TEXT_BUDGET)}
                  </div>
                );
              })()}
              {errors.name && <div style={errorStyle}>{errors.name}</div>}
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>TICKER</label>
              <input value={form.symbol} onChange={e => set('symbol', e.target.value.toUpperCase())} maxLength={10}
                     placeholder="Add a coin ticker (e.g. DOGE)" style={inputStyle('symbol')} />
              {errors.symbol && <div style={errorStyle}>{errors.symbol}</div>}
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>DESCRIPTION <span style={optionalStyle}>(Optional)</span></label>
              <textarea value={form.description} onChange={e => set('description', e.target.value)} rows={4}
                        placeholder="Write a short description" style={{ ...inputStyle('description'), resize: 'vertical' }} />
            </div>

            <div style={fieldStyle}>
              <button type="button" onClick={() => setSocialsOpen(o => !o)}
                      style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--text-primary)', fontSize: '13px', fontFamily: 'var(--font-body)', letterSpacing: '0.05em' }}>
                Add social links <span style={optionalStyle}>(Optional)</span> {socialsOpen ? '⌃' : '⌄'}
              </button>
              {socialsOpen && (
                <div style={{ marginTop: '16px' }}>
                  {/* WEBSITE is a choice, not a text box. pump.fun renders this link on their own coin
                      page, so pointing it at ours turns their traffic into game traffic — and we can
                      only offer that because the mint is ground in advance, so the coin's address (and
                      therefore its page) is known before the coin exists. The URL itself is built
                      SERVER-side once the key is drawn; the form only sends which option was picked. */}
                  <div style={fieldStyle}>
                    <label style={labelStyle}>WEBSITE</label>
                    <select value={websiteMode} onChange={e => set('websiteMode', e.target.value)}
                            style={{ ...inputStyle('websiteMode'), cursor: 'pointer' }}>
                      {/* Absent entirely where linking to ourselves would publish an unlisted host. */}
                      {coinLinkOffered && <option value="coin">THIS COIN&apos;S GAME PAGE — recommended</option>}
                      <option value="custom">MY OWN SITE</option>
                      <option value="none">NONE</option>
                    </select>
                    {websiteMode === 'custom' && (
                      <input value={form.website} onChange={e => set('website', e.target.value)}
                             placeholder="https://..." style={{ ...inputStyle('website'), marginTop: '8px' }} />
                    )}
                    <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '6px', lineHeight: 1.7 }}>
                      {websiteMode === 'coin' && 'Your coin’s page here — the live pot, the timer and your bot. Anyone who finds the coin on pump.fun lands on the game.'}
                      {websiteMode === 'custom' && 'Your own link. The coin’s game page is still reachable from the coin itself.'}
                      {websiteMode === 'none' && 'No website link on the coin.'}
                    </div>
                  </div>

                  {[['twitter', 'X'], ['telegram', 'TELEGRAM']].map(([k, l]) => (
                    <div key={k} style={fieldStyle}>
                      <label style={labelStyle}>{l}</label>
                      <input value={form[k]} onChange={e => set(k, e.target.value)} placeholder="Add URL" style={inputStyle(k)} />
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div
              onDragOver={e => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={e => { e.preventDefault(); setDragOver(false); acceptFile(e.dataTransfer.files?.[0]); }}
              style={{ border: `1px dashed ${dragOver ? 'var(--text-secondary)' : (errors.media ? 'var(--accent-red)' : 'var(--border)')}`,
                       background: 'var(--bg)', padding: '32px 20px', textAlign: 'center', marginBottom: '16px' }}>
              {mediaPreview ? (
                mediaPreview.isVideo
                  ? <video src={mediaPreview.url} controls style={{ maxWidth: '260px', maxHeight: '200px' }} />
                  : <img src={mediaPreview.url} alt="" style={{ maxWidth: '160px', maxHeight: '160px', objectFit: 'cover' }} />
              ) : (
                <>
                  <div style={{ fontSize: '14px', color: 'var(--text-primary)', marginBottom: '4px' }}>Select video or image to upload</div>
                  <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '16px' }}>or drag and drop it here</div>
                </>
              )}
              <div style={{ marginTop: '14px' }}>
                <label style={{ ...btnSecondary, display: 'inline-block' }}>
                  {mediaFile ? 'REPLACE FILE' : 'SELECT FILE'}
                  <input type="file" accept="image/png,image/jpeg,image/webp,image/gif,video/mp4"
                         onChange={e => acceptFile(e.target.files?.[0])} style={{ display: 'none' }} />
                </label>
              </div>
            </div>
            {errors.media && <div style={{ ...errorStyle, marginTop: '-8px', marginBottom: '16px' }}>{errors.media}</div>}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '20px', marginBottom: '28px', fontSize: '11px', color: 'var(--text-muted)', lineHeight: 1.8 }}>
              <div>
                <div style={{ color: 'var(--text-secondary)', fontWeight: '700', marginBottom: '4px' }}>File size and type</div>
                • Image - max 15mb. &apos;.jpg&apos;, &apos;.gif&apos; or &apos;.png&apos; recommended<br />
                • Video - max 30mb. &apos;.mp4&apos; recommended
              </div>
              <div>
                <div style={{ color: 'var(--text-secondary)', fontWeight: '700', marginBottom: '4px' }}>Resolution and aspect ratio</div>
                • Image - min. 1000×1000px, 1:1 square recommended<br />
                • Video - 16:9 or 9:16, 1080p+ recommended
              </div>
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>DEV-BUY (SOL) — BECOMES THE PRIZE POOL</label>
              <input value={form.devBuySol} onChange={e => set('devBuySol', e.target.value)} inputMode="decimal" style={inputStyle('devBuySol')} />
              <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '6px', lineHeight: 1.7 }}>
                Your first buy on the curve — these tokens fund the game&apos;s prize.
                Min {form.salvadorMode === 'random'
                  ? `${MIN_DEV_BUY_SOL_INSANITY} SOL for Insanity (${MIN_DEV_BUY_SOL} SOL for other modes)`
                  : `${MIN_DEV_BUY_SOL} SOL`}, max {MAX_DEV_BUY_SOL} SOL (above ~85 the coin would graduate off
                the bonding curve on creation). The minimum bet is set automatically from the coin&apos;s price.
              </div>
              {errors.devBuySol && <div style={errorStyle}>{errors.devBuySol}</div>}
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>BOT FUEL (SOL) — OPTIONAL</label>
              <input value={form.botFuelSol} onChange={e => set('botFuelSol', e.target.value)} inputMode="decimal" placeholder="0" style={inputStyle('botFuelSol')} />
              <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '6px', lineHeight: 1.7 }}>
                Optional. Buys your bot ammunition in the same transaction — at the launch price, the
                cheapest the coin will ever be — and funds the rent its bets cost.
                Leave empty and the bot runs on its standard seed. <strong>You get it back:</strong> whatever
                it has not spent returns to you when the game ends.
                {fuelSol > 0 && (
                  <><br />≈ <strong>{fuelMoves} extra moves</strong> ({fuelAmmoSol.toFixed(3)} SOL of tokens
                  + {(fuelSol - fuelAmmoSol).toFixed(3)} SOL for their rent). Your prize pool is unchanged.</>
                )}
              </div>
              {errors.botFuelSol && <div style={errorStyle}>{errors.botFuelSol}</div>}

              {/* ⚠️ WHAT THE WALLET WILL ACTUALLY ASK FOR. Quoting only the dev-buy and then showing
                  0.71 SOL in Phantom is how you lose a host at the last step — it reads as a skim,
                  and they close the tab instead of asking. So the full number is stated BEFORE they
                  commit, itemised, with the refundable part called out as refundable. */}
              {costs && (() => {
                const dev = parseFloat(form.devBuySol);
                const devOk = Number.isFinite(dev) && dev > 0;
                // Insanity bots hold a bigger reserve, so they are seeded to it — the launch route
                // charges the same switch, and this reads it from there rather than duplicating it.
                const isInsanity = form.salvadorMode === 'random';
                const seed = isInsanity && costs.botSeedSolInsanity != null
                  ? costs.botSeedSolInsanity : costs.botSeedSol;
                // FIXED — the whole point of separating them. These three do not scale with the
                // dev-buy, so a host comparing a 0.5 and a 5 SOL launch can see the overhead is the
                // same both times instead of assuming it is a percentage cut.
                const fixed = [
                  // ⚠️ THIS IS WORKING CAPITAL, NOT A DEPOSIT — and the wording has to say so.
                  // It used to read "almost all comes back to you", which was already a stretch (the
                  // float pays per-bet rent, and in Insanity a VRF fee too). It became wrong once the
                  // agent was allowed to dig into its reserve when it is LOSING: it now converts that
                  // SOL into tokens and bets them, so in a contested game the float ends up in the POT
                  // and only returns if the bot wins. A host who expected a refund would be entitled to
                  // feel misled, so promise only what is actually promised: the unspent remainder.
                  [`Your bot’s starting float${isInsanity ? ' (Insanity)' : ''}`, seed, 'whatever it has not spent playing comes back — a contested game can spend most of it'],
                  ['Token registration', costs.onboardFeeSol, 'one-off fee'],
                  ['Network fees + account rent', costs.estChainSol, 'estimate; most of the rent is refundable'],
                ];
                const fixedTotal = seed + costs.onboardFeeSol + costs.estChainSol;
                // ⚠️ THE WALLET IS ASKED TWICE, so quoting one total surprises the host at the first
                // prompt. Verified against a live run (0.5 dev + 0.3 fuel): signature 1 asked 0.765.
                // estChain sits in signature 1 — that is where the mint, both ATAs and the metadata
                // account are created.
                const botBuy = botBuyExtraSol(dev);
                const sig1 = (devOk ? dev : 0) + fuelAmmoSol + costs.estChainSol + botBuy;
                const sig2 = seed + (fuelSol - fuelAmmoSol) + costs.onboardFeeSol;
                const total = (devOk ? dev : 0) + fuelSol + fixedTotal + botBuy;
                const sol = (n) => n == null ? '—' : n.toLocaleString('en-US', { maximumFractionDigits: 3 });
                const row = (name, amount, note) => (
                  <div key={name} style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', alignItems: 'baseline', marginBottom: '7px' }}>
                    <span style={{ fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                      {name}
                      {note ? <span style={{ color: 'var(--text-muted)' }}> — {note}</span> : null}
                    </span>
                    <span style={{ fontSize: '12px', color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>{sol(amount)} SOL</span>
                  </div>
                );
                return (
                  <div style={{ marginTop: '14px', border: '1px solid var(--border)', background: 'var(--bg)' }}>
                    {/* COLLAPSED BY DEFAULT, but the TOTAL never hides — that number is the entire
                        reason this exists. The itemisation is reference material, so it waits to be
                        asked for instead of taking half the form. */}
                    <button
                      type="button"
                      onClick={() => setCostsOpen(o => !o)}
                      style={{
                        width: '100%', background: 'transparent', border: 'none', cursor: 'pointer',
                        padding: '12px 16px', display: 'flex', justifyContent: 'space-between',
                        alignItems: 'baseline', gap: '12px', textAlign: 'left', font: 'inherit',
                      }}
                    >
                      <span style={{ ...labelStyle, marginBottom: 0 }}>
                        WHAT YOUR WALLET WILL BE ASKED FOR {costsOpen ? '⌃' : '⌄'}
                      </span>
                      <span style={{ fontFamily: 'var(--font-display)', fontSize: '20px', color: 'var(--accent)', whiteSpace: 'nowrap' }}>
                        {devOk
                          ? `≈ ${sol(total)} SOL`
                          : `${sol(fixedTotal)} SOL + your dev-buy`}
                      </span>
                    </button>

                    {/* The number that surprised a host on the first live run. Always visible — the
                        itemisation below can stay collapsed, but "you will be asked twice" cannot. */}
                    {devOk && (
                      <div style={{ padding: '0 16px 12px', fontSize: '11px', color: 'var(--text-muted)', lineHeight: 1.7 }}>
                        Your wallet asks <strong>twice</strong>: <strong>≈ {sol(sig1)} SOL</strong> to create the
                        coin{fuelSol > 0 ? ' and buy the bot its ammunition' : ''}, then <strong>≈ {sol(sig2)} SOL</strong> to
                        start the game. Neither is the full amount on its own.
                      </div>
                    )}

                    {costsOpen && (
                      <div style={{ padding: '0 16px 14px' }}>
                        {row('Dev-buy — becomes the prize pool', devOk ? dev : null, 'your number, above')}
                        {fuelSol > 0 && row('Bot fuel — ammunition + its rent', fuelSol,
                          `≈ ${fuelMoves} extra moves; unspent tokens and SOL come back to you`)}
                        {botBuy > 0 && row('Bot buy reserve', botBuy,
                          'your bot makes the first buy, so pump.fun’s first-block fee does not apply; what it does not spend stays with it as fuel')}

                        <div style={{
                          ...labelStyle, marginTop: '12px', marginBottom: '8px', paddingTop: '10px',
                          borderTop: '1px dashed var(--border)',
                        }}>
                          FIXED — THE SAME WHETHER YOU LAUNCH WITH {sol(costs.minDevBuySol)} SOL OR {sol(costs.maxDevBuySol)}
                        </div>
                        {fixed.map(([name, amount, note]) => row(name, amount, note))}

                        <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '10px', paddingTop: '10px', borderTop: '1px solid var(--border)', lineHeight: 1.7 }}>
                          Your wallet will show close to this total, not just the dev-buy. Of it,{' '}
                          {sol(seed)} SOL is your bot&apos;s float and most of it comes back — every bet
                          it places locks a little SOL as account rent, so it cannot play without it, and
                          what returns is whatever it did not spend playing.
                          {isInsanity ? ' Insanity bots hold a larger float because each of their bets also pays the randomness fee.' : ''}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>

            {/* ── THE BOT — the launchpad's whole point: an agent plays this coin's game with its
                trading rewards. Two real choices, so both stay VISIBLE, not in the advanced section.
                WHO plays, and what it does with what it wins — deliberately separate questions,
                because they are independent: any character can burn, pay out or reinvest. */}
            <div style={fieldStyle}>
              <label style={labelStyle}>
                YOUR BOT — WHO PLAYS THIS COIN
                <Tooltip>Each coin gets its own bot, funded by that coin&apos;s trading fees. They differ in ONE thing: betting patterns.</Tooltip>
              </label>
              <select value={form.bot} onChange={e => set('bot', e.target.value)} style={{ ...inputStyle('bot'), cursor: 'pointer' }}>
                <option value="macbet">MACBET — THE FIGHTER</option>
                <option value="betty">BETTY — THE KEEPER</option>
                <option value="stringer">STRINGER BET — THE ECONOMIST</option>
              </select>
              <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '6px', lineHeight: 1.7 }}>
                {form.bot === 'macbet' && 'Keeps betting every time he gets enough tokens.'}
                {form.bot === 'betty' && 'Bets every time the counter gets close to zero if she can.'}
                {form.bot === 'stringer' && 'Never outbets himself.'}
              </div>

              {/* ⚠️ HOW THE BOT SPENDS, stated where the bot is chosen. Its fuel is the coin's
                  creator rewards plus the starting float — and when it is LOSING it will spend
                  that float down to a small reserve to buy tokens and answer back. Those tokens
                  go into bets, so in a contested game the float ends up in the pot and returns
                  only if the bot wins. Some games WILL end with it out of fuel. That is the
                  design — it never sells, so no trading means no ammunition — but a host who
                  thought the float was a refundable deposit would be badly surprised. */}
              <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '10px', lineHeight: 1.7 }}>
                It plays on this coin’s <strong>creator rewards</strong> and the starting float you fund it
                with. When it is behind it will spend that float down to a small reserve to buy tokens and
                bet back, so <strong>a hard-fought game can use all of it</strong> — and it is in the pot,
                not held for you. It never sells, so quiet trading means it runs out of fuel and a patient
                player out-lasts it. That is deliberate: the bot is meant to be beatable.
              </div>

              {/* ⭐ THE PART NOBODY WOULD GUESS, and it is the strongest reason to launch here: the
                  bot's points come to YOU. It bets as its own throwaway keypair, so without this the
                  Seeds and Scovilles would orphan on a key nobody keeps — `point_redirects` (written
                  at launch) maps the bot to the host, and the indexer resolves through it at EVERY
                  credit site, in both seeds.js and leaderboard.js. Built and live, not a plan. */}
              <div style={{
                marginTop: '12px', padding: '12px 14px',
                background: 'var(--accent-dim)', border: '1px solid var(--accent)',
                fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.7,
              }}>
                {/* Both currencies are jargon to someone arriving from pump.fun, so each gets a
                    plain-English gloss AND its own door: Seeds explain themselves on /airdrop,
                    Scovilles on the Heat page where the weekly pot actually lives. */}
                <strong style={{ color: 'var(--accent)' }}>Its bets earn YOU the points.</strong>{' '}
                The bot plays with your coin&apos;s own trading fees, and every bet it places credits
                your wallet with{' '}
                <a href="/airdrop" style={{ color: 'var(--text-primary)', textDecoration: 'underline', fontWeight: 600 }}>Seeds</a>{' '}
                (your claim on the future airdrop) and{' '}
                <a href="/leaderboard" style={{ color: 'var(--text-primary)', textDecoration: 'underline', fontWeight: 600 }}>Scovilles</a>{' '}
                (your share of the weekly prize pool) — not the bot&apos;s. It keeps earning them
                while you do nothing.
              </div>
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>
                ...AND WHAT IT DOES WHEN IT WINS
                <Tooltip>An AI agent claims this coin's trading rewards and bets them into the game. When those bets win (ROI, a salvation, or the jackpot), this setting decides where the profit goes. The bot always keeps its own stake so it can keep playing.</Tooltip>
              </label>
              <select value={form.winningsPolicy} onChange={e => set('winningsPolicy', e.target.value)} style={{ ...inputStyle('winningsPolicy'), cursor: 'pointer' }}>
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

            <div style={fieldStyle}>
              <button type="button" onClick={() => setAdvancedOpen(o => !o)}
                      style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--text-primary)', fontSize: '13px', fontFamily: 'var(--font-body)', letterSpacing: '0.05em' }}>
                Game settings <span style={optionalStyle}>(Optional — sensible defaults)</span> {advancedOpen ? '⌃' : '⌄'}
              </button>
              {advancedOpen && (
                <div style={{ marginTop: '16px' }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
                    <div>
                      <label style={labelStyle}>ROI TARGET (%)</label>
                      <input value={form.roiPct} onChange={e => set('roiPct', e.target.value)} inputMode="decimal" style={inputStyle('roiPct')} />
                      {errors.roiPct && <div style={errorStyle}>{errors.roiPct}</div>}
                    </div>
                    <div>
                      <label style={labelStyle}>YOUR FEE PER BET (%)</label>
                      <input value={form.hostFeePct} onChange={e => set('hostFeePct', e.target.value)} inputMode="decimal" style={inputStyle('hostFeePct')} />
                      {errors.hostFeePct && <div style={errorStyle}>{errors.hostFeePct}</div>}
                    </div>
                  </div>

                  <div style={{ ...fieldStyle, marginTop: '16px' }}>
                    <label style={labelStyle}>TIMER MODE</label>
                    <select value={form.timerMode} onChange={e => set('timerMode', e.target.value)} style={{ ...inputStyle('timerMode'), cursor: 'pointer' }}>
                      <option value="cumulative">CUMULATIVE — each bet adds time</option>
                      <option value="vanilla">FIXED — timer resets to full on each bet</option>
                    </select>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
                    <div>
                      <label style={labelStyle}>TIMER (MIN) — 20 OR MORE</label>
                      <input value={form.timerDuration} onChange={e => set('timerDuration', e.target.value)} inputMode="numeric" style={inputStyle('timerDuration')} />
                      {errors.timerDuration
                        ? <div style={errorStyle}>{errors.timerDuration}</div>
                        : <div style={{ fontSize: '10px', color: 'var(--text-muted)', marginTop: '4px' }}>
                            20–1440. Under 20 the coin has no time to find buyers.
                          </div>}
                    </div>
                    {form.timerMode === 'cumulative' && (
                      <div>
                        <label style={labelStyle}>EACH BET ADDS (MIN) — 5 OR MORE</label>
                        <input value={form.timeIncrement} onChange={e => set('timeIncrement', e.target.value)} inputMode="numeric" style={inputStyle('timeIncrement')} />
                        {errors.timeIncrement
                          ? <div style={errorStyle}>{errors.timeIncrement}</div>
                          : <div style={{ fontSize: '10px', color: 'var(--text-muted)', marginTop: '4px' }}>
                              5–120 minutes added per bet.
                            </div>}
                      </div>
                    )}
                  </div>

                  <div style={{ ...fieldStyle, marginTop: '16px' }}>
                    <label style={labelStyle}>SALVADOR</label>
                    <select value={form.salvadorMode} onChange={e => set('salvadorMode', e.target.value)} style={{ ...inputStyle('salvadorMode'), cursor: 'pointer' }}>
                      <option value="off">OFF — plain last-bettor game</option>
                      <option value="fixed">THE SALVADOR — FIXED reward per save</option>
                      <option value="progressive">THE SALVADOR — PROGRESSIVE, rewards grow with each save</option>
                      <option value="random">INSANITY — random reward tier per save (on-chain VRF)</option>
                    </select>
                    {form.salvadorMode === 'random' && (
                      <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '6px', lineHeight: 1.7 }}>
                        Needs at least 50% ROI and a 1 SOL dev-buy (the pool must clear the VRF floor).
                        Adds a small per-bet SOL fee that funds the randomness.
                      </div>
                    )}
                  </div>

                  {(form.salvadorMode === 'fixed' || form.salvadorMode === 'progressive') && (
                    <div style={{ display: 'grid', gridTemplateColumns: form.salvadorMode === 'progressive' ? '1fr 1fr 1fr' : '1fr', gap: '16px' }}>
                      <div>
                        <label style={labelStyle}>{form.salvadorMode === 'progressive' ? 'STARTING BOUNTY (%)' : 'SALVATION REWARD (%)'}</label>
                        <input value={form.salvadorBps} onChange={e => set('salvadorBps', e.target.value)} inputMode="decimal" style={inputStyle('salvadorBps')} />
                        {errors.salvadorBps && <div style={errorStyle}>{errors.salvadorBps}</div>}
                      </div>
                      {form.salvadorMode === 'progressive' && (
                        <>
                          <div>
                            <label style={labelStyle}>STEP (%)</label>
                            <input value={form.salvadorStepBps} onChange={e => set('salvadorStepBps', e.target.value)} inputMode="decimal" style={inputStyle('salvadorStepBps')} />
                            {errors.salvadorStepBps && <div style={errorStyle}>{errors.salvadorStepBps}</div>}
                          </div>
                          <div>
                            <label style={labelStyle}>CAP (%)</label>
                            <input value={form.salvadorCapBps} onChange={e => set('salvadorCapBps', e.target.value)} inputMode="decimal" style={inputStyle('salvadorCapBps')} />
                            {errors.salvadorCapBps && <div style={errorStyle}>{errors.salvadorCapBps}</div>}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div style={{ marginBottom: '20px', padding: '10px 12px', border: '1px solid var(--border)', fontSize: '11px', color: 'var(--text-muted)', lineHeight: 1.7 }}>
              Two wallet signatures: one creates the coin, one starts the game. The coin has to exist before
              its game can be registered.
            </div>

            {resumeTarget && (
              <div style={{
                border: '2px solid #f0b400', borderRadius: '8px', padding: '14px 16px',
                marginBottom: '16px', background: 'rgba(240,180,0,0.08)',
              }}>
                <div style={{ color: '#f0b400', fontWeight: 700, fontSize: '13px', marginBottom: '6px' }}>
                  YOU HAVE AN UNFINISHED LAUNCH
                </div>
                <div style={{ fontSize: '12px', lineHeight: 1.55 }}>
                  <strong>{resumeTarget.coinName || resumeTarget.mint.slice(0, 8)}</strong> exists on chain but has
                  no game — you signed the first transaction and stopped.
                  {' '}<strong>You do not pay for the coin again.</strong> Pressing the button below signs only the
                  second transaction and starts its game.
                </div>
              </div>
            )}

            {/* ⚠️ LOUD, and directly above the button, because the failure it prevents is the
                worst one in this flow: signature 1 creates a REAL coin and spends the dev-buy.
                Stop there and you own a coin with no game — and the creator rewards go to the
                bot that was never funded, not to you. The muted line above was not enough. */}
            <div style={{
              border: '2px solid #ff4d4d', borderRadius: '8px', padding: '14px 16px',
              marginBottom: '16px', background: 'rgba(255,77,77,0.08)',
            }}>
              <div style={{ color: '#ff4d4d', fontWeight: 700, fontSize: '13px', marginBottom: '6px' }}>
                YOU MUST SIGN BOTH TRANSACTIONS
              </div>
              <div style={{ fontSize: '12px', lineHeight: 1.55 }}>
                Signature 1 creates the coin. <strong>Signature 2 starts the game and funds your bot.</strong>
                {' '}If you stop after the first, the coin is already live and paid for, but there is no
                game — and <strong>you will not receive the creator rewards</strong>.
                {' '}Keep enough SOL in your wallet for both.
              </div>
            </div>

            <button onClick={handleLaunch} disabled={loading || (LAUNCH_PAUSED && !resumeTarget)}
              style={{ ...btnPrimary, opacity: loading || (LAUNCH_PAUSED && !resumeTarget) ? 0.6 : 1,
                cursor: LAUNCH_PAUSED && !resumeTarget ? 'not-allowed' : 'pointer' }}>
              {loading ? 'WORKING…' : resumeTarget ? 'FINISH — START THE GAME' : LAUNCH_PAUSED ? 'NEW LAUNCHES PAUSED' : 'LAUNCH COIN + START GAME'}
            </button>
            {loading && stage && <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '10px' }}>{stage}</div>}
          </div>
        )}
      </main>
    </>
  );
}

function Row({ label, value, mono, color }) {
  return (
    <div style={{ marginBottom: '10px' }}>
      <div style={{ fontSize: '10px', color: 'var(--text-muted)', letterSpacing: '0.1em' }}>{label}</div>
      <div style={{ fontSize: mono ? '12px' : '13px', color: color || 'var(--text-primary)', wordBreak: 'break-all', fontFamily: mono ? 'monospace' : 'inherit' }}>{value}</div>
    </div>
  );
}

const btnPrimary = {
  background: 'var(--text-primary)', color: 'var(--bg)', border: 'none',
  padding: '14px 32px', fontSize: '13px', letterSpacing: '0.1em', cursor: 'pointer',
  fontFamily: 'var(--font-body)', fontWeight: '700',
};
const btnSecondary = {
  background: 'transparent', color: 'var(--text-secondary)', border: '1px solid var(--border)',
  padding: '10px 20px', fontSize: '11px', letterSpacing: '0.1em', cursor: 'pointer',
  fontFamily: 'var(--font-body)',
};
