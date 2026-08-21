'use client';

// THE MACBET ZONE — the engine, and the part nobody can copy.
//
// Replaces the old CREATOR REWARDS + bot cards, which said the same thing twice: one explained where
// the money comes from, the other introduced who spends it. They are one story, so they are one card.
//
// The four numbers answer the only questions worth asking about a house bot: what has it earned, what
// did it buy with that, how often has it played, and what is left. Anything the bot has NOT actually
// done shows a dash — see the note on `bought` below.

import { label, mono, fmtSol, fmtAmount, shortAddr } from './ui';

const POLICY_COPY = {
  burn: 'burns its winnings above the host’s deposit',
  pay_host: 'pays its winnings to the host',
  reinvest: 'keeps its winnings as betting fuel',
};

// ⚠️ THE COPY BELOW IS DERIVED, NEVER ASSERTED. The first version of this card said the fees go into
// the pot and "nobody withdraws them", and that the bot "never out-spends you" — but BOTH depend on
// how the coin was launched, and one of the three settings makes each of those sentences false.
//
// The fees always become bets. What happens to the WINNINGS from those bets is the host's choice:
const WINNINGS_COPY = {
  burn:     (n) => `When those bets win, the profit is burned — the host’s deposit comes back first, the rest is destroyed.`,
  pay_host: (n) => `When those bets win, the profit goes to the host’s wallet.`,
  reinvest: (n) => `When those bets win, the profit stays with ${n} as more betting fuel, so it keeps playing longer.`,
};

// And `outbidMode` governs exactly ONE thing: may it bet while it is ALREADY LEADING? In every mode
// it bets when somebody else leads — that is the whole engine. Only the self-outbid branch differs.
const MODE_COPY = {
  never: () => 'It never bets while it is ahead, so it can be out-waited — never out-spent.',
  stall: () => 'While it is ahead it holds, and bets again only when the clock is nearly out.',
  asap:  () => 'It keeps betting even while ahead, to grow the pot faster.',
};
const MODE_LABEL = {
  never: 'holds while ahead',
  stall: 'holds while ahead, extends near the buzzer',
  asap:  'keeps betting even while ahead',
};

function Stat({ name, value, hint }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ ...label }}>{name}</div>
      <div style={{
        ...mono, fontFamily: 'var(--font-display)', fontSize: '22px',
        lineHeight: 1.15, letterSpacing: '0.02em',
        color: value === '—' ? 'var(--text-muted)' : 'var(--text-primary)',
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      }} title={hint || undefined}>
        {value}
      </div>
    </div>
  );
}

