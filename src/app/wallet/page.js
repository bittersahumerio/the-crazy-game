// [2026-09-03] /wallet — the landing page for @tcgwalletbot.
// [2026-09-04] REWRITTEN. The first version led with a "BEFORE YOU FUND IT" custody warning in the
// second slot and never sold anything. User, correctly: "it doesn't sell the bot at all… that page
// will have to explain the bot and what will happen with the future token, not scare everybody away."
//
// ⭐ THE ORDER IS THE ARGUMENT. Sell first, disclose next to the decision. A disclaimer above the
// pitch is a page written by someone afraid of being accused of hiding something — it reads as a
// warning about a product the reader has not yet been given a reason to want.
//
// ⭐ THE THING NOBODY ELSE DOES is the hero, and it is not "a wallet in Telegram": every game runs on
// its own coin, and this is the only way to play without ever touching one. Trojan cannot do that at
// any fee. The trading terminal is the SECOND argument, not the first.
//
// ⭐ THE REAL DIFFERENTIATOR AGAINST TROJAN IS NOT THE FEE, IT IS WHERE THE FEE GOES. Half of 1% is
// nice; earning a share of the token for fees you were going to pay anyway is the actual reason to
// move. That became true on 2026-09-03 when the credit job shipped, and it was missing from v1.
//
// ⛔ TOKEN CLAIMS ARE MECHANISM ONLY — no date, no amount, no percentage, no eligibility. Exactly the
// rule /airdrop set, and the wording here must not contradict that page: "Seeds are what your share
// is measured against when the token launches" is what it says, so it is what this says.
//
// ⛔ STILL NO USER COUNTS, no "join N traders", no activity feed. Every population signal currently
// reads "almost nobody uses this". The proof offered is the games page, which is genuinely busy.
//
// ⚠️ 0.5% is real (trading.js FEE_BPS 50). Trojan's 1% is from their own docs, checked 2026-09-03.
// Do NOT upgrade this to "lowest on the market" — an unverified absolute, and one counterexample
// would discredit every other claim on the page.
import Link from 'next/link';
import Navbar from '@/components/Navbar';

export const metadata = {
  title: 'Wallet — The Crazy Game',
  description:
    'Play any game without buying its coin, and trade any Solana token from the same chat. 0.5% — and the fees you pay earn a share of the token.',
};

const BOT = 'https://t.me/tcgwalletbot';

const card = { border: '1px solid var(--border)', background: 'var(--bg-card)', padding: '24px' };
const h2 = { fontFamily: 'var(--font-display)', fontSize: '28px', marginBottom: '14px', letterSpacing: '0.02em' };
const body = { fontSize: '14px', color: 'var(--text-secondary)', lineHeight: 1.7 };
const label = { fontSize: '11px', color: 'var(--text-muted)', letterSpacing: '0.1em' };
const strong = { color: 'var(--text-primary)' };

const cta = {
  display: 'inline-block', background: 'var(--accent)', color: 'var(--bg)',
  textDecoration: 'none', fontWeight: 700, letterSpacing: '0.04em',
  padding: '14px 28px', borderRadius: '6px', fontSize: '15px',
};

// Second tier. The hero carries the unique thing; these are the reasons to stay.
const FEATURES = [
  ['Limit orders on market cap',
   'Set a market cap to buy or sell at and close Telegram. It fires without you — no price maths, the number you actually think in.'],
  ['Positions and P/L',
   'What you hold, what it cost, what it is worth now. Sell and the card comes to you, ready to forward.'],
  ['Multiple wallets',
   'Keep separate wallets under one account and switch between them in a tap.'],
];

