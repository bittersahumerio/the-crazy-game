// [2026-09-04] /wallet — v3. Structured as PLAY and TRADE, mirroring the bot's own top-level split.
//
// ⛔ HISTORY, SO THE MISTAKES ARE NOT REMADE:
//   v1 led with a "BEFORE YOU FUND IT" custody warning in the second slot and sold nothing. A
//      disclaimer above the pitch is a page written by someone afraid of being accused of hiding
//      something. Sell first, disclose beside the decision.
//   v2 sold the right thing but kept a generic feature list and a token section written without
//      understanding the actual plan. User: "what is that part? … what is written is bizarre."
//
// ⭐ THE PLAY COPY IS THE USER'S OWN WORDS, lightly corrected for grammar only. They rewrote it
// themselves after v2 and the substance is theirs: games run on MOST SOLANA TOKENS (not "each has
// its own"), and the hassle being removed is specifically copying a mint, buying, then betting.
// ⛔ Do not "improve" it back toward my phrasing. → [[feedback_copy_dont_imagine]]
//
// ⛔ NO COMPETITOR IS NAMED. User's call: state that we may have fewer functions for now and charge
// half the market standard, and leave it there. Naming a rival invites the comparison we lose today
// and dates the page the moment their pricing moves.
//
// ⛔ NO "EVERYTHING ELSE IT DOES" FEATURE LIST. Cut entirely — limit orders, positions, multi-wallet
// are table stakes; every wallet has them, so listing them argues we are ordinary.
//
// ⚠️ TWO SEPARATE TOKEN FACTS, STATED SEPARATELY AND NEVER MERGED: Seeds measure a share of the
// PLATFORM airdrop (this is what /airdrop says, and the wording here must not drift from it), and
// the WALLET's own token will launch on our own launchpad with a share of its fees funding the agent.
// Do not assert a relationship between the two — that has not been settled.
//
// ⚠️ 0.5% is real (trading.js FEE_BPS 50). "Half the market standard" is the claim; no absolute like
// "lowest anywhere", which is unverifiable and one counterexample would discredit the page.
// ⛔ Still no user counts. The proof offered is the games page.
import Link from 'next/link';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';

// ⭐ SERVER-SIDE with a 60s revalidate, not a client fetch: the numbers are the argument, so they
// should be in the HTML rather than appearing a beat later. A failure returns null and the page
// falls back to the placeholder copy — a transparency panel that cannot load must not become a
// panel full of zeroes, which would read as "nothing has happened" rather than "we cannot say".
async function walletFuel() {
  try {
    const r = await fetch(API_URL + '/api/platform/wallet-fuel', { next: { revalidate: 60 } });
    if (!r.ok) return null;
    const j = await r.json();
    return j && j.live ? j : null;
  } catch (_) { return null; }
}

const sol = (l) => (Number(l) / 1e9).toFixed(4);
import Navbar from '@/components/Navbar';

export const metadata = {
  title: 'Wallet — The Crazy Game',
  description:
    'Bet in one click without touching the coin, and trade any Solana token at half the market standard fee — with the fees you pay earning your share of the airdrop.',
};

const BOT = 'https://t.me/tcgwalletbot';

const card = { border: '1px solid var(--border)', background: 'var(--bg-card)', padding: '26px' };
const h2 = { fontFamily: 'var(--font-display)', fontSize: '30px', marginBottom: '14px', letterSpacing: '0.02em' };
const body = { fontSize: '15px', color: 'var(--text-secondary)', lineHeight: 1.75 };
const label = { fontSize: '11px', color: 'var(--text-muted)', letterSpacing: '0.1em' };
const strong = { color: 'var(--text-primary)' };
const eyebrow = { ...label, color: 'var(--accent)', marginBottom: '8px' };

const cta = {
  display: 'inline-block', background: 'var(--accent)', color: 'var(--bg)',
  textDecoration: 'none', fontWeight: 700, letterSpacing: '0.04em',
  padding: '14px 28px', borderRadius: '6px', fontSize: '15px',
};

