'use client';

// THE ENGINE. Trading pays creator fees, the bot collects them, they go into the pot. That chain is
// the part nobody else can copy, so it is stated as a chain rather than left to be inferred.
// Loudest card on the page after the board.

import { label, mono, fmtSol } from './ui';

export default function CreatorRewards({ coin, botName }) {
  if (!coin) return null;
  const unclaimed = coin.creatorRewards ? coin.creatorRewards.unclaimedLamports : null;
  const steps = ['Trades', 'Creator fees', botName + ' buys', 'The pot'];

  return (
    <div style={{
      background: 'var(--bg-card)', border: '1px solid var(--accent-dim)',
      borderRadius: '8px', padding: '20px',
    }}>
      <h2 style={{ fontSize: '18px', marginBottom: '12px' }}>CREATOR REWARDS</h2>

      <div style={{
        ...mono, fontFamily: 'var(--font-display)', fontSize: '32px',
        color: 'var(--accent)', lineHeight: 1.1, letterSpacing: '0.02em',
      }}>
        {fmtSol(unclaimed, 6)}
        <span style={{ fontSize: '0.45em', color: 'var(--text-secondary)', marginLeft: '0.35em' }}>SOL</span>
      </div>
      <div style={{ ...label, marginTop: '4px' }}>waiting to be collected</div>

      <p style={{ fontSize: '13.5px', color: 'var(--text-secondary)', lineHeight: 1.5, marginTop: '12px' }}>
        Every trade on this coin pays creator fees. {botName} collects them and bets them back into
        the pot — nobody withdraws them.
      </p>

      <div style={{
        ...label, marginTop: '14px', paddingTop: '12px', borderTop: '1px solid var(--border)',
        display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap',
      }}>
        {steps.map((step, i) => (
          <span key={step} style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ color: 'var(--text-secondary)' }}>{step}</span>
            {i < steps.length - 1 ? <span style={{ color: 'var(--accent)' }}>→</span> : null}
          </span>
        ))}
      </div>
    </div>
  );
}