export default function WalletPage() {
  return (
    <>
      <Navbar />
      <main style={{ maxWidth: '860px', margin: '0 auto', padding: '0 20px 80px' }}>

        <section style={{ padding: '56px 0 44px' }}>
          <div style={label}>TELEGRAM WALLET · @TCGWALLETBOT</div>
          <h1 style={{
            fontFamily: 'var(--font-display)', fontSize: 'clamp(34px, 7vw, 56px)',
            lineHeight: 1.05, margin: '12px 0 18px', letterSpacing: '0.01em',
          }}>
            Play any game<br />without buying its coin.
          </h1>
          <p style={{ ...body, fontSize: '16px', maxWidth: '60ch', marginBottom: '10px' }}>
            Every game on The Crazy Game runs on its own token. Normally that means finding the coin,
            buying it, and hoping you got the right one before the timer runs out.
          </p>
          <p style={{ ...body, fontSize: '16px', maxWidth: '60ch', marginBottom: '28px' }}>
            <strong style={strong}>The wallet does all of it in one tap.</strong> You bet, it buys
            what the game needs and stakes it. You never have to hold the coin, or even know its name.
          </p>
          <a href={BOT} target="_blank" rel="noopener noreferrer" style={cta}>OPEN IN TELEGRAM</a>
        </section>

        <section style={{ ...card, marginBottom: '20px', borderColor: 'var(--accent)' }}>
          <div style={{ ...label, marginBottom: '10px' }}>AND THE FEES COME BACK TO YOU</div>
          <h2 style={{ ...h2, marginBottom: '12px' }}>0.5% per trade — half what Trojan charges</h2>
          <p style={{ ...body, marginBottom: '12px' }}>
            It is also a full trading terminal for any Solana token. Buy, sell, set orders, watch your
            positions — the things you already do somewhere else, at half the fee.
          </p>
          <p style={{ ...body, margin: 0 }}>
            <strong style={strong}>The difference is where the fee goes.</strong> Every fee you pay
            here earns <Link href="/airdrop" style={{ color: 'var(--accent)' }}>Seeds</Link>, and Seeds
            are what your share is measured against when the token launches. Trade anywhere else and
            the fee is simply gone. That is live today, not a plan.
          </p>
        </section>

        <section style={{ marginBottom: '20px' }}>
          <h2 style={h2}>Everything else it does</h2>
          <div style={{ display: 'grid', gap: '12px' }}>
            {FEATURES.map(([title, text]) => (
              <div key={title} style={card}>
                <div style={{ fontSize: '15px', fontWeight: 700, marginBottom: '6px' }}>{title}</div>
                <div style={body}>{text}</div>
              </div>
            ))}
          </div>
        </section>

        <section style={{ ...card, marginBottom: '20px' }}>
          <h2 style={{ ...h2, marginBottom: '12px' }}>What happens with the token</h2>
          <p style={{ ...body, marginBottom: '12px' }}>
            A token for the wallet is coming. We are not going to tell you a date, a supply or a
            percentage, because at this stage anyone who does is guessing. What we can tell you is
            which parts already work and which are still ahead.
          </p>
          <p style={{ ...body, marginBottom: '12px' }}>
            <strong style={strong}>Seeds measure your share — running today.</strong> Every fee you
            pay accrues them automatically. They cannot be bought, and nothing is minted for holding
            or for being early.
          </p>
          <p style={{ ...body, margin: 0 }}>
            <strong style={strong}>Fees will fund the game — planned.</strong> The intent is for a
            share of what this wallet collects to fuel the agent that plays and fills positions in
            live games, so the wallet feeds the thing it is attached to instead of taking a cut off
            the top. That part is not built yet, and it is marked here the same way it is{' '}
            <Link href="/airdrop" style={{ color: 'var(--accent)' }}>on the airdrop page</Link> —
            built is built, planned is planned.
          </p>
        </section>

        <section style={{ ...card, marginBottom: '20px' }}>
          <div style={{ ...label, marginBottom: '10px' }}>HOW IT WORKS</div>
          <p style={{ ...body, marginBottom: '10px' }}>
            Open the bot and a wallet is made for you — no extension, no seed phrase to write down.
            Send it some SOL and you can play.
          </p>
          <p style={{ ...body, margin: 0 }}>
            The key lives on our server, which is what lets a bet land in one tap, and{' '}
            <strong style={strong}>you can export it whenever you like</strong> — it is your wallet
            and it moves to Phantom or anywhere else. Sensible either way to keep in it what you are
            playing with rather than everything you own.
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
