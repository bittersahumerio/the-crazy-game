'use client';
// ─────────────────────────────────────────────────────────────────────────────────────────────
// THE BOT ZONE — the engine, and the part nobody can copy.
//
// ⭐ MODELLED ON Solana's components/coin/BotZone.js, whose header states the argument: the
//    creator-rewards card and the bot card "said the same thing twice: one explained where the
//    money comes from, the other introduced who spends it. They are one story, so they are one
//    card." The BNB coin page had the story and none of the numbers.
//
// ⚠️ THE COPY IS DERIVED, NEVER ASSERTED. Solana's card carries this warning because its first
//    version claimed the bot "never out-spends you" and that nobody withdraws the fees — and BOTH
//    are false under one of the three settings. So every sentence below is chosen by the coin's
//    actual mode and policy, never written as a general truth about "the bot".
//
// ⛔ AND IT SHOWS A DASH FOR ANYTHING IT DOES NOT KNOW. A bot card that invents a number is worse
//    than one that admits the launch predates the record.
// ─────────────────────────────────────────────────────────────────────────────────────────────
import { CopyAddr } from '@/components/bnb/ui';
import { fmt } from '@/lib/bnbGame';

// May it bet while it is ALREADY LEADING? In every mode it bets when somebody else leads — that is
// the whole engine. Only the self-outbid branch differs between them.
const MODE_COPY = {
  never: 'It never bets while it is ahead, so it can be out-waited, never out-spent.',
  stall: 'While it is ahead it holds, and bets again only when the clock is nearly out.',
  asap: 'It keeps betting even while ahead, to grow the pot faster.',
};
const MODE_LABEL = { never: 'holds while ahead', stall: 'holds, extends near the buzzer', asap: 'always betting' };

// The fees always become bets. What happens to the WINNINGS from those bets is the host's choice.
const WINNINGS_COPY = {
  burn: 'When those bets win, the profit is burned. The host’s deposit comes back first, the rest is destroyed.',
  pay_host: 'When those bets win, the profit goes to the host’s wallet.',
  reinvest: 'When those bets win, the profit stays with the bot as more betting fuel, so it keeps playing longer.',
};
const POLICY_LABEL = { burn: 'burns its winnings', pay_host: 'pays the host', reinvest: 'keeps them as fuel' };

const card = { background: 'var(--bg-card)', border: '1px solid var(--border)', padding: '18px' };
const label = { fontSize: '10px', letterSpacing: '0.08em', color: 'var(--text-muted)', display: 'block', marginBottom: '3px' };
const dim = { fontSize: '12px', color: 'var(--text-muted)', lineHeight: 1.7 };

function Stat({ name, value, note }) {
  return (
    <div>
      <span style={label}>{name}</span>
      <div style={{ fontFamily: 'var(--font-display)', fontSize: '19px', lineHeight: 1.2 }}>{value}</div>
      {note ? <div style={{ fontSize: '10px', color: 'var(--text-muted)', marginTop: '2px' }}>{note}</div> : null}
    </div>
  );
}

/**
 * @param bot     { address, bot, winningsPolicy } from /launchpad/bnb-bot, or null
 * @param fuel    native wei the bot holds, or null while loading
 * @param ammo    token base units the bot holds, or null
 * @param minBet  the current game's minimum bet, for turning ammo into a number of bets
 */
export default function BnbBotZone({ bot, fuel, ammo, minBet, symbol, decimals = 18, token }) {
  const mode = bot && MODE_COPY[bot.bot] ? bot.bot : null;
  const policy = bot && WINNINGS_COPY[bot.winningsPolicy] ? bot.winningsPolicy : null;

  // ⚠️ Guarded: minBet is 0 for a coin with no game yet, and dividing by it would render Infinity
  // where a number belongs.
  const bets = (ammo != null && minBet && BigInt(minBet) > 0n)
    ? Number(BigInt(ammo) / BigInt(minBet)) : null;

  return (
    <div style={card}>
      <div style={{ ...label, marginBottom: '10px' }}>THE BOT</div>

      <p style={dim}>
        Every buy and sell of {symbol ? '$' + symbol : 'this coin'} pays a tax straight to this
        coin’s own bot, which is what funds it to play. Nobody claims it and nobody tops it up:
        trading the coin is what keeps a game alive, and a game is what makes the coin worth trading.
      </p>

      {/* ⭐ Both sentences are chosen by what this coin actually set, never stated in general. */}
      {mode ? <p style={{ ...dim, marginTop: '10px' }}>{MODE_COPY[mode]}</p> : null}
      {policy ? <p style={{ ...dim, marginTop: '10px' }}>{WINNINGS_COPY[policy]}</p> : null}

      <div style={{
        display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))',
        gap: '14px', marginTop: '16px', paddingTop: '14px', borderTop: '1px solid var(--border)',
      }}>
        <Stat name="FUEL"
              value={fuel == null ? '—' : (Number(fuel) / 1e18).toFixed(5) + ' BNB'}
              note="pays for gas" />
        <Stat name="AMMUNITION"
              value={ammo == null ? '—' : fmt(ammo, decimals)}
              note={bets == null ? (symbol ? '$' + symbol : '') : bets + (bets === 1 ? ' bet in hand' : ' bets in hand')} />
        <Stat name="CHARACTER" value={mode ? MODE_LABEL[mode] : '—'} />
        <Stat name="WINNINGS" value={policy ? POLICY_LABEL[policy] : '—'} />
      </div>

      <div style={{ marginTop: '14px', display: 'flex', gap: '14px', alignItems: 'center', flexWrap: 'wrap' }}>
        {bot?.address ? (
          <span>
            <span style={label}>BOT WALLET</span>
            <CopyAddr value={bot.address} title="Click to copy the bot's address" />
          </span>
        ) : null}
        <span style={{ ...dim, marginLeft: 'auto' }}>
          <a href={'https://bscscan.com/token/' + token} target="_blank" rel="noopener noreferrer"
             style={{ color: 'var(--accent)' }}>BscScan ↗</a>
          {'  ·  '}
          <a href={'https://flap.sh/token/' + token} target="_blank" rel="noopener noreferrer"
             style={{ color: 'var(--accent)' }}>flap.sh ↗</a>
        </span>
      </div>

      <p style={{ ...dim, marginTop: '12px' }}>
        The bot plays like any other bettor. It has no special rights, it wins nothing the contract
        would not pay anyone else in its position, and it can run out of fuel.
      </p>
    </div>
  );
}
