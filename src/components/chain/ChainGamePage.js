'use client';
// One game on one EVM deployment. The body lives in components/bnb/BnbGameDetail so the COIN PAGE
// can mount the real card instead of a second rebuild of it; this file is page chrome only —
// the navbar, the mainnet warning, the width and the way back.
import { useParams } from 'next/navigation';
import Link from 'next/link';
import Navbar from '@/components/Navbar';
import { ChainBanner } from '@/components/chain/GamesList';
import BnbGameDetail from '@/components/bnb/BnbGameDetail';
import { chainOf } from '@/lib/bnbGame';

export default function ChainGamePage({ chain = 'bsc' }) {
  const params = useParams();
  // ⭐ CONTRACT HISTORY: /arc/v2/3 (app/<chain>/[gameId]/[n]) is game 3 on Arc's EARLIER contract v2; /arc/3 is game 3 on
  //    the current one. Anything else two segments deep is not a game.
  const deep = params.n !== undefined;
  const m = deep ? /^v(\d{1,3})$/.exec(String(params.gameId)) : null;
  const v = m ? Number(m[1]) : null;
  const gameId = deep ? params.n : params.gameId;
  const bad = deep && (!m || !/^[0-9]{1,20}$/.test(String(params.n)) || !chainOf(chain + '@v' + v).game);
  const c = chainOf(chain);

  return (
    <>
      <Navbar />
      <main style={{ maxWidth: '1100px', margin: '0 auto', padding: '40px 24px' }}>
        {/* The staging banner names the contract this page reads: an earlier one for /<chain>/v<N>/<id>. */}
        <ChainBanner chain={v && !bad ? chain + '@v' + v : chain} />
        <Link href={c.home} style={{ color: 'var(--text-muted)', fontSize: '12px', textDecoration: 'none' }}>
          ← all {c.viem.nativeCurrency.symbol} games
        </Link>
        {bad
          ? <p style={{ color: 'var(--text-muted)', padding: '40px 0' }}>There is no such game on {c.label}.</p>
          : <BnbGameDetail gameId={gameId} chain={chain} v={v} />}
      </main>
    </>
  );
}
