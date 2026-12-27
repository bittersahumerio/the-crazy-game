// /win/bnb/<id> — the page a BNB winner shares.
//
// A separate route from /win/<gameNumber> ON PURPOSE: game ids restart at 1 on every chain, so
// Solana game #1 and BNB game #1 both exist and one URL space cannot hold both.
//
// Otherwise identical to the Solana win page, with two honest omissions:
//   · no @username, because BNB has no profiles — the winner is their address
//   · no referral code in the CTA, because referral codes are keyed to a Solana wallet
import Link from 'next/link';
import Navbar from '@/components/Navbar';
import { fetchRates, contractOf } from '@/lib/usdServer';
import { gameRate, usdOf, usdParen } from '@/lib/usdMath';

const API_URL = process.env.NEXT_PUBLIC_API_URL || '';
const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'https://thecrazygame.fun';

function fmtWin(baseUnits, data) {
  const dec = Number.isInteger(data && data.decimals) ? data.decimals : 18;
  const v = Number(baseUnits) / Math.pow(10, dec);
  const dp = v >= 1000 ? 2 : v >= 1 ? 3 : 4;
  return v.toLocaleString('en-US', { maximumFractionDigits: dp }) + ' ' + ((data && data.symbol) || '');
}

const shortAddr = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '');

async function fetchWin(gameId) {
  try {
    const r = await fetch(API_URL + '/api/bnb/wins/' + gameId, { cache: 'no-store' });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) { return null; }
}

/** What the pot was worth when the game ended, or null (a coin with no price): then only the coins are shown. */
async function potUsd(data) {
  const rate = gameRate(await fetchRates(), { chain: 'bsc', token: '', id: data.game_id, contract: await contractOf('bsc'), over: true, end: 0 });
  return usdOf(rate, data.jackpot_amount, data.decimals);
}

export async function generateMetadata({ params }) {
  const p = await params;
  const data = await fetchWin(p.gameId);
  if (!data) return { title: 'Win on The Crazy Game', description: 'Bet, wait, win.' };
  const amount = fmtWin(data.jackpot_amount, data);
  const pnl = Number(data.pnl_percent).toLocaleString('en-US', { maximumFractionDigits: 1 });
  const title = 'Won ' + data.game_name + ' on The Crazy Game';
  const description = amount + usdParen(await potUsd(data)) + ' jackpot · ' + pnl + '% PnL';
  return {
    title,
    description,
    openGraph: { title, description, type: 'website' },
    twitter: { card: 'summary_large_image', title, description, site: '@thecraziestgame' },
  };
}

export default async function BnbWinPage({ params }) {
  const p = await params;
  const data = await fetchWin(p.gameId);

  if (!data) {
    return (
      <>
        <Navbar />
        <main className="page-main-narrow" style={{ textAlign: 'center', padding: '80px 24px' }}>
          <h1 className="h-display-lg">NO WIN YET</h1>
          <p style={{ color: 'var(--text-secondary)', marginBottom: '32px' }}>
            This game hasn&apos;t been won yet, or doesn&apos;t exist.
          </p>
          <Link href="/bnb" style={{ background: 'var(--accent)', color: '#000', padding: '14px 28px', textDecoration: 'none', fontWeight: '700', fontSize: '14px', letterSpacing: '0.05em' }}>
            BROWSE BNB GAMES
          </Link>
        </main>
      </>
    );
  }

  const amount = fmtWin(data.jackpot_amount, data);
  const pnl = Number(data.pnl_percent).toLocaleString('en-US', { maximumFractionDigits: 1 });
  const inUsd = await potUsd(data);
  const NL = String.fromCharCode(10) + String.fromCharCode(10);
  const winUrl = SITE_URL + '/win/bnb/' + data.game_id;
  const tweetText = 'Won ' + data.game_name + ' on The Crazy Game.' + NL + winUrl;
  const tweetUrl = 'https://twitter.com/intent/tweet?text=' + encodeURIComponent(tweetText);

  return (
    <>
      <Navbar />
      <main className="page-main-narrow">
        <div style={{
          border: '2px solid var(--accent)',
          background: 'var(--bg-card)',
          padding: '56px 32px',
          textAlign: 'center',
          marginBottom: '24px',
          boxShadow: '0 0 24px rgba(0, 255, 136, 0.15) inset',
        }}>
          <div style={{ fontFamily: 'var(--font-display)', fontSize: 'clamp(20px, 4vw, 28px)', color: 'var(--accent)', letterSpacing: '0.1em', marginBottom: '40px' }}>
            THE CRAZY GAME
          </div>

          <div style={{ fontSize: 'clamp(13px, 2.5vw, 16px)', color: 'var(--text-secondary)', letterSpacing: '0.1em', marginBottom: '14px' }}>
            {data.winner_wallet ? shortAddr(data.winner_wallet) + ' WON' : 'WINNER'}
          </div>

          <div style={{ fontFamily: 'var(--font-display)', fontSize: 'clamp(40px, 10vw, 76px)', color: 'var(--accent)', lineHeight: 1, marginBottom: '20px', wordBreak: 'break-word' }}>
            {amount}
          </div>

          {inUsd ? (
            <div style={{ fontFamily: 'var(--font-display)', fontSize: 'clamp(20px, 4.5vw, 32px)', color: 'var(--text-secondary)', letterSpacing: '0.05em', marginBottom: '12px' }}>
              {inUsd}
            </div>
          ) : null}

          <div style={{ fontFamily: 'var(--font-display)', fontSize: 'clamp(20px, 4.5vw, 32px)', color: 'var(--text-primary)', letterSpacing: '0.05em', marginBottom: '40px' }}>
            {pnl}% PNL
          </div>

          <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '6px', letterSpacing: '0.05em' }}>ON</div>
          <div style={{ fontFamily: 'var(--font-display)', fontSize: 'clamp(20px, 4vw, 28px)', color: 'var(--text-primary)', letterSpacing: '0.05em' }}>
            {data.game_name}
          </div>
          <div style={{ fontSize: '11px', color: 'var(--text-muted)', letterSpacing: '0.1em', marginTop: '10px' }}>
            ON BNB CHAIN
          </div>
        </div>

        <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', justifyContent: 'center' }}>
          <a href={tweetUrl} target="_blank" rel="noopener noreferrer"
            style={{ background: '#000', color: '#fff', border: '1px solid var(--text-muted)', padding: '14px 28px', textDecoration: 'none', fontWeight: '700', fontSize: '13px', letterSpacing: '0.08em', display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-4.714-6.231-5.401 6.231H2.746l7.73-8.835L1.254 2.25H8.08l4.259 5.622 5.905-5.622zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>
            SHARE ON X
          </a>
          <Link href="/bnb"
            style={{ background: 'var(--accent)', color: '#000', padding: '14px 28px', textDecoration: 'none', fontWeight: '700', fontSize: '13px', letterSpacing: '0.08em' }}>
            PLAY NOW →
          </Link>
        </div>
      </main>
    </>
  );
}
