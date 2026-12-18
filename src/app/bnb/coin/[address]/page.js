'use client';
// ─────────────────────────────────────────────────────────────────────────────────────────────
// /bnb/coin/<address> — a COIN's permanent home.
//
// ⭐ WHY THIS IS KEYED ON THE TOKEN AND NOT A GAME ID. This URL is written into the coin's IPFS
//    metadata at launch, and that metadata is PERMANENT — flap renders it as the coin's website on
//    their own board, which is the free distribution the whole launchpad strategy rests on. A game
//    id would be wrong within hours: a coin is a SERIES of games, not one, and the id is not even
//    known at launch because createGame runs after the coin exists. The token address IS known
//    before the launch, because the CREATE2 address is ground first.
//
// ⚠️ IT MUST NEVER 404 FOR A COIN WE LAUNCHED. A dead link on a coin page is worse than an ugly
//    one: it is permanent, public, and it is the first thing a stranger sees. So every branch
//    below still renders the coin — no game, no games ever, chain unreachable — and the only thing
//    that changes is what sits where the board goes.
//
// ⭐ THE GAME LEADS, exactly as on Solana's /coin/[mint]. A coin page that opens with a price chart
//    is a worse DEX screener; the pot and the clock are what nothing else has, and the coin exists
//    to feed them. So the board is the hero and the coin data sits around it.
//
// ⛔ AND THE BOARD IS THE REAL CARD, NOT A REBUILD. <BnbGameDetail> is the same component
//    /bnb/[gameId] renders, so the pot, the clock, the bet history, the ROI targets and the BET
//    button here are the tested ones and cannot drift. Solana already paid for the alternative:
//    prod ran an inline 60KB copy of its game card until 2026-08-17 while staging used the
//    component, so every fix had to be made twice and staging never tested what prod served.
// ─────────────────────────────────────────────────────────────────────────────────────────────
import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import Navbar from '@/components/Navbar';
import MainnetBanner from '@/components/bnb/MainnetBanner';
import BnbGameDetail from '@/components/bnb/BnbGameDetail';
import { CoinTile, CopyAddr, PHASE_COLOR } from '@/components/bnb/ui';
import BnbBotZone from '@/components/bnb/BotZone';
import { coinMarket } from '@/lib/flap';
import { loadGames, tokenInfo, fmt, shortAddr, countdown, phaseOf, balanceOfToken, symbolOf, publicClient } from '@/lib/bnbGame';

const card = { background: 'var(--bg-card)', border: '1px solid var(--border)', padding: '18px' };
const label = { fontSize: '10px', letterSpacing: '0.08em', color: 'var(--text-muted)', display: 'block', marginBottom: '3px' };
const dim = { fontSize: '12px', color: 'var(--text-muted)', lineHeight: 1.7 };

/** One number and its name. The facts band is four of these and nothing else. */
function Fact({ name, children }) {
  return (
    <div>
      <span style={label}>{name}</span>
      <span style={{ fontFamily: 'var(--font-display)', fontSize: '20px' }}>{children}</span>
    </div>
  );
}

