'use client';

// THE HERO. The argument this page makes: the game leads, not a price chart. Open with a chart and
// you are a worse DEX screener; the pot and the clock are the thing nothing else has.
// Renders the featured live game, or an honest empty state when there isn't one.

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { label, mono, fmtAmount, shortAddr, fmtClock } from './ui';

export default function GameBoard({ game, symbol, decimals }) {
  const [left, setLeft] = useState(game ? game.secondsLeft : null);

  useEffect(() => {
    if (!game || game.secondsLeft == null) return;
    setLeft(game.secondsLeft);
    const t = setInterval(() => setLeft((s) => (s == null ? s : s - 1)), 1000);
    return () => clearInterval(t);
  }, [game]);

  if (!game) {
    return (
      <div style={{
        background: 'var(--bg-card)', border: '1px dashed var(--border)',
        borderRadius: '8px', padding: '32px 20px', textAlign: 'center',
      }}>
        <div style={{ ...label, marginBottom: '8px' }}>No game running</div>
        <div style={{ color: 'var(--text-secondary)', fontSize: '14px' }}>
          This coin has no live game right now. Past games are listed below.
        </div>
      </div>
    );
  }

  const expired = left != null && left <= 0;
  // State encoded in form, not only in the number: the last ten minutes turn red.
  const urgent = left != null && left > 0 && left < 600;

  return (
    <div style={{
      background: 'var(--bg-card)',
      border: '1px solid ' + (urgent ? 'var(--accent-red)' : 'var(--border)'),
      borderRadius: '8px', padding: '24px',
    }}>
      <div className="coinBoardGrid" style={{
        display: 'grid', gridTemplateColumns: 'minmax(0,1.2fr) minmax(0,1fr)',
        gap: '24px', alignItems: 'end',
      }}>
        <div>
          <div style={label}>In the pot</div>
          <div style={{
            ...mono, fontFamily: 'var(--font-display)', fontSize: 'clamp(38px, 7vw, 58px)',
            lineHeight: 1, color: 'var(--accent)', letterSpacing: '0.02em',
          }}>
            {fmtAmount(game.pot, decimals)}
            <span style={{ fontSize: '0.38em', color: 'var(--text-secondary)', marginLeft: '0.4em' }}>
              {symbol}
            </span>
          </div>
        </div>

        <div className="coinBoardClock" style={{ textAlign: 'right' }}>
          <div style={{ ...label }}>{expired ? 'Timer ended' : 'Time left'}</div>
          <div style={{
            ...mono, fontFamily: 'var(--font-display)', fontSize: 'clamp(32px, 6vw, 50px)',
            lineHeight: 1, letterSpacing: '0.02em',
            color: urgent ? 'var(--accent-red)' : 'var(--text-primary)',
          }}>
            {expired ? 'ENDED' : fmtClock(left)}
          </div>
        </div>
      </div>

      <div style={{
        marginTop: '20px', paddingTop: '16px', borderTop: '1px solid var(--border)',
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        gap: '12px', flexWrap: 'wrap',
      }}>
        <div style={{ fontSize: '14px', color: 'var(--text-secondary)' }}>
          Leading now — <span style={{ ...mono, color: 'var(--text-primary)' }}>{shortAddr(game.lastBettor)}</span>
        </div>
        <Link href={'/games/' + game.id} style={{
          fontSize: '13px', color: 'var(--accent)', textDecoration: 'none',
          border: '1px solid var(--accent)', borderRadius: '4px', padding: '6px 14px',
        }}>
          Open the game →
        </Link>
      </div>
    </div>
  );
}
