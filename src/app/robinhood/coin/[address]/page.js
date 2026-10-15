'use client';
// ─────────────────────────────────────────────────────────────────────────────────────────────
// /robinhood/coin/<address> — a Robinhood coin's page: what it is, and its games. /arc/coin/<address> is the source.
//
// ⭐ KEYED ON THE COIN, NEVER A GAME ID, as on Arc and BSC, so it stays true as games come and go.
// ⭐ IT ALSO TAKES A LAUNCH ID. "THIS COIN'S PAGE" is written into a pons coin before its address exists (a pons coin's
//    address depends on its metadata), so the link carries our launch id and this page sends it on to the coin
//    once the launch has landed (/launchpad/robinhood/record).
// ⭐ THE DESCRIPTION: pons stores one on chain, so a coin launched elsewhere shows its own; ours comes from the record
//    first, which holds exactly what was launched.
// ─────────────────────────────────────────────────────────────────────────────────────────────
import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import Navbar from '@/components/Navbar';
import { CoinTile, CopyAddr, PHASE_COLOR } from '@/components/bnb/ui';
import { loadGames, loadEarlierGamesFor, tokenInfo, fmt, phaseOf, chainOf } from '@/lib/bnbGame';
import { ponsTokenUrl, coinInfo } from '@/lib/pons';
import { walletBotLink } from '@/lib/walletBot';

const CHAIN = 'robinhood';
const card = { background: 'var(--bg-card)', border: '1px solid var(--border)', padding: '20px 24px', marginBottom: '20px' };
const label = { fontSize: '11px', letterSpacing: '0.1em', color: 'var(--text-muted)', display: 'block', marginBottom: '8px' };
const link = { color: 'var(--accent)', textDecoration: 'none' };

export default function RobinhoodCoinPage() {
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
  const [onChain, setOnChain] = useState(null);    // what the coin itself says (pons getTokenInfo)
  const [games, setGames] = useState(null);
  // ⭐ Its games on the chain's EARLIER contracts (contract history, 2026-10-16): the chain read above sees only the
  //    current one, so these come from the ledger and follow the current games, each marked with its contract.
  const [older, setOlder] = useState([]);

  // A launch id: find its coin and go there.
  useEffect(() => {
    if (!isLaunchId) return;
    let live = true;
    fetch('/launchpad/robinhood/record?id=' + key).then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!live) return;
        if (j && j.token) router.replace('/robinhood/coin/' + j.token);
        else setPending(true);
      }).catch(() => { if (live) setPending(true); });
    return () => { live = false; };
  }, [key, isLaunchId, router]);

  useEffect(() => {
    if (!isAddress) return;
    let live = true;
    fetch('/launchpad/robinhood/record?token=' + token).then((r) => (r.ok ? r.json() : null))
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

  const name = (rec && rec.name) || (info && info.name) || 'Coin';
  const symbol = (rec && rec.symbol) || (info && info.symbol) || '';
  const description = (rec && rec.description) || (onChain && onChain.description) || '';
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
            <a href={ponsTokenUrl(token)} target="_blank" rel="noreferrer" style={{ ...link, fontWeight: 700 }}>Trade on pons ↗</a>
            {/* ⭐ Our wallet, beside pons: opens this coin's buy and sell screen in the bot (ledger chain 'robinhood'). */}
            <a href={walletBotLink(`${CHAIN}_${token}`)} target="_blank" rel="noreferrer" style={{ ...link, fontWeight: 700 }}>Trade in our wallet ↗</a>
            <a href={c.explorer + '/token/' + token} target="_blank" rel="noreferrer" style={link}>Explorer ↗</a>
          </div>
        </div>

        {liveGame ? (
          <div style={{ ...card, borderColor: 'var(--accent)', background: 'var(--accent-dim)' }}>
            <span style={label}>ITS GAME</span>
            <Link href={'/robinhood/' + liveGame.id} style={{ ...link, fontFamily: 'var(--font-display)', fontSize: '24px' }}>Play game #{liveGame.id} →</Link>
            <div style={{ fontSize: '13px', color: PHASE_COLOR[phaseOf(liveGame).key], marginTop: '6px' }}>
              {phaseOf(liveGame).label} · {phaseOf(liveGame).detail} · pot {fmt(liveGame.poolBalance, liveGame.token.decimals)} {symbol}
            </div>
          </div>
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
                    <Link href={'/robinhood/' + (g.v ? 'v' + g.v + '/' : '') + g.id} style={link}>Game #{g.id}</Link>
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