export default function BotZone({ coin, bot, symbol, decimals }) {
  // A tokenless game has neither; nothing honest to say, so say nothing.
  if (!coin && !bot) return null;

  // Falls back to the launchpad's default character, not to a hardcoded favourite.
  // ⛔ NO HARDCODED FALLBACK. This was `|| 'Betty'`, so any coin whose bot could not be resolved
  // announced itself as a BETTY ZONE — observed live on a MacBet coin. A default that is another
  // real bot's name does not degrade, it LIES, and it lies most confidently exactly when the data
  // is missing. If there is no bot, this section has nothing to say.
  if (!bot || !bot.name) return null;
  const name = bot.name;
  const s = (bot && bot.stats) || {};
  const unclaimed = coin && coin.creatorRewards ? coin.creatorRewards.unclaimedLamports : null;
  // Both of these are the HOST'S choice at launch, so every sentence below is written from them
  // rather than hardcoded. Defaults match the agent's own defaults, not wishful copy.
  const policy = (bot && bot.winningsPolicy) || 'burn';
  const mode = (bot && bot.outbidMode) || 'stall';
  // Lifetime = what the bot has already taken out of the vault + what has accrued since it last did.
  const claimed = s.rewardsClaimedLamports != null ? s.rewardsClaimedLamports : null;
  const totalRewards = claimed == null ? null
    : (BigInt(claimed) + BigInt(unclaimed || 0)).toString();

  // Compact: these run to millions of tokens and the card is a sidebar, not a spreadsheet.
  const tok = (raw) => (raw == null || decimals == null) ? '—' : fmtAmount(raw, decimals, 0);

  const steps = ['Trades', 'Creator fees', name + ' buys', 'The pot'];

  return (
    <div style={{
      background: 'var(--bg-card)', border: '1px solid var(--accent-dim)',
      borderRadius: '8px', padding: '20px',
    }}>
      <div style={{ display: 'flex', gap: '12px', alignItems: 'center', marginBottom: '16px' }}>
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
        <div style={{ minWidth: 0 }}>
          <h2 style={{ fontSize: '18px', lineHeight: 1.1 }}>{name.toUpperCase()} ZONE</h2>
          <div style={{ ...label, marginTop: '2px' }}>
            {bot ? 'this coin’s house player' : 'no house player on this coin'}
          </div>
        </div>
      </div>

      <div style={{
        display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
        gap: '14px 18px',
        paddingBottom: '16px', borderBottom: '1px solid var(--border)',
      }}>
        {/* TOTAL, not the vault balance. The bot auto-claims quickly, so "waiting" is permanently a
            few thousandths of a SOL — a number that says nothing about what the coin has actually
            produced. Total = everything the bot has collected (from its ledger) plus whatever has
            accrued since. Falls back to the waiting figure, relabelled, when there is no ledger —
            better an honestly narrower number than a total that is quietly only the leftovers. */}
        {claimed != null ? (
          <Stat name="Creator rewards" value={fmtSol(totalRewards, 4) + ' SOL'}
                hint={fmtSol(claimed, 4) + ' SOL collected so far · ' + fmtSol(unclaimed || '0', 4) + ' SOL waiting'} />
        ) : (
          <Stat name="Rewards waiting" value={unclaimed == null ? '—' : fmtSol(unclaimed, 4) + ' SOL'}
                hint="Sitting in the creator vault, not yet collected. The lifetime total starts being recorded from this bot's first claim." />
        )}
        {/* Deliberately a dash until the agent records its purchases. reserves + bets would look like
            an answer and be wrong the first time the bot wins tokens back. */}
        <Stat name={(symbol || 'Token') + ' bought'}
              value={tok(s.tokensBought)}
              hint={s.tokensBought == null ? 'Recorded from the first armed run onward' : undefined} />
        <Stat name="Bets made" value={s.betCount == null ? '—' : String(s.betCount)} />
        <Stat name={(symbol || 'Token') + ' reserves'} value={tok(s.tokenReserves)} />
      </div>

      <p style={{ fontSize: '13.5px', color: 'var(--text-secondary)', lineHeight: 1.5, marginTop: '14px' }}>
        Every trade on this coin pays creator fees. {name} collects them and bets them into the pot.
        {' '}{(WINNINGS_COPY[policy] || WINNINGS_COPY.burn)(name)}
      </p>

      {bot ? (
        <p style={{ fontSize: '13.5px', color: 'var(--text-secondary)', lineHeight: 1.5, marginTop: '8px' }}>
          <strong style={{ color: 'var(--text-primary)' }}>It bets whenever somebody else is
          leading</strong> — that is what turns the fees into pot.{' '}
          {(MODE_COPY[mode] || MODE_COPY.stall)()}
        </p>
      ) : null}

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

      {bot ? (
        <div style={{ marginTop: '14px', paddingTop: '12px', borderTop: '1px solid var(--border)', display: 'grid', gap: '8px' }}>
          {/* EVERY COIN GETS ITS OWN BOT, so this address belongs to this coin and nothing else —
              which is exactly what makes it checkable. Linking it out is the cheapest transparency on
              the page: every claim, buy and bet it has ever made is public, and nobody has to take our
              word for the numbers above. */}
          <div>
            <span style={label}>Wallet </span>
            <a href={'https://solscan.io/account/' + bot.pubkey} target="_blank" rel="noopener noreferrer"
               style={{ ...mono, fontSize: '13px', color: 'var(--accent)', textDecoration: 'none' }}
               title="Every claim, buy and bet this bot has made, on chain">
              {shortAddr(bot.pubkey, 6)} ↗
            </a>
          </div>
          <div>
            <span style={label}>When it wins </span>
            <span style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>
              {POLICY_COPY[policy] || policy}
            </span>
          </div>
          <div>
            <span style={label}>Betting style </span>
            <span style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>
              {MODE_LABEL[mode] || mode}
            </span>
          </div>
          <div style={{ fontSize: '12px', color: 'var(--text-muted)', lineHeight: 1.5 }}>
            This coin has its own {name} — check the wallet and every figure above is verifiable.
          </div>
        </div>
      ) : null}
    </div>
  );
}
