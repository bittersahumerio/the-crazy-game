'use client';
// ─────────────────────────────────────────────────────────────────────────────────────────────
// /arc/coin/<address> — an Arc coin's page: what it is, and its games.
//
// ⭐ KEYED ON THE COIN, NEVER A GAME ID, like /bnb/coin. This is the link a launch writes into the coin's
//    permanent TOLLY metadata ("THIS COIN'S PAGE"), so it must stay true as games come and go: it lists
//    them and points at the live one.
// ⭐ THE DESCRIPTION LIVES HERE, not on TOLLY: their metadata has no field for it. It comes from our launch
//    record, so a coin launched elsewhere simply has none.
// ─────────────────────────────────────────────────────────────────────────────────────────────
import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import Navbar from '@/components/Navbar';
import { CoinTile, CopyAddr, PHASE_COLOR } from '@/components/bnb/ui';
import { loadGames, tokenInfo, fmt, phaseOf, chainOf } from '@/lib/bnbGame';
import { tollyTokenUrl } from '@/lib/tolly';
import { walletBotLink } from '@/lib/walletBot';

const CHAIN = 'arc';
const card = { background: 'var(--bg-card)', border: '1px solid var(--border)', padding: '20px 24px', marginBottom: '20px' };
const label = { fontSize: '11px', letterSpacing: '0.1em', color: 'var(--text-muted)', display: 'block', marginBottom: '8px' };
const link = { color: 'var(--accent)', textDecoration: 'none' };

export default function ArcCoinPage() {
  const params = useParams();
  const token = String((params && params.address) || '').toLowerCase();
  const c = chainOf(CHAIN);
  const [rec, setRec] = useState(null);
  const [info, setInfo] = useState(null);
  const [games, setGames] = useState(null);
  const valid = /^0x[0-9a-f]{40}$/.test(token);

  useEffect(() => {
    if (!valid) return;
    let live = true;
    fetch('/launchpad/arc/record?token=' + token).then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (live) setRec(j); }).catch(() => {});
    tokenInfo(token, CHAIN).then((i) => { if (live) setInfo(i); }).catch(() => {});
    loadGames(CHAIN)
      .then((gs) => { if (live) setGames(gs.filter((g) => String(g.token.address).toLowerCase() === token)); })
      .catch(() => { if (live) setGames([]); });
    return () => { live = false; };
  }, [token, valid]);

  if (!valid) {
    return (<><Navbar /><main style={{ maxWidth: '760px', margin: '0 auto', padding: '40px 24px' }}>That is not a coin address.</main></>);
  }

  const name = (rec && rec.name) || (info && info.name) || 'Coin';
  const symbol = (rec && rec.symbol) || (info && info.symbol) || '';
  const liveGame = games && games.find((g) => phaseOf(g).key !== 'finished');

  return (
    <>
      <Navbar />
      <main style={{ maxWidth: '760px', margin: '0 auto', padding: '40px 24px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px', marginBottom: '18px', flexWrap: 'wrap' }}>
          <CoinTile chain={CHAIN} gameId={liveGame ? liveGame.id : (games && games[0] ? games[0].id : undefined)} address={token} symbol={symbol || '?'}
            style={{ width: '72px', height: '72px', borderRadius: '14px', overflow: 'hidden', background: 'var(--bg)', border: '1px solid var(--border)',
              display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--accent)', fontFamily: 'var(--font-display)', fontSize: '24px' }} />
          <div>
            <h1 style={{ fontFamily: 'var(--font-display)', fontSize: '36px', margin: 0 }}>{name}</h1>
            <div style={{ color: 'var(--accent)', fontSize: '16px' }}>{symbol ? '$' + symbol : ''}</div>
          </div>
        </div>

        <div style={card}>
          {rec && rec.description ? (
            <p style={{ fontSize: '15px', lineHeight: 1.7, color: 'var(--text-primary)', whiteSpace: 'pre-wrap', margin: '0 0 14px' }}>{rec.description}</p>
          ) : null}
          <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', alignItems: 'center', fontSize: '13px' }}>
            <CopyAddr value={token} title="Click to copy the coin address" />
            <a href={tollyTokenUrl(token)} target="_blank" rel="noreferrer" style={{ ...link, fontWeight: 700 }}>Trade on TOLLY ↗</a>
            {/* ⭐ Our wallet, beside TOLLY: opens this coin's buy and sell screen in the bot. */}
            <a href={walletBotLink(`${CHAIN}_${token}`)} target="_blank" rel="noreferrer" style={{ ...link, fontWeight: 700 }}>Trade in our wallet ↗</a>
            <a href={c.explorer + '/token/' + token} target="_blank" rel="noreferrer" style={link}>Explorer ↗</a>
          </div>
        </div>

        {liveGame ? (
          <div style={{ ...card, borderColor: 'var(--accent)', background: 'var(--accent-dim)' }}>
            <span style={label}>ITS GAME</span>
            <Link href={'/arc/' + liveGame.id} style={{ ...link, fontFamily: 'var(--font-display)', fontSize: '24px' }}>Play game #{liveGame.id} →</Link>
            <div style={{ fontSize: '13px', color: PHASE_COLOR[phaseOf(liveGame).key], marginTop: '6px' }}>
              {phaseOf(liveGame).label} · {phaseOf(liveGame).detail} · pot {fmt(liveGame.poolBalance, liveGame.token.decimals)} {symbol}
            </div>
          </div>
        ) : null}

        <div style={card}>
          <span style={label}>GAMES ON THIS COIN</span>
          {games === null ? <div style={{ color: 'var(--text-muted)', fontSize: '14px' }}>reading the chain…</div>
            : games.length === 0 ? <div style={{ color: 'var(--text-muted)', fontSize: '14px' }}>No games on this coin yet.</div>
            : games.map((g) => {
              const ph = phaseOf(g);
              return (
                <div key={g.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', padding: '10px 0', borderTop: '1px solid var(--border)', fontSize: '14px', flexWrap: 'wrap' }}>
                  <Link href={'/arc/' + g.id} style={link}>Game #{g.id}</Link>
                  <span style={{ color: PHASE_COLOR[ph.key] }}>{ph.label}</span>
                </div>
              );
            })}
        </div>
      </main>
    </>
  );
}
