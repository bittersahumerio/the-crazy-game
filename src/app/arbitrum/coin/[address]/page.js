'use client';
// ─────────────────────────────────────────────────────────────────────────────────────────────
// /arbitrum/coin/<address> — an Arbitrum coin's page: what it is, its games, and for a coin on OUR LAUNCHPAD
// (TcgLaunchpad, lib/tcgLaunchpad.js, 2026-11-26) the place to BUY AND SELL it. /base/coin copied 2026-11-25.
//
// ⭐ KEYED ON THE COIN, NEVER A GAME ID, as on Arc and BSC, so it stays true as games come and go.
// ⭐ IT ALSO TAKES A LAUNCH ID. "THIS COIN'S PAGE" is written into a coin's metadata before its address exists, so the
//    link carries our launch id and this page sends it on to the coin once the launch has landed
//    (/launchpad/arbitrum/record).
// ⭐ THE CURVE IS THE MARKET: a coin launched here has no pool and no DexScreener chart (no graduation in v1), so the
//    trade box below is where it trades, and every number in it is the launchpad's own quote. A coin from elsewhere
//    (the one Clanker test, FUTURE) keeps its chart and our wallet's link instead.
// ⭐ ITS OWN CHART (components/bnb/CurveChart): market cap over time from the launchpad's Trade events, and every trade.
// ⭐ THE DESCRIPTION: ours from the record first, which holds exactly what was launched; else what the coin carries.
// ─────────────────────────────────────────────────────────────────────────────────────────────
import { useEffect, useState, useCallback } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { formatUnits } from 'viem';
import Navbar from '@/components/Navbar';
import WalletBar from '@/components/bnb/WalletBar';
import CurveChart from '@/components/bnb/CurveChart';
import { CoinTile, CopyAddr, PHASE_COLOR } from '@/components/bnb/ui';
import { useEvmWallet } from '@/lib/evmWallet';
import { loadGames, loadEarlierGamesFor, tokenInfo, fmt, phaseOf, chainOf, clientFor, balanceOfToken } from '@/lib/bnbGame';
import { chartUrl, parseEth } from '@/lib/clanker';
import { walletBotLink } from '@/lib/walletBot';
import {
  coinInfo, curveOf, quoteBuy, quoteSell, buyCoin, sellCoin, terms, marketOf, tradeOf, errorNameOf, SUPPLY,
} from '@/lib/tcgLaunchpad';

