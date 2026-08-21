'use client';

// MacBet (or Betty). The bot is a character, not "the bot" — and the first thing a player wonders on
// seeing a house bot is whether it is rigged against them, so its constraint is stated plainly.

import { label, mono, shortAddr } from './ui';

const POLICY_COPY = {
  burn: 'burns its winnings above the host’s deposit',
  pay_host: 'pays its winnings to the host',
  reinvest: 'keeps its winnings as betting fuel',
};

export default function BotCard({ bot }) {
  if (!bot) return null;

  return (
    <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: '8px', padding: '20px' }}>
      <h2 style={{ fontSize: '18px', marginBottom: '14px' }}>{bot.name.toUpperCase()}</h2>

      <div style={{ display: 'flex', gap: '12px', alignItems: 'center', marginBottom: '14px' }}>
        <div style={{
          width: '38px', height: '38px', flex: 'none', borderRadius: '8px',
          background: 'var(--accent-dim)', border: '1px solid var(--accent)',
          display: 'grid', placeItems: 'center',
        }}>
          <svg width="18" height="18" viewBox="0 0 12 12" aria-hidden="true" style={{ color: 'var(--accent)' }}>
            <rect x="1.5" y="3" width="9" height="7" rx="2" fill="none" stroke="currentColor" strokeWidth="1.2" />
            <circle cx="4.4" cy="6.5" r="1" fill="currentColor" />
            <circle cx="7.6" cy="6.5" r="1" fill="currentColor" />
            <path d="M6 3V1" stroke="currentColor" strokeWidth="1.2" />
          </svg>
        </div>
        <div>
          <div style={{ fontSize: '15px', color: 'var(--text-primary)' }}>{bot.name}</div>
          <div style={{ fontSize: '12.5px', color: 'var(--text-muted)' }}>This coin&rsquo;s house player</div>
        </div>
      </div>

      <div style={{ fontSize: '13.5px', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
        Only bets when someone else is leading — <strong style={{ color: 'var(--text-primary)' }}>it
        takes the lead back, it never out-spends you.</strong>
      </div>

      <div style={{ marginTop: '14px', paddingTop: '12px', borderTop: '1px solid var(--border)', display: 'grid', gap: '8px' }}>
        <div>
          <span style={label}>Wallet </span>
          <span style={{ ...mono, fontSize: '13px', color: 'var(--text-secondary)' }}>{shortAddr(bot.pubkey, 6)}</span>
        </div>
        <div>
          <span style={label}>When it wins </span>
          <span style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>
            {POLICY_COPY[bot.winningsPolicy] || bot.winningsPolicy}
          </span>
        </div>
      </div>
    </div>
  );
}
