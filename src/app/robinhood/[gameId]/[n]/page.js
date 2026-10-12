'use client';
// /robinhood/v<N>/<id> — a game on one of this chain's EARLIER contracts (contract history, 2026-10-11). ChainGamePage
// reads the version from the first segment; anything else two segments deep is not a game.
import ChainGamePage from '@/components/chain/ChainGamePage';

export default function RobinhoodEarlierGamePage() {
  return <ChainGamePage chain="robinhood" />;
}
