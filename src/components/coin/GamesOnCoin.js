'use client';

// A coin can host MANY games over its life — that is what makes this a coin page rather than a game
// page, and it is why a game's name has to be unique per host (the game PDA is seeded by host+name).

import Link from 'next/link';
import { label, mono, fmtAmount } from './ui';

export default function GamesOnCoin({ games, symbol, featuredId, decimals }) {
  if (!games || games.length === 0) {
    return (
      <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: '8px', padding: '20px' }}>
        <h2 style={{ fontSize: '18px', marginBottom: '10px' }}>GAMES</h2>
        <div style={{ fontSize: '14px', color: 'var(--text-secondary)' }}>
          No game has been played on this coin yet.
        </div>
      </div>
    );
  }

  return (
    <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: '8px', padding: '20px' }}>
      <h2 style={{ fontSize: '18px', marginBottom: '10px' }}>
        GAMES ON {symbol} <span style={{ ...label, color: 'var(--text-muted)' }}>({games.length})</span>
      </h2>

      <div>
        {games.map((g, i) => {
          const live = g.isActive && !g.jackpotClaimed;
          return (
            <Link key={g.id} href={'/games/' + g.id} style={{
              display: 'flex', alignItems: 'center', gap: '12px', padding: '12px 0',
              borderTop: i === 0 ? 'none' : '1px solid var(--border)',
              textDecoration: 'none', color: 'inherit',
            }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{
                  fontSize: '14px',
                  color: g.id === featuredId ? 'var(--accent)' : 'var(--text-primary)',
                  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                }}>
                  {(g.name || '').trim() || 'Untitled'}
                  <span style={{ ...label, color: 'var(--text-muted)', marginLeft: '8px' }}>#{g.gameNumber}</span>
                </div>
                <div style={{ ...mono, fontSize: '12px', color: 'var(--text-muted)', marginTop: '2px' }}>
                  pot {fmtAmount(g.pot, decimals)} {symbol}
                </div>
              </div>
              <span style={{
                ...label, flex: 'none', padding: '2px 8px', borderRadius: '4px',
                background: live ? 'var(--status-open-bg)' : 'var(--status-mute-bg)',
                color: live ? 'var(--status-open-fg)' : 'var(--status-mute-fg)',
              }}>
                {live ? 'Live' : 'Ended'}
              </span>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
