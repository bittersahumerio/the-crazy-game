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
  const { gameId } = useParams();
  const c = chainOf(chain);

  return (
    <>
      <Navbar />
      <main style={{ maxWidth: '1100px', margin: '0 auto', padding: '40px 24px' }}>
        <ChainBanner chain={chain} />
        <Link href={c.home} style={{ color: 'var(--text-muted)', fontSize: '12px', textDecoration: 'none' }}>
          ← all {c.viem.nativeCurrency.symbol} games
        </Link>
        <BnbGameDetail gameId={gameId} chain={chain} />
      </main>
    </>
  );
}