const CHAIN = 'arbitrum';
const card = { background: 'var(--bg-card)', border: '1px solid var(--border)', padding: '20px 24px', marginBottom: '20px' };
const label = { fontSize: '11px', letterSpacing: '0.1em', color: 'var(--text-muted)', display: 'block', marginBottom: '8px' };
const hint = { fontSize: '12px', color: 'var(--text-muted)', marginTop: '6px', lineHeight: 1.6 };
const link = { color: 'var(--accent)', textDecoration: 'none' };
const statRow = { display: 'flex', justifyContent: 'space-between', gap: '12px', padding: '9px 0', borderTop: '1px solid var(--border)', fontSize: '13px' };
const statKey = { fontSize: '11px', letterSpacing: '0.08em', color: 'var(--text-muted)' };
const chip = {
  background: 'transparent', border: '1px solid var(--border)', color: 'var(--text-secondary)', padding: '5px 10px',
  fontSize: '12px', cursor: 'pointer', fontFamily: 'inherit',
};
// The terms as deployed (2026-11-26), until the contract's own reads land.
const TERMS_DEPLOYED = {
  vEth: 1_500_000_000_000_000_000n, vTok: 1_073_000_000n * 10n ** 18n, cap: 10n ** 18n, creatorFeeBps: 100, platformFeeBps: 50,
};
// Kept back from a buy for its gas: a buy is ~45k gas and a sale ~23k at Arbitrum's ~0.02 gwei, so this is many of either.
const GAS_KEEP_WEI = 20_000_000_000_000n;
const BUY_PRESETS = ['0.001', '0.005', '0.01'];
// Below this the curve's ETH is rounding left by trades that came back out (1 wei after the first test), shown as 0.
const DUST_WEI = 10n ** 12n;
const SAFE_URL = /^https?:\/\/[^\s"'<>]+$/i;

function explainTrade(e) {
  const raw = String((e && (e.shortMessage || e.message)) || e || '');
  const m = raw.toLowerCase();
  if (m.includes('user rejected') || m.includes('user denied') || m.includes('rejected the request')) return 'Cancelled in your wallet.';
  if (m.includes('insufficient funds')) return 'Not enough ETH for this and its gas.';
  // ⚠️ viem's shortMessage never names the contract's error: errorNameOf digs it out.
  const said = {
    CapReached: 'That buy would take the curve past its cap. Buy less.',
    Slippage: 'The price moved past the 3% limit before your trade landed. Nothing changed hands; try again.',
    ZeroAmount: 'That amount is too small to trade.',
    SoldOut: 'The curve does not have that many coins left.',
    UnknownToken: 'This coin is not on our launchpad.',
  }[errorNameOf(e)];
  return said || raw || 'The trade failed.';
}

function CurveStats({ curve, lp, symbol }) {
  const mk = marketOf(curve);
  const held = BigInt(curve.realEth);
  const cap = BigInt(lp.cap);
  const full = held >= cap;
  const pctFull = cap > 0n ? Math.min(100, Number((held * 10000n) / cap) / 100) : 0;
  return (
    <div style={card}>
      <span style={label}>THE CURVE</span>
      <div style={{ height: '8px', background: 'var(--bg)', border: '1px solid var(--border)', marginBottom: '6px' }}
        role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pctFull} aria-label="How full the curve is">
        <div style={{ width: pctFull + '%', height: '100%', background: 'var(--accent)' }} />
      </div>
      <div style={{ ...hint, marginTop: 0, marginBottom: '10px' }}>
        {full ? 'The curve is full: it takes no more buys. Sales still work.'
          : `${held < DUST_WEI ? '0' : fmt(held, 18, 6)} of ${fmt(cap, 18, 4)} ETH in the curve (${pctFull.toFixed(1)}%).`}
      </div>
      <div style={statRow}><span style={statKey}>PRICE</span><span style={{ fontVariantNumeric: 'tabular-nums' }}>{fmt(mk.perMillionWei, 18, 8)} ETH per 1M {symbol}</span></div>
      <div style={statRow}><span style={statKey}>MARKET CAP</span><span style={{ fontVariantNumeric: 'tabular-nums' }}>{fmt(mk.mcapWei, 18, 4)} ETH</span></div>
      <div style={statRow}><span style={statKey}>STILL ON THE CURVE</span><span style={{ fontVariantNumeric: 'tabular-nums' }}>{(Number((BigInt(curve.realToken) * 10000n) / SUPPLY) / 100).toFixed(2)}% of the supply</span></div>
      <div style={hint}>Every buy raises the price and every sale lowers it. There is no move to a DEX yet: the curve is this coin&apos;s market, and it always buys back.</div>
    </div>
  );
}

