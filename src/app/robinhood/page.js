'use client';
// /robinhood — every game on the Robinhood Chain deployment (0xB0A4…B70f, 2026-09-25).
//
// Everything that differs from BSC and Arc lives in CHAINS.robinhood, not here:
//   · ETH wraps into WETH, so a game in the chain's own coin takes plain ETH (as BNB does on BSC)
//   · there is no VRF, so Insanity is refused at creation and never appears on a card
//   · names and settled figures come from rh-indexer, asked for with ?chain=robinhood
import GamesList from '@/components/chain/GamesList';

export default function RobinhoodGamesPage() {
  return <GamesList chain="robinhood" />;
}
