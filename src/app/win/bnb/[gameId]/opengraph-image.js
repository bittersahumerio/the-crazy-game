// The Twitter/OG card for a BNB win. Same design as the Solana one — this is one brand, and a
// share that looked different per chain would read as a different product.
import { ImageResponse } from 'next/og';
import { fetchRates, contractOf } from '@/lib/usdServer';
import { gameRate, usdOf } from '@/lib/usdMath';

const API_URL = process.env.NEXT_PUBLIC_API_URL || '';

export const runtime = 'nodejs';
export const alt = 'Win on The Crazy Game';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

function fmtWin(baseUnits, data) {
  const dec = Number.isInteger(data && data.decimals) ? data.decimals : 18;
  const v = Number(baseUnits) / Math.pow(10, dec);
  const dp = v >= 1000 ? 2 : v >= 1 ? 3 : 4;
  return v.toLocaleString('en-US', { maximumFractionDigits: dp }) + ' ' + ((data && data.symbol) || '');
}

const shortAddr = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '');

async function fetchWin(gameId) {
  try {
    const r = await fetch(API_URL + '/api/bnb/wins/' + gameId, { cache: 'no-store' });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) { return null; }
}

/** What the pot was worth when the game ended, or null (a coin with no price): then only the coins are shown. */
async function potUsd(data) {
  const rate = gameRate(await fetchRates(), { chain: 'bsc', token: '', id: data.game_id, contract: await contractOf('bsc'), over: true, end: 0 });
  return usdOf(rate, data.jackpot_amount, data.decimals);
}

export default async function Image({ params }) {
  const p = await params;
  const data = await fetchWin(p.gameId);

  if (!data) {
    return new ImageResponse(
      (
        <div style={{
          width: '100%', height: '100%',
          background: '#0a0a0a',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          color: '#00ff88', fontSize: 84, letterSpacing: 8,
          border: '8px solid #00ff88',
        }}>
          THE CRAZY GAME
        </div>
      ),
      { ...size }
    );
  }

  const amount = fmtWin(data.jackpot_amount, data);
  const inUsd = await potUsd(data);
  const pnl = Number(data.pnl_percent).toLocaleString('en-US', { maximumFractionDigits: 1 });
  // No @username: BNB has no profiles, so the winner is their address. Better an honest address
  // than a fabricated handle.
  // The card was already full: with a dollar line in it, everything else moves closer together.
  const gap = (normal, tight) => (inUsd ? tight : normal);
  const winnerLabel = data.winner_wallet ? shortAddr(data.winner_wallet) + ' WON' : 'WINNER';
  // A launchpad ticker can be long, and 140px of it would run off a 1200px card.
  const amountSize = amount.length > 18 ? 84 : amount.length > 13 ? 108 : 140;

  return new ImageResponse(
    (
      <div style={{
        width: '100%', height: '100%',
        background: '#0a0a0a',
        display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
        padding: gap(60, 40), lineHeight: gap('normal', 1.1),
        position: 'relative',
        boxShadow: '0 0 80px rgba(0,255,136,0.25) inset',
      }}>
        <div style={{
          position: 'absolute', top: 24, left: 24, right: 24, bottom: 24,
          border: '4px solid #00ff88',
          display: 'flex',
        }} />

        <div style={{ fontSize: 36, color: '#00ff88', letterSpacing: 8, marginBottom: gap(28, 18), fontWeight: 700, display: 'flex' }}>
          THE CRAZY GAME
        </div>

        <div style={{ fontSize: 26, color: '#888', letterSpacing: 4, marginBottom: gap(24, 8), display: 'flex' }}>
          {winnerLabel}
        </div>

        <div style={{
          fontSize: amountSize, color: '#00ff88', lineHeight: 1.1, fontWeight: 800,
          letterSpacing: -4, marginBottom: gap(60, 0), display: 'flex',
        }}>
          {amount}
        </div>
        {inUsd ? <div style={{ fontSize: 44, color: '#fff', letterSpacing: 2, marginBottom: 22, display: 'flex' }}>{inUsd}</div> : null}

        <div style={{ fontSize: 48, color: '#fff', letterSpacing: 4, marginBottom: gap(56, 28), fontWeight: 700, display: 'flex' }}>
          {pnl}% PNL
        </div>

        <div style={{ fontSize: 22, color: '#888', marginBottom: gap(10, 4), display: 'flex', letterSpacing: 4 }}>ON</div>
        <div style={{ fontSize: 38, color: '#fff', letterSpacing: 2, fontWeight: 700, marginBottom: gap(50, 24), display: 'flex' }}>
          {data.game_name}
        </div>

        <div style={{ fontSize: 22, color: '#666', letterSpacing: 2, display: 'flex' }}>
          thecrazygame.fun
        </div>
      </div>
    ),
    { ...size }
  );
}