function FuelTable({ fuel }) {
  const cell = { padding: '10px 0', borderTop: '1px solid var(--border)', fontSize: '14px' };
  const lab = { ...cell, color: 'var(--text-secondary)' };
  const val = { ...cell, textAlign: 'right', fontFamily: 'var(--font-display)', fontSize: '20px' };
  const dash = <span style={{ color: 'var(--text-muted)' }}>—</span>;
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse', margin: '4px 0 14px' }}>
      <tbody>
        <tr>
          <td style={lab}>Wallet fees since launch</td>
          <td style={val}>{fuel ? sol(fuel.revenue_lamports) + ' SOL' : dash}</td>
        </tr>
        <tr>
          <td style={lab}>Sent to Betty</td>
          <td style={{ ...val, color: fuel ? 'var(--accent)' : undefined }}>
            {fuel ? sol(fuel.shipped_lamports) + ' SOL' : dash}</td>
        </tr>
        <tr>
          <td style={lab}>Share of fees</td>
          <td style={val}>{fuel ? (fuel.share_bps / 100) + '%' : dash}</td>
        </tr>
        <tr>
          <td style={lab}>Supply burned</td>
          <td style={{ ...val, color: fuel && fuel.burned_tokens ? 'var(--accent)' : undefined }}>
            {fuel && fuel.burned_tokens
              ? fuel.burned_tokens.toLocaleString('en-US', { maximumFractionDigits: 0 }) + ' tokens'
              : dash}</td>
        </tr>
        <tr>
          <td style={lab}>The game she plays</td>
          <td style={{ ...val, fontSize: '15px' }}>
            {fuel && fuel.game
              ? <Link href={`/games/${fuel.game.game_number}`} style={{ color: 'var(--accent)' }}>{fuel.game.name}</Link>
              : dash}</td>
        </tr>
      </tbody>
    </table>
  );
}