function TradeBox({ token, symbol, curve, lp, onTraded }) {
  const wallet = useEvmWallet(CHAIN);
  const { provider, account, onChain } = wallet;
  const [side, setSide] = useState('buy');
  const [amount, setAmount] = useState('');
  const [quote, setQuote] = useState(null);         // { out, fee, allowed } for the amount typed
  const [ethBal, setEthBal] = useState(null);
  const [coinBal, setCoinBal] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');

  const refresh = useCallback(async () => {
    if (!account || !onChain) { setEthBal(null); setCoinBal(null); return; }
    try {
      const [e, t] = await Promise.all([clientFor(CHAIN).getBalance({ address: account }), balanceOfToken(token, account, CHAIN)]);
      setEthBal(BigInt(e)); setCoinBal(BigInt(t));
    } catch (_) { /* the box shows dashes */ }
  }, [account, onChain, token]);
  useEffect(() => { refresh(); }, [refresh]);

  // ETH and the coin both have 18 decimals, so one parser reads either side.
  const wei = parseEth(amount);
  useEffect(() => {
    setQuote(null);
    if (!wei || wei <= 0n) return undefined;
    let live = true;
    const t = setTimeout(async () => {
      try {
        if (side === 'buy') {
          const q = await quoteBuy(token, wei);
          if (live) setQuote({ out: q.tokensOut, fee: q.creatorFee + q.platformFee, allowed: q.allowed });
        } else {
          const q = await quoteSell(token, wei);
          if (live) setQuote({ out: q.ethOut, fee: q.creatorFee + q.platformFee, allowed: q.ethOut > 0n });
        }
      } catch (_) { if (live) setQuote(null); }
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [side, wei, token, curve]);

  // The room left before the cap is NET of fees, so the most ETH a buy can pay in is a little more.
  const feeBps = BigInt(lp.creatorFeeBps + lp.platformFeeBps);
  const room = BigInt(lp.cap) > BigInt(curve.realEth) ? BigInt(lp.cap) - BigInt(curve.realEth) : 0n;
  const roomGross = (room * 10_000n) / (10_000n - feeBps);
  let problem = '';
  if (amount.trim() && wei === null) problem = side === 'buy' ? 'A number of ETH, e.g. 0.005' : `A number of ${symbol}`;
  else if (wei && side === 'buy' && ethBal !== null && wei + GAS_KEEP_WEI > ethBal) problem = `You hold ${fmt(ethBal, 18, 6)} ETH, and a little has to stay for gas.`;
  else if (wei && side === 'sell' && coinBal !== null && wei > coinBal) problem = `You hold ${fmt(coinBal, 18, 2)} ${symbol}.`;
  else if (wei && side === 'buy' && quote && !quote.allowed) {
    problem = room > 0n ? `That passes the curve’s ${fmt(BigInt(lp.cap), 18, 4)} ETH cap: at most about ${fmt(roomGross, 18, 6)} ETH can still go in.`
      : 'The curve is full: it takes no more buys. Sales still work.';
  }

  async function trade() {
    setErr(''); setNote(''); setBusy(true);
    try {
      if (side === 'buy') {
        const { receipt } = await buyCoin(provider, account, token, wei);
        const t = tradeOf(receipt);
        setNote(t ? `Bought ${fmt(t.tokens, 18, 2)} ${symbol} for ${fmt(t.eth, 18, 6)} ETH.` : 'Bought.');
      } else {
        const { receipt } = await sellCoin(provider, account, token, wei);
        const t = tradeOf(receipt);
        setNote(t ? `Sold ${fmt(t.tokens, 18, 2)} ${symbol} for ${fmt(t.eth, 18, 6)} ETH.` : 'Sold.');
      }
      setAmount('');
    } catch (e) {
      setErr(explainTrade(e));
    } finally {
      setBusy(false); refresh(); if (onTraded) onTraded();
    }
  }

  const ready = !!account && onChain;
  const off = busy || !ready || !wei || wei <= 0n || !!problem || !quote;
  const pick = (s) => () => { setSide(s); setAmount(''); setErr(''); setNote(''); };
  const tab = (s) => ({
    flex: 1, padding: '10px', border: 'none', cursor: 'pointer', fontFamily: 'var(--font-display)', fontSize: '18px', letterSpacing: '0.05em',
    background: side === s ? (s === 'buy' ? 'var(--accent)' : 'var(--accent-red)') : 'transparent',
    color: side === s ? '#000' : 'var(--text-secondary)',
  });
  return (
    <div style={{ ...card, borderColor: 'var(--accent)' }}>
      <span style={label}>BUY AND SELL</span>
      <div style={{ marginBottom: '16px' }}><WalletBar wallet={wallet} /></div>
      <div role="tablist" aria-label="Buy or sell" style={{ display: 'flex', border: '1px solid var(--border)', marginBottom: '16px' }}>
        <button role="tab" aria-selected={side === 'buy'} onClick={pick('buy')} disabled={busy} style={tab('buy')}>BUY</button>
        <button role="tab" aria-selected={side === 'sell'} onClick={pick('sell')} disabled={busy} style={tab('sell')}>SELL</button>
      </div>
      <label htmlFor="trade-amount" style={label}>{side === 'buy' ? 'YOU PAY (ETH)' : `YOU SELL (${symbol})`}</label>
      <input id="trade-amount" type="text" inputMode="decimal" autoComplete="off" value={amount} placeholder="0.0" disabled={busy}
        onChange={(e) => { setAmount(e.target.value); setErr(''); setNote(''); }}
        style={{ width: '100%', background: 'var(--bg)', border: `1px solid ${problem ? 'var(--accent-red)' : 'var(--border)'}`, color: 'var(--text-primary)',
          padding: '12px 16px', fontSize: '18px', fontFamily: 'var(--font-body)', outline: 'none', fontVariantNumeric: 'tabular-nums' }} />
      <div style={{ display: 'flex', gap: '8px', marginTop: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
        {side === 'buy'
          ? BUY_PRESETS.map((p) => <button key={p} onClick={() => setAmount(p)} disabled={busy} style={chip}>{p} ETH</button>)
          : [25, 50, 100].map((p) => (
            <button key={p} disabled={busy || !coinBal} style={{ ...chip, opacity: coinBal ? 1 : 0.5 }}
              onClick={() => setAmount(formatUnits(p === 100 ? coinBal : (coinBal * BigInt(p)) / 100n, 18))}>
              {p === 100 ? 'ALL' : p + '%'}
            </button>
          ))}
        <span style={{ ...hint, marginTop: 0, marginLeft: 'auto' }}>
          You hold {side === 'buy' ? (ethBal === null ? '—' : fmt(ethBal, 18, 6) + ' ETH') : (coinBal === null ? '—' : fmt(coinBal, 18, 2) + ' ' + symbol)}
        </span>
      </div>
      {problem ? <div style={{ fontSize: '12px', color: 'var(--accent-red)', marginTop: '8px' }}>{problem}</div> : null}

      <div style={{ marginTop: '14px' }}>
        <div style={statRow}>
          <span style={statKey}>YOU GET</span>
          <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 700 }}>
            {quote ? (side === 'buy' ? `${fmt(quote.out, 18, 2)} ${symbol}` : `${fmt(quote.out, 18, 6)} ETH`) : '—'}
          </span>
        </div>
        <div style={statRow}>
          <span style={statKey}>FEES, INCLUDED</span>
          <span style={{ fontVariantNumeric: 'tabular-nums' }}>{quote ? `${fmt(quote.fee, 18, 6)} ETH` : '—'}</span>
        </div>
        <div style={hint}>
          {lp.creatorFeeBps / 100}% to the coin&apos;s creator or its bot and {lp.platformFeeBps / 100}% to The Crazy Game, on every
          trade. If others trade first and the price moves more than 3% against you, the trade is refused and nothing changes hands.
        </div>
      </div>

      <button onClick={off ? undefined : trade} disabled={off}
        style={{ width: '100%', marginTop: '16px', background: side === 'buy' ? 'var(--accent)' : 'var(--accent-red)', color: '#000', border: 'none',
          padding: '16px', fontFamily: 'var(--font-display)', fontSize: '22px', letterSpacing: '0.05em', cursor: off ? 'not-allowed' : 'pointer', opacity: off ? 0.5 : 1 }}>
        {busy ? 'CONFIRM IN YOUR WALLET…' : !account ? 'CONNECT A WALLET ABOVE' : !onChain ? 'SWITCH TO ARBITRUM ABOVE'
          : side === 'buy' ? `BUY ${symbol}` : `SELL ${symbol}`}
      </button>
      {note ? <div role="status" style={{ marginTop: '12px', fontSize: '13px', color: 'var(--accent)' }}>{note}</div> : null}
      {err ? <div role="alert" style={{ marginTop: '12px', fontSize: '13px', color: 'var(--accent-red)', lineHeight: 1.5 }}>{err}</div> : null}
    </div>
  );
}

export default function ArbitrumCoinPage() {
  const params = useParams();
  const router = useRouter();
  const key = String((params && params.address) || '').toLowerCase();
  const isAddress = /^0x[0-9a-f]{40}$/.test(key);
  const isLaunchId = /^[0-9a-f]{12}$/.test(key);
  const token = isAddress ? key : '';
  const c = chainOf(CHAIN);
  const [rec, setRec] = useState(null);
  const [pending, setPending] = useState(false);   // a launch id whose coin does not exist yet
  const [info, setInfo] = useState(null);
  const [onChain, setOnChain] = useState(null);    // what the coin itself carries (TcgToken image/metadata/creator)
  const [curve, setCurve] = useState(undefined);   // undefined = reading, null = not a coin on our launchpad
  const [lp, setLp] = useState(TERMS_DEPLOYED);
  const [chartKey, setChartKey] = useState(0);     // bumped after a trade here, so the chart reads it at once
  const [games, setGames] = useState(null);
  // ⭐ Its games on the chain's EARLIER contracts (contract history, 2026-10-16): the chain read above sees only the
  //    current one, so these come from the ledger and follow the current games, each marked with its contract.
  const [older, setOlder] = useState([]);

  // A launch id: find its coin and go there.
  useEffect(() => {
    if (!isLaunchId) return undefined;
    let live = true;
    fetch('/launchpad/arbitrum/record?id=' + key).then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!live) return;
        if (j && j.token) router.replace('/arbitrum/coin/' + j.token);
        else setPending(true);
      }).catch(() => { if (live) setPending(true); });
    return () => { live = false; };
  }, [key, isLaunchId, router]);

  // The curve moves with every trade: read now, after a trade here, and every 20 s. A failed read keeps the last one.
  const refreshCurve = useCallback(() => {
    if (!isAddress) return;
    curveOf(token).then(setCurve).catch(() => {});
  }, [token, isAddress]);
  useEffect(() => {
    refreshCurve();
    const t = setInterval(refreshCurve, 20000);
    return () => clearInterval(t);
  }, [refreshCurve]);
  useEffect(() => { terms().then(setLp).catch(() => {}); }, []);

  useEffect(() => {
    if (!isAddress) return undefined;
    let live = true;
    fetch('/launchpad/arbitrum/record?token=' + token).then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (live) setRec(j); }).catch(() => {});
    tokenInfo(token, CHAIN).then((i) => { if (live) setInfo(i); }).catch(() => {});
    coinInfo(token).then((i) => { if (live) setOnChain(i); }).catch(() => {});
    loadGames(CHAIN)
      .then((gs) => { if (live) setGames(gs.filter((g) => String(g.token.address).toLowerCase() === token)); })
      .catch(() => { if (live) setGames([]); });
    loadEarlierGamesFor(CHAIN, token).then((gs) => { if (live) setOlder(gs); });
    return () => { live = false; };
  }, [token, isAddress]);

  if (isLaunchId) {
    return (
      <>
        <Navbar />
        <main style={{ maxWidth: '760px', margin: '0 auto', padding: '40px 24px', color: 'var(--text-secondary)' }}>
          {pending ? 'This coin’s launch has not landed yet. Check back in a minute.' : 'Finding the coin…'}
        </main>
      </>
    );
  }
  if (!isAddress) {
    return (<><Navbar /><main style={{ maxWidth: '760px', margin: '0 auto', padding: '40px 24px' }}>That is not a coin address.</main></>);
  }

  const ours = !!curve;
  const name = (rec && rec.name) || (info && info.name) || 'Coin';
  const symbol = (rec && rec.symbol) || (info && info.symbol) || '';
  const description = (rec && rec.description) || (onChain && onChain.description) || '';
  // Links the coin carries: shown only as plain http(s) links, whoever wrote them.
  const socials = onChain ? Object.entries(onChain.socials).filter(([, u]) => u && SAFE_URL.test(u)) : [];
  const liveGame = games && games.find((g) => phaseOf(g).key !== 'finished');
  // The tile's picture: the live game's, else the newest game's, on whichever contract that was.
  const tileGame = liveGame || (games && (games[0] || older[0]));

  return (
    <>
      <Navbar />
      <main style={{ maxWidth: '760px', margin: '0 auto', padding: '40px 24px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px', marginBottom: '18px', flexWrap: 'wrap' }}>
          <CoinTile chain={CHAIN} gameId={tileGame ? tileGame.id : undefined} v={tileGame ? tileGame.v || null : null} address={token} symbol={symbol || '?'}
            style={{ width: '72px', height: '72px', borderRadius: '14px', overflow: 'hidden', background: 'var(--bg)', border: '1px solid var(--border)',
              display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--accent)', fontFamily: 'var(--font-display)', fontSize: '24px' }} />
          <div>
            <h1 style={{ fontFamily: 'var(--font-display)', fontSize: '36px', margin: 0 }}>{name}</h1>
            <div style={{ color: 'var(--accent)', fontSize: '16px' }}>{symbol ? '$' + symbol : ''}</div>
          </div>
        </div>

        <div style={card}>
          {description ? (
            <p style={{ fontSize: '15px', lineHeight: 1.7, color: 'var(--text-primary)', whiteSpace: 'pre-wrap', margin: '0 0 14px' }}>{description}</p>
          ) : null}
          <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', alignItems: 'center', fontSize: '13px' }}>
            <CopyAddr value={token} title="Click to copy the coin address" />
            {ours ? null : (
              <>
                <a href={chartUrl(token, CHAIN)} target="_blank" rel="noreferrer" style={{ ...link, fontWeight: 700 }}>Chart ↗</a>
                {/* ⭐ Our wallet, beside the chart: opens this coin's buy and sell screen in the bot. Not for a curve coin:
                    the wallet does not trade on our launchpad yet. */}
                <a href={walletBotLink(`${CHAIN}_${token}`)} target="_blank" rel="noreferrer" style={{ ...link, fontWeight: 700 }}>Trade in our wallet ↗</a>
              </>
            )}
            <a href={c.explorer + '/token/' + token} target="_blank" rel="noreferrer" style={link}>Explorer ↗</a>
            {ours ? <Link href={'/launch/arbitrum/fees/' + token} style={link}>Trading fees →</Link> : null}
            {socials.map(([k, u]) => (
              <a key={k} href={u} target="_blank" rel="noreferrer nofollow" style={link}>
                {k === 'twitter' ? 'X' : k === 'telegram' ? 'Telegram' : 'Website'} ↗
              </a>
            ))}
          </div>
        </div>

        {liveGame ? (
          <div style={{ ...card, borderColor: 'var(--accent)', background: 'var(--accent-dim)' }}>
            <span style={label}>ITS GAME</span>
            <Link href={'/arbitrum/' + liveGame.id} style={{ ...link, fontFamily: 'var(--font-display)', fontSize: '24px' }}>Play game #{liveGame.id} →</Link>
            <div style={{ fontSize: '13px', color: PHASE_COLOR[phaseOf(liveGame).key], marginTop: '6px' }}>
              {phaseOf(liveGame).label} · {phaseOf(liveGame).detail} · pot {fmt(liveGame.poolBalance, liveGame.token.decimals)} {symbol}
            </div>
          </div>
        ) : null}

        {ours ? (
          <CurveChart token={token} symbol={symbol || 'COIN'} lp={lp} refreshKey={chartKey} explorer={c.explorer} />
        ) : null}

        {ours ? (
          <div className="grid-form-preview" style={{ gap: '20px', alignItems: 'start' }}>
            <TradeBox token={token} symbol={symbol || 'COIN'} curve={curve} lp={lp} onTraded={() => { refreshCurve(); setChartKey((k) => k + 1); }} />
            <CurveStats curve={curve} lp={lp} symbol={symbol || 'COIN'} />
          </div>
        ) : curve === undefined ? (
          <div style={{ ...card, color: 'var(--text-muted)', fontSize: '14px' }}>Reading the launchpad…</div>
        ) : null}

        <div style={card}>
          <span style={label}>GAMES ON THIS COIN</span>
          {games === null ? <div style={{ color: 'var(--text-muted)', fontSize: '14px' }}>reading the chain…</div>
            : games.length + older.length === 0 ? <div style={{ color: 'var(--text-muted)', fontSize: '14px' }}>No games on this coin yet.</div>
            : games.concat(older).map((g) => {
              const ph = phaseOf(g);
              return (
                <div key={(g.v ? 'v' + g.v + ':' : '') + g.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', padding: '10px 0', borderTop: '1px solid var(--border)', fontSize: '14px', flexWrap: 'wrap' }}>
                  <span style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    <Link href={'/arbitrum/' + (g.v ? 'v' + g.v + '/' : '') + g.id} style={link}>Game #{g.id}</Link>
                    {g.v ? (
                      <span title={'Played on ' + c.label + "'s earlier contract v" + g.v + ', before the game was redeployed'}
                        style={{ fontSize: '9px', color: 'var(--text-muted)', border: '1px solid var(--border)', padding: '1px 5px', letterSpacing: '0.08em', whiteSpace: 'nowrap' }}>
                        V{g.v} CONTRACT
                      </span>
                    ) : null}
                  </span>
                  <span style={{ color: PHASE_COLOR[ph.key] }}>{ph.label}</span>
                </div>
              );
            })}
        </div>
      </main>
    </>
  );
}
