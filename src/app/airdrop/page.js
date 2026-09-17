'use client';

// [2026-08-02] /airdrop — first edition.
//
// ⚠️ THIS PAGE IS WRITTEN FOR A STRANGER, NOT A RETURNING PLAYER. The platform's constraint is EYES,
// not conversion: 4 players since the beginning. The launchpad brings attention, and this is where
// that attention lands. So the narrative leads and the personal balance comes LAST — for a first-time
// visitor "your Seeds" renders as a connect prompt and a zero, which is the weakest possible thing to
// put near the top.
//
// ⛔ NO LEADERBOARD, NO HOLDER COUNT, NO TOTALS — deliberate, not an omission. There are 11 holders
// and the top wallet holds 74% of all Seeds. Every population signal tells a newcomer "eleven people
// care and one wallet owns three quarters". Do not add them back until the numbers earn it.
//
// ⛔ SPECIFICS-FREE: no token amount, no date, no percentage, and nothing about who is or is not
// eligible. The token utility below is stated as MECHANISM ONLY — fees route to a burn vault and
// burn. That is true today, it is in the contract, and it survives both of the launch scenarios.
// "Holders benefit" would be a promise about a market nobody controls.

import { useState, useEffect } from 'react';
import { useWallet } from '@solana/wallet-adapter-react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import Navbar from '@/components/Navbar';

const WalletMultiButton = dynamic(
  () => import('@solana/wallet-adapter-react-ui').then((m) => m.WalletMultiButton),
  { ssr: false },
);

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

const label = { fontSize: '11px', color: 'var(--text-muted)', letterSpacing: '0.1em' };
const card = {
  border: '1px solid var(--border)', background: 'var(--bg-card)', padding: '24px',
};
const h2 = { fontFamily: 'var(--font-display)', fontSize: '28px', marginBottom: '14px', letterSpacing: '0.02em' };
const body = { fontSize: '14px', color: 'var(--text-secondary)', lineHeight: 1.7 };

// The earning ladder. ✅ LIVE since 2026-08-03 — the indexer credits these at GameCreated, so they
// are stated as today's rate. They were previously labelled "WITH THE LAUNCHPAD" while the crediting
// rule was unbuilt; that qualifier came off when the backend started honouring them.
// `now: false` still renders the caveat, so anything added here that is not yet credited must use it.
// ⚠️ `built` MEANS "VERIFIED IN THE DEPLOYED v14 CONTRACT", not "we intend to". Checked 2026-08-02
// against ~/crazy_game-v14 (the authoritative source — the server copy and the GitHub one are stale):
//   burning → burn_vault, withdraw_burn_vault, BurnVaultWithdrawn, 14 refs in lib.rs   → BUILT
//   staking → ZERO stake-anything in the IDL or lib.rs                                  → PLANNED
// Staking was believed to be in the contract and is not; it needs a contract change, and the program
// is already deployed on mainnet. Do not flip anything here to `built` without re-reading the IDL.
const UTILITY = [
  { t: 'Burning', built: true,
    d: 'A share of every jackpot fee routes into an on-chain burn vault, per token. Games are played → fees accrue → the vault burns.' },
  { t: 'Staking', built: false,
    d: 'A share of every jackpot paid out to stakers — hold the token, take a cut of what the platform wins.' },
  { t: 'The craziest games run in it', built: false,
    d: 'The highest-stakes, strangest game modes will be denominated in the token.' },
  { t: 'Loyalty program', built: false,
    d: 'Parts of it will require holding the token to qualify.' },
];

const LADDER = [
  { action: 'Place a bet', seeds: '1×', heat: '1×', now: true,
    note: 'Every fee you pay earns Seeds. This is live today.' },
  { action: 'Start a game', seeds: '2×', heat: '1.5×', now: true,
    note: 'Double Seeds on the fees from your own opening deposit.' },
  { action: 'Launch a coin', seeds: '3×', heat: '2×', now: true,
    note: 'Triple, on the same deposit fees. A launch starts a game, so it replaces the 2× rather than stacking.' },
];