export default async function WalletPage() {
  const fuel = await walletFuel();
  return (
    <>
      <Navbar />
      <main style={{ maxWidth: '820px', margin: '0 auto', padding: '0 20px 80px' }}>

        <section style={{ padding: '30px 0 26px' }}>
          <div style={label}>TELEGRAM WALLET · @TCGWALLETBOT</div>
          <h1 style={{
            fontFamily: 'var(--font-display)', fontSize: 'clamp(32px, 6vw, 48px)',
            lineHeight: 1.05, margin: '8px 0 14px', letterSpacing: '0.01em',
          }}>
            Play and trade, from one chat.
          </h1>
          <p style={{ ...body, fontSize: '16px', maxWidth: '58ch', marginBottom: '20px' }}>
            A Telegram wallet that bets in the games and trades the tokens.
          </p>
          <a href={BOT} target="_blank" rel="noopener noreferrer" style={cta}>OPEN IN TELEGRAM</a>
        </section>

        {/* ── PLAY ─────────────────────────────────────────────────────────── */}
        <section style={{ ...card, marginBottom: '18px' }}>
          <div style={eyebrow}>PLAY</div>
          <h2 style={h2}>Bet in one click</h2>
          <p style={{ ...body, marginBottom: '12px' }}>
            Games on The Crazy Game can run on most Solana tokens. The wallet spares you the hassle of
            copying a mint, buying the token and then betting it —{' '}
            <strong style={strong}>it is all done in one click.</strong>
          </p>
          <p style={{ ...body, margin: 0 }}>
            You press the button, it buys what the game needs and bets it. You never have to hold the
            coin.
          </p>
        </section>

        {/* ── TRADE ────────────────────────────────────────────────────────── */}
        <section style={{ ...card, marginBottom: '18px' }}>
          <div style={eyebrow}>TRADE</div>
          <h2 style={h2}>Half the market standard</h2>
          <p style={{ ...body, marginBottom: '12px' }}>
            It is also a trading wallet for any Solana token — buy, sell, limit orders, positions.
            We will not pretend it out-features the big terminals yet. It has fewer bells on it today.
          </p>
          <p style={{ ...body, marginBottom: '12px' }}>
            <strong style={strong}>What it does is charge 0.5%, half the going rate.</strong> On the
            same trade, in the same chat you were already in.
          </p>
          <p style={{ ...body, margin: 0 }}>
            And the fee is not simply gone. Every fee you pay here earns{' '}
            <strong style={strong}>Seeds</strong> — the points that will decide your share of{' '}
            <Link href="/airdrop" style={{ color: 'var(--accent)' }}>the platform airdrop</Link> when
            it happens. They cannot be bought and nothing is minted for holding; they accrue from fees
            you were paying anyway. That part is live today.
          </p>
        </section>

        {/* ── THE WALLET'S TOKEN ───────────────────────────────────────────── */}
        {/* Until the token launches this stays the placeholder copy. Once bettyfuel is running,
            the same section becomes a panel of measured facts — which is worth far more than any
            claim, and is why it was built to flip rather than to be rewritten. */}
        <section style={{ ...card, marginBottom: '18px' }}>
          <div style={eyebrow}>WHAT IS COMING</div>
          <h2 style={h2}>The wallet gets its own token</h2>
          <p style={{ ...body, marginBottom: '12px' }}>
            It will be launched on our own launchpad, the same one anybody can use — a game attached
            from the first minute, like every other coin that starts there.
          </p>

          {!fuel && (
            <>
              <p style={{ ...body, marginBottom: '12px' }}>
                <strong style={strong}>A share of every trading fee will go to Betty</strong>, the
                agent that plays. She buys the token with it and bets that into the game.
              </p>
              <p style={{ ...body, marginBottom: '12px' }}>
                <strong style={strong}>And her winnings are burned.</strong> Her stake keeps playing,
                but whatever she wins on top of it is destroyed on chain, permanently. So trading the
                wallet buys its own token, and winning takes supply out of circulation.
              </p>
              <p style={{ ...body, marginBottom: '12px' }}>
                That is the whole reason to build a wallet onto a game instead of beside one. Fees do
                not leave as somebody&apos;s revenue; they come back as a player who never stops
                showing up, for as long as people keep trading.
              </p>
              <FuelTable fuel={null} />
              <p style={{ ...body, margin: 0, fontSize: '13px' }}>
                Once it is running, this section shows the real figures — what the wallet has
                collected and how much of it has actually reached her — rather than asking you to
                take any of it on trust.
              </p>
            </>
          )}

          {fuel && (
            <>
              <p style={{ ...body, marginBottom: '16px' }}>
                <strong style={strong}>{(fuel.share_bps / 100)}% of every trading fee goes to Betty</strong>,
                the agent that plays. She uses it to buy the token and bet it into the game — so the
                fees you pay come back as a player who never stops showing up.
              </p>
              <FuelTable fuel={fuel} />
              {/* ⚠️ Says what the number IS. "Sent" means confirmed on chain, not owed — the gap
                  between the two is the first thing a sceptic looks for, so name it rather than
                  let them find it. */}
              <p style={{ ...body, fontSize: '13px', marginBottom: fuel.game ? '14px' : 0 }}>
                Sent means it left the wallet and confirmed on chain, counted from the batches
                themselves rather than worked out as a percentage — so anything still in flight is
                not counted here.
              </p>
              {fuel.game && (
                <Link href={`/games/${fuel.game.game_number}`} style={{ color: 'var(--accent)', fontSize: '14px' }}>
                  Watch her play it → {fuel.game.name}
                </Link>
              )}
            </>
          )}
        </section>

        {/* ── PRACTICALITIES ───────────────────────────────────────────────── */}
        <section style={{ ...card, marginBottom: '18px' }}>
          <div style={{ ...label, marginBottom: '10px' }}>GETTING STARTED</div>
          <p style={{ ...body, marginBottom: '10px' }}>
            Open the bot and a wallet is made for you — no extension, no seed phrase to write down.
            Send it some SOL and you can play.
          </p>
          <p style={{ ...body, margin: 0 }}>
            The key lives on our server, which is what makes one-click betting possible, and{' '}
            <strong style={strong}>you can export it whenever you like</strong> — it is your wallet
            and it moves to Phantom or anywhere else.
          </p>
        </section>

        <section style={{ ...card, textAlign: 'center' }}>
          <p style={{ ...body, marginBottom: '18px' }}>
            Games are running right now. Have a look before you decide.
          </p>
          <div style={{ display: 'flex', gap: '12px', justifyContent: 'center', flexWrap: 'wrap' }}>
            <a href={BOT} target="_blank" rel="noopener noreferrer" style={cta}>OPEN IN TELEGRAM</a>
            <Link href="/games" style={{
              ...cta, background: 'transparent', color: 'var(--accent)',
              border: '1px solid var(--accent)',
            }}>SEE THE GAMES</Link>
          </div>
        </section>

      </main>
    </>
  );
}