export default function BnbCoinPage() {
  const params = useParams();
  const address = String(params?.address || '');
  const [state, setState] = useState({ loading: true });

  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    const load = async () => {
      try {
        const [games, info] = await Promise.all([
          loadGames().catch(() => []),
          tokenInfo(address).catch(() => null),
        ]);
        if (cancelled) return;
        const mine = games.filter((g) => String(g.token?.address || g.token).toLowerCase() === address.toLowerCase());
        setState({ loading: false, info, games: mine });
      } catch (e) {
        if (!cancelled) setState({ loading: false, error: e.message || String(e), games: [] });
      }
    };
    load();
    // The pot and the clock move. Same 20s as the Solana coin page — a stale board is worse than a
    // slightly late one, and BnbGameDetail refreshes itself independently anyway.
    const t = setInterval(load, 20000);
    return () => { cancelled = true; clearInterval(t); };
  }, [address]);

  // ⛔ WHO THE BOT IS lives in the server-side keystore, so it comes from the launch route, which
  // returns the address and the coin's advertised behaviour and never the key. What it HOLDS is
  // read straight off the chain, because a balance should never be something we cache and restate.
  // ⛔ PRICED FROM THE CURVE, because a flap coin in its curve phase has no DEX pair to read. See
  // lib/flap.js for why the quote is 0.001 BNB and why it has to be simulated rather than read.
  const [market, setMarket] = useState(null);

  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    const read = () => coinMarket(publicClient, address)
      .then((m) => { if (!cancelled) setMarket(m); })
      .catch(() => { /* the page is worth more without a price than not at all */ });
    read();
    const t = setInterval(read, 30000);
    return () => { cancelled = true; clearInterval(t); };
  }, [address]);

  const [bot, setBot] = useState(null);
  const [botHoldings, setBotHoldings] = useState({ fuel: null, ammo: null });

  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    fetch('/launchpad/bnb-bot?token=' + address)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (!cancelled && j && j.address) setBot(j); })
      .catch(() => { /* no bot on this coin is a normal state, not an error */ });
    return () => { cancelled = true; };
  }, [address]);

  useEffect(() => {
    if (!bot?.address || !address) return;
    let cancelled = false;
    const read = async () => {
      try {
        const [fuel, ammo] = await Promise.all([
          publicClient.getBalance({ address: bot.address }),
          balanceOfToken(address, bot.address),
        ]);
        if (!cancelled) setBotHoldings({ fuel: String(fuel), ammo: String(ammo) });
      } catch (_) { /* leave the dashes rather than showing a stale balance */ }
    };
    read();
    const t = setInterval(read, 20000);
    return () => { cancelled = true; clearInterval(t); };
  }, [bot && bot.address, address]);

  const { loading, info, games = [], error } = state;
  const sym = symbolOf(info);
  const dec = info?.decimals ?? 18;

  // Prefer a LIVE game, but fall back to the most recent so a coin whose games have all ended still
  // shows the real board instead of an empty slot — the history is the point of a coin page.
  // loadGames returns newest-first.
  const featured = games.find((g) => g.isActive && !g.jackpotClaimed) || games[0] || null;
  // ⚠️ A price at ~5.7e-9 is unreadable in either fixed or plain exponential form, so it is shown
  // with enough significant figures to actually distinguish two coins, and USD only when the feed
  // was fresh — lib/flap.js returns null rather than a stale number dressed as a current one.
  const usd = (v) => (v == null ? null
    : v >= 1000 ? '$' + Math.round(v).toLocaleString()
    : v >= 1 ? '$' + v.toFixed(2)
    : '$' + v.toPrecision(3));
  const priceLabel = market && market.priceUsd != null ? usd(market.priceUsd)
    : market && market.priceBnb != null ? market.priceBnb.toPrecision(3) + ' BNB'
    : '—';
  const mcapLabel = market && market.mcapUsd != null ? usd(market.mcapUsd)
    : market && market.mcapBnb != null ? market.mcapBnb.toFixed(2) + ' BNB'
    : '—';

  const totalBets = games.reduce((a, g) => a + Number(g.betCount || 0), 0);
  const biggest = games.reduce((a, g) => (BigInt(g.jackpot || 0) > a ? BigInt(g.jackpot) : a), 0n);

  return (
    <>
      <Navbar />
      <main style={{ maxWidth: '1100px', margin: '0 auto', padding: '24px 20px 64px' }}>
        <MainnetBanner />
        <div style={{ fontSize: '11px', letterSpacing: '0.1em', marginBottom: '12px' }}>
          <Link href="/bnb" style={{ color: 'var(--text-muted)', textDecoration: 'none' }}>← all BNB games</Link>
        </div>

        {/* HEADER BAND. Identity on the left, the coin's own numbers on the right — the identity
            strip alone left the whole right half of this row empty. */}
        <div className="coinHeader" style={{
          display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,440px)',
          gap: '16px', alignItems: 'center', marginBottom: '18px',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap' }}>
            <CoinTile address={address} symbol={sym || '?'} style={{
              width: '52px', height: '52px', flex: 'none', borderRadius: '10px', overflow: 'hidden',
              background: 'var(--bg-card)', border: '1px solid var(--border)', display: 'flex',
              alignItems: 'center', justifyContent: 'center',
              fontFamily: 'var(--font-display)', color: 'var(--accent)', fontSize: '18px',
            }} />
            <div style={{ minWidth: 0 }}>
              <h1 style={{ fontSize: '28px', lineHeight: 1.1, margin: 0 }}>
                {info?.name || shortAddr(address)}
                {sym ? <span style={{ color: 'var(--accent)', marginLeft: '10px', fontSize: '0.72em' }}>${sym}</span> : null}
              </h1>
              <div style={{ ...label, marginTop: '4px' }}>
                launchpad coin{' · '}{games.length} game{games.length === 1 ? '' : 's'}
                {/* Informational only: a graduated coin still prices through the same Portal. */}
                {market && market.onCurve != null ? (market.onCurve ? ' · on the curve' : ' · graduated') : ''}
              </div>
              {/* ⭐ Directly under the name, because that is where an address belongs and where
                  someone looks for it. It was previously plain text at the bottom of the bot card,
                  which meant selecting 42 hex characters by hand. */}
              <div style={{ marginTop: '6px' }}>
                <CopyAddr value={address} title="Click to copy the token address" />
              </div>
            </div>
          </div>

          {/* ⭐ TICKER IS GONE from this card. It is already the largest thing on the page, in the
              title beside the coin's name, and a fact repeating the heading is filler. Its slot and
              one more went to the two numbers that were actually missing. */}
          <div style={{ ...card, display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '14px' }}>
            <Fact name="PRICE">{priceLabel}</Fact>
            <Fact name="MARKET CAP">{mcapLabel}</Fact>
            <Fact name="SUPPLY">
              {market && market.supply != null
                ? (market.supply >= 1e9 ? (market.supply / 1e9).toFixed(market.supply % 1e9 ? 2 : 0) + 'B'
                  : market.supply >= 1e6 ? (market.supply / 1e6).toFixed(market.supply % 1e6 ? 2 : 0) + 'M'
                  : market.supply.toLocaleString())
                : '—'}
            </Fact>
            <Fact name="GAMES">{games.length}</Fact>
            <Fact name="BETS PLACED">{totalBets}</Fact>
            <Fact name="BIGGEST POT">{biggest > 0n ? fmt(biggest, dec) : '—'}</Fact>
          </div>
        </div>

        {/* THE BOARD. The same component the game page renders. */}
        {loading ? (
          <div style={{ ...card, textAlign: 'center', color: 'var(--text-muted)', padding: '40px' }}>
            Reading the chain…
          </div>
        ) : featured ? (
          <BnbGameDetail gameId={featured.id} embedded />
        ) : (
          <div style={{ ...card, textAlign: 'center', padding: '28px' }}>
            <div style={{ ...label, marginBottom: '8px' }}>NO GAME YET</div>
            <p style={dim}>
              {error
                ? 'The chain could not be reached just now. This page is the permanent address for the coin, so it is worth another look in a moment.'
                : 'This coin exists but nobody has started a game on it. When one starts it appears here, and this link never goes stale.'}
            </p>
          </div>
        )}

        <div className="coinCols" style={{
          display: 'grid', gridTemplateColumns: 'minmax(0,1.35fr) minmax(0,1fr)',
          gap: '20px', marginTop: '20px', alignItems: 'start',
        }}>
          {/* THE BOT ZONE takes the wide column: where the money comes from and who spends it is
              the story. The games list is navigation, which reads fine as short rows. */}
          <BnbBotZone
            bot={bot}
            fuel={botHoldings.fuel}
            ammo={botHoldings.ammo}
            minBet={featured ? featured.minBet : null}
            symbol={sym}
            decimals={dec}
            token={address}
          />

          {/* GAMES ON THIS COIN */}
          <div style={card}>
            <div style={{ ...label, marginBottom: '10px' }}>GAMES ON THIS COIN</div>
            {games.length === 0 ? (
              <p style={dim}>None yet.</p>
            ) : (
              <div style={{ display: 'grid', gap: '2px' }}>
                {games.map((g) => {
                  const ph = phaseOf(g, g.now);
                  const isFeatured = featured && g.id === featured.id;
                  return (
                    <Link key={g.id} href={'/bnb/' + g.id} style={{
                      display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '10px',
                      padding: '9px 10px', textDecoration: 'none', color: 'inherit',
                      background: isFeatured ? 'var(--bg)' : 'transparent',
                      border: '1px solid ' + (isFeatured ? 'var(--border)' : 'transparent'),
                    }}>
                      <span style={{ fontFamily: 'var(--font-display)', fontSize: '15px' }}>#{g.id}</span>
                      <span style={{ flex: 1, fontSize: '11px', color: PHASE_COLOR[ph.key] || 'var(--text-muted)' }}>
                        {ph.key === 'running' ? countdown(Number(g.timerEnd) - g.now) : ph.label}
                      </span>
                      <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
                        {fmt(g.jackpot, dec)} {sym}
                      </span>
                      <span style={{ ...label, marginBottom: 0 }}>{String(g.betCount)} bets</span>
                    </Link>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </main>

      <style jsx>{`
        @media (max-width: 900px) { .coinCols { grid-template-columns: 1fr !important; } }
        /* Below this the two halves of the header band fight for room; stack them instead. */
        @media (max-width: 860px) { .coinHeader { grid-template-columns: 1fr !important; } }
      `}</style>
    </>
  );
}
