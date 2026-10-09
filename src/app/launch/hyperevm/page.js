'use client';
// ─────────────────────────────────────────────────────────────────────────────────────────────
// /launch/hyperevm — Launch a coin on Signal (HyperEVM) from our own UI. THE COIN ONLY: no game is created here yet.
// Stage 1, the naked launch ([[naked launch first]]: flap, TOLLY, pons and Clanker were each built this way first).
//
// ⭐ /launch/base'S OWN STAGE 1 (aca8299), ADAPTED TO SIGNAL: the same form (name, ticker, image, description, website,
//    X, Telegram, first buy), the same result card. No server launch record yet: the coin's address comes from the
//    pad's own Born event, and the record (with the coin's bot) is stage 2.
//
// ⭐ WHY THIS PAGE AND NOT signal.family'S: its launch tab asks a MetaMask wallet to switch Hyperliquid's big blocks on,
//    which MetaMask cannot sign (chain id 1337) — the operator's first try, 2026-10-08. The launch needs no big block
//    (1.1M gas, simulated from the operator's own address); only Signal's keeper does, to open the pool. lib/signal.js.
//
// ⭐ WHERE SIGNAL DIFFERS FROM CLANKER:
//    · one payable call, value = the first buy, which is ESCROWED and filled at the opening price when the pool opens,
//      ahead of anyone, or refunded if it cannot fill; Signal charges no launch fee
//    · no pool at the launch itself: Signal's keeper opens a Project X pool against WHYPE about a minute later
//    · the launcher's share of the pool fee (70% of what the pad collects, after Project X keeps a seventh) accrues on
//      chain and is claimed on the coin's Signal page
// ─────────────────────────────────────────────────────────────────────────────────────────────
import { useState, useEffect, useCallback } from 'react';
import Navbar from '@/components/Navbar';
import Tooltip from '@/components/Tooltip';
import WalletBar from '@/components/bnb/WalletBar';
import { CopyAddr } from '@/components/bnb/ui';
import { useEvmWallet } from '@/lib/evmWallet';
import { chainOf, clientFor, fmt, STAGING } from '@/lib/bnbGame';
import { parseEth, oneLink, webImage } from '@/lib/clanker';
import { SIGNAL, padTerms, metadataUri, launchCoin, poolOf, firstBuyEstimate, signalTokenUrl } from '@/lib/signal';

const CHAIN = 'hyperevm';
const DESCRIPTION_MAX = 500;
// A ceiling for a test page: the first buy fills ahead of everyone at the opening price, and 5 HYPE already takes
// about 8% of a 56 HYPE opening market cap.
const MAX_FIRST_BUY_WEI = 5n * 10n ** 18n;

function explain(e, coinExists) {
  const raw = String((e && (e.shortMessage || e.message)) || e || '');
  const msg = raw.toLowerCase();
  if (msg.includes('user rejected') || msg.includes('user denied') || msg.includes('rejected the request')) {
    return coinExists ? 'Cancelled in your wallet.' : 'Cancelled in your wallet. Nothing was launched.';
  }
  if (msg.includes('insufficient funds')) {
    return 'Not enough HYPE for the first buy and the gas.' + (coinExists ? '' : ' Nothing was launched.');
  }
  return raw || (coinExists ? 'That step failed.' : 'The launch failed. Nothing was launched.');
}

const pct = (part, whole) => (whole > 0n ? (Number((part * 10000n) / whole) / 100).toFixed(2) + '%' : '—');