export default function AirdropPage() {
  const { connected, publicKey } = useWallet();
  const [seeds, setSeeds] = useState(null);
  // The part earned by EVM wallets linked to this profile (backend routes/links.js).
  const [seedsEvm, setSeedsEvm] = useState(0);

  useEffect(() => {
    if (!connected || !publicKey) { setSeeds(null); setSeedsEvm(0); return; }
    let cancelled = false;
    fetch(`${API_URL}/api/users/${publicKey.toBase58()}/seeds`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (!cancelled && j) { setSeeds(Number(j.seeds) || 0); setSeedsEvm(Number(j.evm) || 0); } })
      .catch(() => { /* the block just shows a dash — never block the page on it */ });
    return () => { cancelled = true; };
  }, [connected, publicKey]);

  return (
    <>
      <Navbar />
      <main style={{ maxWidth: '860px', margin: '0 auto', padding: '48px 20px 80px' }}>

        {/* ── 1. WHAT THIS IS ──
            ⛔ NEVER NAME THE TOKEN. It will probably be $CRAZY, but the ticker is not locked and
            someone else could launch a viral meme on that name first. Anything here that hard-codes
            a ticker becomes a correction later, on a page whose entire job is credibility. */}
        <h1 style={{ fontFamily: 'var(--font-display)', fontSize: '56px', lineHeight: 1.05, marginBottom: '18px' }}>
          THE <span style={{ color: 'var(--accent)' }}>AIRDROP</span>
        </h1>
        <p style={{ ...body, fontSize: '18px', maxWidth: '640px', color: 'var(--text-primary)' }}>
          Every time you play, you earn Seeds.
        </p>
        <p style={{ ...body, fontSize: '16px', maxWidth: '640px', marginTop: '14px' }}>
          <strong style={{ color: 'var(--text-primary)' }}>So what are Seeds?</strong> They are the
          record of what you have actually put into this platform. You earn them by playing — not by
          holding, not by waiting, not by being early for its own sake. When the token launches,
          Seeds are what your share is measured against.
        </p>
        <p style={{ ...body, fontSize: '16px', maxWidth: '640px', marginTop: '12px' }}>
          We are not going to tell you a number, a date or a ticker, because anyone who does at this
          stage is guessing. What we can tell you is exactly how Seeds are earned, and exactly what
          the token is meant to do — both are below, and what is already built is marked as built.
        </p>

        {/* ── 2. WHAT THE TOKEN DOES ──
            Burning and STAKING are both already in the contract. The other two are planned, and are
            labelled as planned — the distinction is the whole credibility of this section. */}
        <div style={{ ...card, marginTop: '40px' }}>
          <h2 style={h2}>WHAT THE TOKEN IS WIRED TO DO</h2>
          <p style={body}>
            {UTILITY.filter((r) => r.built).length === 1 ? 'One of these is' : `${UTILITY.filter((r) => r.built).length} of these are`}{' '}
            already written into the contract. The rest are planned, and marked as such — we would
            rather under-promise on a page like this.
          </p>

          <div style={{ marginTop: '18px', display: 'grid', gap: '14px' }}>
            {UTILITY.map((row) => (
              <div key={row.t} style={{ display: 'flex', gap: '12px', alignItems: 'baseline' }}>
                <span style={{
                  ...label, flex: 'none', width: '74px',
                  color: row.built ? 'var(--accent)' : 'var(--text-muted)',
                }}>{row.built ? 'BUILT' : 'PLANNED'}</span>
                <span>
                  <span style={{ fontSize: '14px', color: 'var(--text-primary)' }}>{row.t}</span>
                  <div style={{ ...body, fontSize: '13px', marginTop: '2px' }}>{row.d}</div>
                </span>
              </div>
            ))}
          </div>

          <p style={{ ...body, fontSize: '12.5px', marginTop: '18px', paddingTop: '14px', borderTop: '1px solid var(--border)', color: 'var(--text-muted)' }}>
            More uses will likely exist by the time it launches. These are mechanisms, not forecasts —
            what a market does with any of them is not ours to promise.
          </p>
        </div>

        {/* ── 3. HOW TO EARN ── */}
        <div style={{ ...card, marginTop: '20px' }}>
          <h2 style={h2}>HOW SEEDS ARE EARNED</h2>
          <p style={body}>
            <strong style={{ color: 'var(--text-primary)' }}>$0.01 paid in fees = 1 Seed.</strong>{' '}
            Fees come from betting, so Seeds come from playing. Nothing is minted for holding a
            balance or connecting a wallet.
          </p>

          <div style={{ marginTop: '20px', display: 'grid', gap: '2px', background: 'var(--border)', border: '1px solid var(--border)' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 70px 70px', gap: '12px', padding: '10px 16px', background: 'var(--bg)' }}>
              <span style={label}>ACTION</span>
              <span style={{ ...label, textAlign: 'right' }}>SEEDS</span>
              <span style={{ ...label, textAlign: 'right' }}>HEAT</span>
            </div>
            {LADDER.map((row) => (
              <div key={row.action} style={{ display: 'grid', gridTemplateColumns: '1fr 70px 70px', gap: '12px', padding: '14px 16px', background: 'var(--bg-card)', alignItems: 'baseline' }}>
                <span>
                  <span style={{ fontSize: '14px', color: 'var(--text-primary)' }}>{row.action}</span>
                  {!row.now && (
                    <span style={{ ...label, color: 'var(--accent)', marginLeft: '8px' }}>WITH THE LAUNCHPAD</span>
                  )}
                  <div style={{ fontSize: '12.5px', color: 'var(--text-muted)', marginTop: '3px', lineHeight: 1.5 }}>{row.note}</div>
                </span>
                <span style={{ fontFamily: 'var(--font-display)', fontSize: '20px', color: row.now ? 'var(--text-primary)' : 'var(--accent)', textAlign: 'right' }}>{row.seeds}</span>
                <span style={{ fontFamily: 'var(--font-display)', fontSize: '20px', color: 'var(--text-secondary)', textAlign: 'right' }}>{row.heat}</span>
              </div>
            ))}
          </div>

          <p style={{ ...body, fontSize: '12.5px', marginTop: '14px', color: 'var(--text-muted)' }}>
            Multipliers apply to the fees on your own opening deposit — bets other players place in
            your game earn them their Seeds, at their own rate. Heat is separate: it decides your cut
            of the weekly prize pool.
          </p>
        </div>

        {/* ── 4. THE NEXT ACTION — a page with no exit is a dead end ── */}
        <div style={{ ...card, marginTop: '20px', borderColor: 'var(--accent-dim)' }}>
          <h2 style={h2}>SO — GO EARN SOME</h2>
          <p style={{ ...body, marginBottom: '18px' }}>
            The fastest way to hold Seeds is to play one game. The slowest is to read about them.
          </p>
          {/* All three rungs of the ladder get a door. The top rung had none, which made the 3×
              read as a fact about the platform rather than something you can go and do. */}
          <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
            <Link href="/games" style={{
              background: 'var(--accent)', color: '#000', padding: '14px 26px', textDecoration: 'none',
              fontFamily: 'var(--font-display)', fontSize: '18px', letterSpacing: '0.05em',
            }}>FIND A GAME</Link>
            <Link href="/create" style={{
              background: 'transparent', color: 'var(--text-primary)', border: '1px solid var(--border)',
              padding: '14px 26px', textDecoration: 'none',
              fontFamily: 'var(--font-display)', fontSize: '18px', letterSpacing: '0.05em',
            }}>HOST A GAME — 2×</Link>
            <Link href="/launch" style={{
              background: 'transparent', color: 'var(--accent)', border: '1px solid var(--accent)',
              padding: '14px 26px', textDecoration: 'none',
              fontFamily: 'var(--font-display)', fontSize: '18px', letterSpacing: '0.05em',
            }}>LAUNCH A COIN — 3×</Link>
          </div>
          {/* Built and live: point_redirects maps the bot's throwaway key to the host at every credit
              site, so both currencies land on the human who launched. */}
          <p style={{ ...body, fontSize: '12.5px', marginTop: '16px', color: 'var(--text-muted)' }}>
            Launch a coin and it gets its own bot, funded by that coin&apos;s own trading fees — and
            every bet that bot places earns <strong style={{ color: 'var(--text-secondary)' }}>you</strong>{' '}
            the Seeds and Scovilles, not the bot.
          </p>
        </div>

        {/* ── 5. YOUR SEEDS — last on purpose, see the note at the top of this file ── */}
        <div style={{ ...card, marginTop: '20px' }}>
          <h2 style={{ ...h2, fontSize: '22px', marginBottom: '10px' }}>YOUR SEEDS</h2>
          {!connected ? (
            <>
              <p style={{ ...body, marginBottom: '16px' }}>
                Connect to see your balance. Nothing to claim here — Seeds accrue on their own as you play.
              </p>
              <WalletMultiButton />
            </>
          ) : (
            <>
              <div style={{ fontFamily: 'var(--font-display)', fontSize: '44px', color: 'var(--accent)', lineHeight: 1.1 }}>
                {seeds == null ? '—' : seeds.toLocaleString('en-US', { maximumFractionDigits: 2 })}
              </div>
              <div style={{ ...label, marginTop: '4px' }}>SEEDS EARNED</div>
              {seedsEvm > 0 && (
                <p style={{ ...body, marginTop: '10px' }}>
                  Includes {seedsEvm.toLocaleString('en-US', { maximumFractionDigits: 2 })} from your linked EVM wallets.
                </p>
              )}
              {seeds === 0 && (
                <p style={{ ...body, marginTop: '14px' }}>
                  None yet — they start the first time you pay a fee.
                </p>
              )}
              <p style={{ ...body, fontSize: '12.5px', marginTop: '14px', color: 'var(--text-muted)' }}>
                Playing on Arc with an EVM wallet? Link it on your{' '}
                <a href="/profile" style={{ color: 'var(--accent)' }}>profile</a> and its Seeds count here too.
              </p>
            </>
          )}
        </div>

      </main>
    </>
  );
}
