'use client';

// [2026-07-27] /coin/[mint] — the launchpad coin page.
//
// DELIBERATELY SEPARATE from /games/[gameId]: there will always be tokenless games (SOL, USDC) with
// no coin, no chart, no creator rewards and no bot, and a coin page would be mostly empty for them.
// The two share the game concept, not the page.
//
// Layout argument: the GAME leads. A coin page that opens with a price chart is a worse DEX
// screener; the pot and the clock are what nothing else has, and the coin exists to feed them.
// So the board is the hero and the coin data sits in the sidebar.
//
// Every section is its own component in components/coin/ — this page is expected to be revised many
// times before launch, and a revision should be a reorder rather than a rewrite.

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Navbar from '@/components/Navbar';
// The real /games/[gameId] card now carries the game half of this page, so the purpose-built GameBoard
// hero is no longer mounted. ⚠️ components/coin/GameBoard.js IS DELIBERATELY KEPT ON DISK, unused — the
// final layout may still turn out to be a mix of the two, and restoring it is uncommenting two lines.
// import GameBoard from '@/components/coin/GameBoard';
import GameDetail from '@/components/game/GameDetail';
import CoinFacts from '@/components/coin/CoinFacts';
// CreatorRewards + BotCard merged into MacBetZone — they told one story in two cards. Both originals
// are kept on disk, unmounted, in case the split turns out to be the better shape after all.
import BotZone from '@/components/coin/BotZone';
import GamesOnCoin from '@/components/coin/GamesOnCoin';
import { label, shortAddr } from '@/components/coin/ui';
import { SUPPORTED_TOKENS } from '@/lib/program';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export default function CoinPage() {
  const { mint } = useParams();
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);

  useEffect(() => {
    if (!mint) return;
    let cancelled = false;
    const load = async () => {
      try {
        const r = await fetch(`${API_URL}/api/coin/${mint}`);
        const j = await r.json();
        if (cancelled) return;
        if (!r.ok) { setErr(j.error || 'could not load this coin'); return; }
        setData(j);
        setErr(null);
      } catch (e) {
        if (!cancelled) setErr('could not reach the server');
      }
    };
    load();
    // The pot and the clock move; refresh rather than showing a stale board.
    const t = setInterval(load, 20000);
    return () => { cancelled = true; clearInterval(t); };
  }, [mint]);

  // Prefer a LIVE game, but fall back to the most recent one so a coin whose games have all ended
  // still shows the real card instead of an empty slot — the history is the point of a coin page.
  // The API orders active-first then newest-first, so games[0] is the right fallback.
  const gamesOnCoin = (data && data.games) || [];
  const featured = gamesOnCoin.find((g) => g.isActive && !g.jackpotClaimed) || gamesOnCoin[0] || null;
  // Symbols are only known for the curated tokens; a launchpad coin's ticker lives in its pump.fun
  // metadata, which is a separate fetch and not worth blocking the page on. Show it when we have it,
  // omit it cleanly when we don't — never render a placeholder ticker that could be mistaken for real.
  const token = (data && data.token) || {};
  // Prefer the token's own ticker; fall back to a curated symbol for SOL/USDC, then to nothing —
  // never a placeholder that could be mistaken for a real ticker.
  const known = data ? SUPPORTED_TOKENS.find((t) => t.mint && t.mint.toBase58 && t.mint.toBase58() === data.mint) : null;
  const ticker = token.symbol || (known ? known.symbol : '');

  return (
    <>
      <Navbar />
      <main style={{ maxWidth: '1100px', margin: '0 auto', padding: '24px 20px 64px' }}>
        {err ? (
          <div style={{
            background: 'var(--bg-card)', border: '1px solid var(--accent-red)',
            borderRadius: '8px', padding: '20px', color: 'var(--text-secondary)',
          }}>
            {err}
          </div>
        ) : !data ? (
          <div style={{ ...label, padding: '40px 0', textAlign: 'center' }}>Loading…</div>
        ) : (
          <>
            {/* HEADER BAND. The identity strip alone left the whole right half of this row empty, so the
                coin's numbers now sit there. They use the COMPACT variant on purpose: the band is short
                and wide, and the tall card would have left a hole beneath the identity strip. */}
            <div className="coinHeader" style={{
              display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,440px)',
              gap: '16px', alignItems: 'center', marginBottom: '18px',
            }}>
            {/* identity strip — a coin is recognised by its picture and ticker, not its mint */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap' }}>
              {token.image ? (
                // pump.fun pins the image to IPFS, so it loads without any pump.fun API access.
                // eslint-disable-next-line @next/next/no-img-element
                <img src={token.image} alt="" width={52} height={52} style={{
                  width: '52px', height: '52px', flex: 'none', borderRadius: '10px',
                  objectFit: 'cover', border: '1px solid var(--border)', background: 'var(--bg-card)',
                }} />
              ) : (
                <div style={{
                  width: '52px', height: '52px', flex: 'none', borderRadius: '10px',
                  background: 'var(--bg-card)', border: '1px solid var(--border)',
                  display: 'grid', placeItems: 'center',
                  fontFamily: 'var(--font-display)', color: 'var(--accent)', fontSize: '18px',
                }}>
                  {(token.symbol || mint).slice(0, 3).toUpperCase()}
                </div>
              )}
              <div style={{ minWidth: 0 }}>
                <h1 style={{ fontSize: '28px', lineHeight: 1.1 }}>
                  {token.name || shortAddr(mint, 6)}
                  {token.symbol ? (
                    <span style={{ color: 'var(--accent)', marginLeft: '10px', fontSize: '0.72em' }}>
                      ${token.symbol}
                    </span>
                  ) : null}
                </h1>
                <div style={{ ...label, marginTop: '3px' }}>
                  {data.bot ? 'launchpad coin' : data.coin ? 'pump.fun coin' : 'token game'}
                  {' · '}{data.games.length} game{data.games.length === 1 ? '' : 's'}
                  {data.hiddenTestGames ? ' · ' + data.hiddenTestGames + ' test hidden' : ''}
                </div>
              </div>
            </div>

              <CoinFacts coin={data.coin} mint={data.mint} compact />
            </div>

            {/* THE REAL CARD, not a rebuild. This is the same component /games/[gameId] renders, so the
                pot, the clock, the bet history, "MY BETS", the ROI targets and the BET button are the
                tested ones and can never drift from the game page. It replaces BOTH the old GameBoard
                hero and the "YOUR POSITION" placeholder — the card already answers where you stand.
                Full width, because it lays itself out in two columns internally. */}
            {featured ? (
              <GameDetail gameId={featured.id} embedded />
            ) : (
              <div style={{
                background: 'var(--bg-card)', border: '1px solid var(--border)',
                borderRadius: '8px', padding: '28px', textAlign: 'center',
                color: 'var(--text-secondary)', fontSize: '14px',
              }}>
                No live game on this coin right now.
              </div>
            )}

            <div className="coinCols" style={{
              display: 'grid', gridTemplateColumns: 'minmax(0,1.35fr) minmax(0,1fr)',
              gap: '20px', marginTop: '20px', alignItems: 'start',
            }}>
              {/* Swapped: the bot zone takes the WIDE column and the games list the narrow one.
                  The zone is the story — where the money comes from and who spends it — while the
                  games list is navigation, which reads fine as a stack of short rows.
                  CoinFacts moved up into the header band; see the note there. */}
              <div style={{ display: 'grid', gap: '20px' }}>
                <BotZone coin={data.coin} bot={data.bot} symbol={ticker} decimals={data.decimals} />
              </div>

              <div style={{ display: 'grid', gap: '20px' }}>
                <GamesOnCoin games={data.games} symbol={ticker} featuredId={featured && featured.id} decimals={data.decimals} />
              </div>
            </div>
          </>
        )}
      </main>

      <style jsx>{`
        @media (max-width: 900px) {
          .coinCols { grid-template-columns: 1fr !important; }
        }
        /* Below this the two halves of the header band fight for room; stack them instead. */
        @media (max-width: 860px) {
          .coinHeader { grid-template-columns: 1fr !important; }
        }
        /* the board's two halves stack, and the clock stops being right-aligned */
        @media (max-width: 720px) {
          :global(.coinBoardGrid) { grid-template-columns: 1fr !important; align-items: start !important; }
          :global(.coinBoardClock) { text-align: left !important; }
        }
      `}</style>
    </>
  );
}
