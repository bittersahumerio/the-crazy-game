// [2026-09-03] /wallet — the landing page for @tcgwalletbot.
//
// ⭐ ITS ONE JOB IS THE CLICK THROUGH TO TELEGRAM. Someone arrives from a DM or a tweet, and either
// opens the bot or does not. Everything here earns its place by serving that, or it comes out.
//
// ⛔ NO USER COUNTS, NO "JOIN N TRADERS", NO ACTIVITY FEED — same rule as /airdrop, and for the same
// reason: every population signal currently reads "almost nobody uses this". Do not add them back
// until the numbers earn it. The proof offered instead is the GAMES page, which is genuinely busy.
//
// ⛔ CUSTODY IS STATED PLAINLY AND NEAR THE TOP, not buried. The audience for this page includes
// people who were burned by a previous project, and for them the honest sentence is worth more than
// any feature. "You can export the key any time" is the answer to the question they are actually
// asking. Never soften it into "fully secure" or similar — that is the sentence that would lose them.
//
// ⚠️ The 0.5% figure is REAL and is what src/trading.js charges (FEE_BPS 50). The comparison is to
// Trojan's 1% headline, verified from their own docs 2026-09-03. Do NOT upgrade this to "lowest on
// the market" — that is an absolute across a dozen bots that nobody here has checked, and one
// counterexample discredits the rest of the page.
import Link from 'next/link';
import Navbar from '@/components/Navbar';

export const metadata = {
  title: 'Wallet — The Crazy Game',
  description:
    'A Telegram wallet that bets and trades. Play any game and trade any Solana token from one chat, at 0.5% — half what the big bots charge.',
};

const BOT = 'https://t.me/tcgwalletbot';

const card = { border: '1px solid var(--border)', background: 'var(--bg-card)', padding: '24px' };
const h2 = { fontFamily: 'var(--font-display)', fontSize: '28px', marginBottom: '14px', letterSpacing: '0.02em' };
const body = { fontSize: '14px', color: 'var(--text-secondary)', lineHeight: 1.7 };
const label = { fontSize: '11px', color: 'var(--text-muted)', letterSpacing: '0.1em' };

const cta = {
  display: 'inline-block', background: 'var(--accent)', color: 'var(--bg)',
  textDecoration: 'none', fontWeight: 700, letterSpacing: '0.04em',
  padding: '14px 28px', borderRadius: '6px', fontSize: '15px',
};

// Three things, because three is what someone skims. Each is a thing you DO, not a feature name.
const DOES = [
  ['Bet without holding the coin',
   'Every game runs on its own token. The wallet buys what a game needs and bets it in one step, so you never have to go and find the coin first.'],
  ['Trade any Solana token',
   'Buy and sell from the same chat, with your positions and profit and loss in one place.'],
  ['Leave orders behind',
   'Set a market cap to buy or sell at and close Telegram. It fires without you.'],
];

export default function WalletPage() {
  return (
    <>
      <Navbar />
      <main style={{ maxWidth: '860px', margin: '0 auto', padding: '0 20px 80px' }}>

        <section style={{ padding: '56px 0 40px' }}>
          <div style={label}>TELEGRAM WALLET</div>
          <h1 style={{
            fontFamily: 'var(--font-display)', fontSize: 'clamp(34px, 7vw, 56px)',
            lineHeight: 1.05, margin: '12px 0 18px', letterSpacing: '0.01em',
          }}>
            A wallet that bets.
          </h1>
          <p style={{ ...body, fontSize: '16px', maxWidth: '58ch', marginBottom: '28px' }}>
            Play any game on The Crazy Game and trade any Solana token, from one Telegram chat.
            No extension, no seed phrase to write down, no switching apps to buy the coin first.
          </p>
          <a href={BOT} target="_blank" rel="noopener noreferrer" style={cta}>OPEN IN TELEGRAM</a>
          <div style={{ ...label, marginTop: '14px' }}>@TCGWALLETBOT</div>
        </section>

        <section style={{ ...card, marginBottom: '20px' }}>
          <div style={{ ...label, marginBottom: '10px' }}>BEFORE YOU FUND IT</div>
          <p style={{ ...body, marginBottom: '10px' }}>
            The wallet is created for you and the key lives on our server, which is what lets a bet
            land in one tap. <strong style={{ color: 'var(--text-primary)' }}>You can export that key
            at any time</strong> — it is your wallet and you can walk out with it into Phantom or
            anything else.
          </p>
          <p style={{ ...body, margin: 0 }}>
            Keep in it what you are playing with, not your savings. That is the honest trade for the
            speed, and we would rather say so up front than let you work it out later.
          </p>
        </section>

        <section style={{ marginBottom: '20px' }}>
          <h2 style={h2}>What it does</h2>
          <div style={{ display: 'grid', gap: '12px' }}>
            {DOES.map(([title, text]) => (
              <div key={title} style={card}>
                <div style={{ fontSize: '15px', fontWeight: 700, marginBottom: '6px' }}>{title}</div>
                <div style={body}>{text}</div>
              </div>
            ))}
          </div>
        </section>

        <section style={{ ...card, marginBottom: '20px' }}>
          <h2 style={{ ...h2, marginBottom: '10px' }}>0.5% per trade</h2>
          <p style={{ ...body, margin: 0 }}>
            Half what the big Telegram bots charge — Trojan is 1%. There is no separate fee for
            betting: the game takes its own platform fee on chain, exactly as it does on the website.
          </p>
        </section>

        <section style={{ ...card, textAlign: 'center' }}>
          <p style={{ ...body, marginBottom: '18px' }}>
            Games are running right now. Have a look before you decide.
          </p>
          <Link href="/games" style={{
            ...cta, background: 'transparent', color: 'var(--accent)',
            border: '1px solid var(--accent)',
          }}>SEE THE GAMES</Link>
        </section>

      </main>
    </>
  );
}