export default function LaunchHyperevmPage() {
  const c = chainOf(CHAIN);
  const wallet = useEvmWallet(CHAIN);
  const { provider, account, onChain: onRightChain, wantChain } = wallet;

  const EMPTY = { name: '', symbol: '', description: '', websiteMode: 'none', website: '', twitter: '', telegram: '', firstBuy: '', poolFee: 10000 };
  const [form, setForm] = useState(EMPTY);
  const [image, setImage] = useState(null);
  const [imagePreview, setImagePreview] = useState('');
  const [pin, setPin] = useState(null);
  const [terms, setTerms] = useState(null);        // { openMcapWei, feeTier, live }
  const [held, setHeld] = useState(null);
  const [paidWei, setPaidWei] = useState(null);
  const [errors, setErrors] = useState({});
  const [step, setStep] = useState('');            // '' | pinning | launching
  const [error, setError] = useState('');
  const [predicted, setPredicted] = useState('');
  const [result, setResult] = useState(null);
  const [pool, setPool] = useState(null);          // the Project X pool, once the keeper opens it

  const set = (k, transform) => (e) => {
    const v = transform ? transform(e.target.value) : e.target.value;
    setForm((f) => ({ ...f, [k]: v }));
    setErrors((x) => ({ ...x, [k]: null }));
  };

  useEffect(() => {
    fetch('/launchpad/pin-bnb')
      .then((r) => r.json())
      .then((j) => setPin({ pinning: !!j.pinning, maxImageBytes: j.maxImageBytes || 5242880, accepts: j.accepts || [] }))
      .catch(() => setPin({ pinning: false, maxImageBytes: 0, accepts: [] }));
    padTerms().then((t) => { setTerms(t); setForm((f) => ({ ...f, poolFee: t.feeTier })); });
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
    try { setHeld(BigInt(await clientFor(CHAIN).getBalance({ address: account }))); } catch (_) { /* dashes */ }
  }, [account, onRightChain]);
  useEffect(() => { refreshWallet(); }, [refreshWallet]);
  useEffect(() => () => { if (imagePreview) URL.revokeObjectURL(imagePreview); }, [imagePreview]);

  // After the launch: Signal's keeper opens the pool in a big block, about a minute later. Watch for it.
  useEffect(() => {
    if (!result || pool) return undefined;
    let live = true;
    const look = async () => {
      try { const p = await poolOf(result.token, result.poolFee); if (live && p) setPool(p); } catch (_) { /* ask again */ }
    };
    look();
    const t = setInterval(look, 5000);
    return () => { live = false; clearInterval(t); };
  }, [result, pool]);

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

  const firstBuy = parseEth(form.firstBuy);
  const gas = c.gas || {};
  const expectedGasWei = paidWei === null ? null : paidWei * BigInt(gas.launch || 0n);
  const reserve = expectedGasWei === null ? null : expectedGasWei * 2n;
  const maxFirstBuy = held === null || reserve === null ? null : (held > reserve ? held - reserve : 0n);
  const mcap = terms ? terms.openMcapWei : SIGNAL.fallback.openMcapWei;
  const estTokens = firstBuy && firstBuy > 0n ? firstBuyEstimate(firstBuy, form.poolFee, mcap) : 0n;

  function validate() {
    const e = {};
    const name = form.name.trim();
    const symbol = form.symbol.trim();
    if (name.length < 3 || name.length > 30) e.name = 'Name must be 3-30 characters — it also names the game';
    if (symbol.length < 1 || symbol.length > 10) e.symbol = 'Ticker must be 1-10 characters';
    if (!image) e.image = 'Pick an image — it is permanent once launched';
    if (form.description.length > DESCRIPTION_MAX) e.description = `Up to ${DESCRIPTION_MAX} characters`;
    if (form.websiteMode === 'custom' && !form.website.trim()) e.website = 'Enter your site, or pick NONE';
    for (const k of ['website', 'twitter', 'telegram']) {
      if (k === 'website' && form.websiteMode !== 'custom') continue;
      if (!oneLink(form[k])) e[k] = 'One full link, starting https:// — it cannot be changed after launch';
    }
    if (firstBuy === null) e.firstBuy = 'A number of HYPE, e.g. 0.01';
    else if (firstBuy > MAX_FIRST_BUY_WEI) e.firstBuy = 'Up to 5 HYPE here: the first buy fills ahead of everyone at the opening price';
    else if (maxFirstBuy !== null && firstBuy > maxFirstBuy) {
      e.firstBuy = `You can put in up to ${fmt(maxFirstBuy, 18, 6)} HYPE: the gas comes out of the same balance`;
    }
    setErrors(e);
    return Object.keys(e).length === 0;
  }

  async function handleLaunch() {
    setError(''); setResult(null); setPredicted(''); setPool(null);
    if (!validate()) return;
    const name = form.name.trim();
    const symbol = form.symbol.trim();
    let coin = null;
    try {
      // 1. The picture, pinned on our own Pinata and linked over https (as on Base: a bare ipfs:// shows nothing on
      //    most sites).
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
      const cid = j.imageMirror || j.imageCid;
      if (!cid) throw new Error('The image was uploaded but could not be read back, and the picture is permanent. Nothing was launched. Try again in a moment.');
      const picture = webImage(cid);

      // 2. The launch: metadata inline, exactly the keys Signal's own site writes. Simulated first; the coin's address
      //    shows before the wallet asks.
      setStep('launching');
      const uri = metadataUri({
        name, symbol, description: form.description.trim(), image: picture,
        website: form.websiteMode === 'custom' ? form.website.trim() : '',
        twitter: form.twitter.trim(), telegram: form.telegram.trim(), creator: account,
      });
      const out = await launchCoin(provider, account, {
        name, symbol, uri, poolFee: form.poolFee, firstBuyWei: firstBuy, openMcapWei: mcap, onPredicted: setPredicted,
      });
      coin = out;
      setResult({ ...out, name, symbol, poolFee: form.poolFee, picture, description: form.description.trim(), estTokens });
    } catch (e) {
      setError(coin ? 'Your coin is live, but ' + explain(e, true) : explain(e, false));
    } finally {
      setStep('');
      refreshWallet();
    }
  }

  function launchAnother() {
    setResult(null); setPredicted(''); setError(''); setPool(null);
    setForm({ ...EMPTY, poolFee: terms ? terms.feeTier : EMPTY.poolFee });
    if (imagePreview) URL.revokeObjectURL(imagePreview);
    setImage(null); setImagePreview('');
  }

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
  const small = (key) => ({ ...inputStyle(key), padding: '10px 12px', fontSize: '14px' });
  const fieldErr = (k) => (errors[k] ? <div style={errorStyle}>{errors[k]}</div> : null);

  const busy = !!step;
  const pinningOff = pin !== null && !pin.pinning;
  const buttonOff = busy || !account || !onRightChain || pinningOff;
  const STEP_LABEL = { pinning: 'PINNING THE IMAGE…', launching: 'CONFIRM THE LAUNCH…' };
  const buttonLabel = !account ? 'CONNECT A WALLET'
    : !onRightChain ? 'SWITCH TO ' + String(wantChain.label).toUpperCase()
    : pinningOff ? 'IMAGE PINNING IS UNAVAILABLE'
    : step ? (STEP_LABEL[step] || 'WORKING…')
    : 'LAUNCH ON SIGNAL';
  const hype = (v, dp = 6) => (v === null || v === undefined ? '—' : `${fmt(v, 18, dp)} HYPE`);
  const tokens = (v) => (v ? fmt(v, 18, 0) : '—');
  const feePct = (f) => `${Number(f) / 10000}%`;

  // ══ DONE ═══════════════════════════════════════════════════════════════════════════════════
  if (result) {
    return (
      <>
        <Navbar />
        <main style={{ maxWidth: '760px', margin: '0 auto', padding: '40px 24px' }}>
          <h1 className="h-display-lg" style={{ marginBottom: '20px' }}>YOUR COIN IS BORN</h1>
          <div style={{ ...card, borderColor: 'var(--accent)', background: 'var(--accent-dim)' }}>
            <div style={{ display: 'grid', gap: '6px', fontSize: '13px', color: 'var(--text-secondary)' }}>
              <div style={{ fontFamily: 'var(--font-display)', fontSize: '26px', color: 'var(--accent)' }}>{result.name} ({result.symbol})</div>
              {result.description ? <div style={{ fontSize: '14px', color: 'var(--text-primary)', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{result.description}</div> : null}
              <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', alignItems: 'center' }}>
                <CopyAddr value={result.token} title="Click to copy the coin address" />
                <a href={signalTokenUrl(result.token)} target="_blank" rel="noreferrer" style={{ ...link, fontWeight: 700 }}>View on Signal ↗</a>
                <a href={c.explorer + '/token/' + result.token} target="_blank" rel="noreferrer" style={link}>Coin on HyperEVMScan ↗</a>
                <a href={c.explorer + '/tx/' + result.hash} target="_blank" rel="noreferrer" style={link}>Launch tx ↗</a>
              </div>
            </div>
            <div style={{ ...hintStyle, fontSize: '13px', marginTop: '14px' }}>
              {pool
                ? <>✅ The pool is open: <a href={c.explorer + '/address/' + pool} target="_blank" rel="noreferrer" style={link}>Project X {feePct(result.poolFee)} pool ↗</a> — the coin trades now.</>
                : <>⏳ Waiting for Signal&apos;s keeper to open the pool on Project X ({feePct(result.poolFee)}), usually within a minute or two. This page watches for it.</>}
            </div>
            {result.firstBuyWei > 0n ? (
              <div style={{ ...hintStyle, fontSize: '13px' }}>
                First buy: {hype(result.firstBuyWei)}, escrowed in the launch and filled at the opening price when the pool opens — about {tokens(result.estTokens)} {result.symbol} ({pct(result.estTokens, SIGNAL.supply)} of the supply), and never fewer than {tokens(result.minOut)}. If it cannot fill, Signal refunds it.
              </div>
            ) : null}
            <div style={{ ...hintStyle, marginTop: '14px' }}>Your share of the pool fee builds up on chain from the first trade. Claim it on the coin&apos;s Signal page.</div>
          </div>
          <button onClick={launchAnother} style={{ background: 'transparent', border: '1px solid var(--accent)', color: 'var(--accent)', padding: '10px 18px', cursor: 'pointer', fontFamily: 'inherit', letterSpacing: '0.06em' }}>
            LAUNCH ANOTHER
          </button>
        </main>
      </>
    );
  }

  // ══ FORM ═══════════════════════════════════════════════════════════════════════════════════
  const rows = [
    { label: 'NAME', value: form.name.trim() || '—' },
    { label: 'TICKER', value: form.symbol.trim() || '—' },
    { label: 'IMAGE', value: image ? '✓' : '—' },
    { label: 'WEBSITE', value: form.websiteMode === 'custom' ? (form.website.trim() || '—') : 'none' },
    { label: 'POOL FEE', tip: 'Every buy and sale in the coin’s Project X pool pays it, fixed at launch. Project X keeps a seventh; Signal’s pad splits the rest 70% to you, 30% to Signal.', value: feePct(form.poolFee) + ' each way' },
    { label: 'FIRST BUY', tip: 'Escrowed in the launch transaction and filled at the opening price when the pool opens, ahead of anyone else — or refunded if it cannot fill.', value: firstBuy && firstBuy > 0n ? hype(firstBuy) : '—' },
    { label: 'YOU GET ABOUT', value: estTokens > 0n ? `${tokens(estTokens)} (${pct(estTokens, SIGNAL.supply)})` : '—' },
    { label: 'OPENING MARKET CAP', tip: terms && terms.live ? 'Read live from Signal (its /api/pad/terms, which reads the chain).' : 'Signal could not be reached, so this is its figure of 2026-10-08.', value: `${fmt(mcap, 18, 2)} HYPE` },
    { label: 'LAUNCH FEE', tip: 'Signal charges none: gas only.', value: 'none' },
    { label: 'GAS (EXPECTED)', tip: 'A Signal launch uses about 1.1-1.4 million gas — a normal HyperEVM block.', value: expectedGasWei === null ? '—' : hype(expectedGasWei, 8) },
    { label: 'YOUR HYPE', value: account && onRightChain ? hype(held, 4) : '—' },
  ];

  return (
    <>
      <Navbar />
      <main style={{ maxWidth: '900px', margin: '0 auto', padding: '40px 24px' }}>
        {STAGING ? (
          <div style={{ border: '1px solid var(--border)', background: 'var(--bg-card)', padding: '10px 14px', marginBottom: '20px', fontSize: '12px', color: 'var(--text-secondary)' }}>
            <strong style={{ color: 'var(--accent)' }}>HYPEREVM MAINNET.</strong> Real funds. Coins launch on{' '}
            <a href={SIGNAL.site} target="_blank" rel="noreferrer" style={link}>Signal</a> —{' '}
            <a href={c.explorer + '/address/' + SIGNAL.pad} target="_blank" rel="noreferrer" style={{ ...link, fontFamily: 'monospace' }}>pad {SIGNAL.pad.slice(0, 6)}…{SIGNAL.pad.slice(-4)}</a>
          </div>
        ) : null}

        <h1 className="h-display-lg" style={{ marginBottom: '8px' }}>LAUNCH A COIN</h1>
        <p style={{ color: 'var(--text-secondary)', marginBottom: '24px', fontSize: '14px' }}>
          Your coin is born on Signal, and its pool opens on Project X about a minute later. You sign one transaction.
        </p>

        <div style={{ marginBottom: '24px' }}><WalletBar wallet={wallet} /></div>

        <div className="grid-form-preview" style={{ gap: '32px' }}>
          <div>
            <div style={fieldStyle}>
              <label style={labelStyle}>NAME<Tooltip>3 to 30 characters. It also names the coin&apos;s game later, and a game name has to fit that range.</Tooltip></label>
              <input type="text" value={form.name} onChange={set('name')} placeholder="e.g. Hyper Crazy" maxLength={30} style={inputStyle('name')} />
              {fieldErr('name')}
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>TICKER</label>
              <input type="text" value={form.symbol} onChange={set('symbol', (v) => v.toUpperCase().replace(/\s/g, ''))} placeholder="e.g. CRAZY" maxLength={10} style={{ ...inputStyle('symbol'), fontFamily: 'monospace' }} />
              {fieldErr('symbol')}
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>IMAGE<Tooltip>Pinned to IPFS and written into the coin. It cannot be changed after launch.</Tooltip></label>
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
              <label style={labelStyle}>DESCRIPTION<Tooltip>Written into the coin on chain, and shown on Signal.</Tooltip></label>
              <textarea value={form.description} onChange={set('description')} rows={3} maxLength={DESCRIPTION_MAX}
                placeholder="What this coin is" style={{ ...inputStyle('description'), resize: 'vertical' }} />
              <div style={hintStyle}>{form.description.length}/{DESCRIPTION_MAX}. Written into the coin, shown on Signal.</div>
              {fieldErr('description')}
            </div>

            <div style={{ ...fieldStyle, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '14px' }}>
              <div>
                <label style={labelStyle}>WEBSITE</label>
                <select value={form.websiteMode} onChange={set('websiteMode')} disabled={busy} style={{ ...small('websiteMode'), cursor: 'pointer' }}>
                  <option value="none">NONE</option>
                  <option value="custom">MY OWN SITE</option>
                </select>
                {form.websiteMode === 'custom' ? (
                  <input type="text" value={form.website} onChange={set('website')} placeholder="https://…" style={{ ...small('website'), marginTop: '8px' }} />
                ) : null}
                <div style={hintStyle}>{form.websiteMode === 'custom' ? 'Your own link, written into the coin permanently.' : 'No website on the coin. The right choice for a test.'}</div>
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
              <label style={labelStyle}>POOL FEE<Tooltip>Fixed at launch. Higher earns you more per trade and costs traders more.</Tooltip></label>
              <div style={{ display: 'flex', gap: '10px' }}>
                {SIGNAL.feeTiers.map((f) => (
                  <button key={f} type="button" disabled={busy} onClick={() => setForm((x) => ({ ...x, poolFee: f }))}
                    style={{ flex: 1, padding: '10px', cursor: busy ? 'not-allowed' : 'pointer', fontFamily: 'inherit', fontSize: '14px',
                      background: form.poolFee === f ? 'var(--accent)' : 'transparent', color: form.poolFee === f ? '#000' : 'var(--text-primary)',
                      border: '1px solid ' + (form.poolFee === f ? 'var(--accent)' : 'var(--border)') }}>
                    {feePct(f)}
                  </button>
                ))}
              </div>
              <div style={hintStyle}>Of every trade&apos;s fee, Project X keeps a seventh and Signal&apos;s pad splits the rest: 70% to you, 30% to Signal.</div>
            </div>

            <div style={fieldStyle}>
              <label style={labelStyle}>FIRST BUY (HYPE, OPTIONAL)<Tooltip>Escrowed in the launch and filled at the opening price when the pool opens, ahead of anyone else. Refunded if it cannot fill.</Tooltip></label>
              <input type="text" inputMode="decimal" value={form.firstBuy} onChange={set('firstBuy')} placeholder="0" style={inputStyle('firstBuy')} />
              {errors.firstBuy ? fieldErr('firstBuy')
                : maxFirstBuy !== null ? <div style={hintStyle}>Up to {hype(maxFirstBuy < MAX_FIRST_BUY_WEI ? maxFirstBuy : MAX_FIRST_BUY_WEI, 4)} after the gas.</div> : null}
            </div>

            <button
              onClick={buttonOff ? undefined : handleLaunch}
              disabled={buttonOff}
              style={{ width: '100%', background: 'var(--accent)', color: '#000', border: 'none', padding: '20px', fontFamily: 'var(--font-display)', fontSize: '26px', letterSpacing: '0.05em', cursor: buttonOff ? 'not-allowed' : 'pointer', opacity: buttonOff ? 0.5 : 1 }}
            >{buttonLabel}</button>
            {!busy && account && onRightChain ? (
              <div style={{ ...hintStyle, textAlign: 'center', marginTop: '10px' }}>One wallet prompt: the launch{firstBuy && firstBuy > 0n ? ', with the first buy in it' : ''}. No Signal account and no big blocks needed.</div>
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
              <div style={{ fontFamily: 'var(--font-display)', fontSize: '12px', color: 'var(--text-primary)', marginBottom: '6px', letterSpacing: '0.05em' }}>THE POOL</div>
              All 1,000,000,000 coins open in one Project X pool against HYPE, locked forever; Signal keeps none. There is no anti-sniper window, so the first buy is the only head start anyone gets — and it is yours.
            </div>
          </div>
        </div>
      </main>
    </>
  );
}
