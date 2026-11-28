'use client';
// /arbitrum/v<N>/<id> — a game on one of this chain's EARLIER contracts (contract history, 2026-10-11). Arbitrum has none
// yet; the route exists so that a future redeploy keeps its old links. Anything else two segments deep is not a game.
import ChainGamePage from '@/components/chain/ChainGamePage';

export default function ArbitrumEarlierGamePage() {
  return <ChainGamePage chain="arbitrum" />;
}
