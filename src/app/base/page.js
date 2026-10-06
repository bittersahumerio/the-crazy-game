'use client';
// /base — every game on the Base deployment (0xcF19…b8A9, 2026-10-05).
//
// Everything that differs from the other chains lives in CHAINS.base, not here:
//   · ETH wraps into WETH, so a game in the chain's own coin takes plain ETH (as on Robinhood)
//   · Base HAS Chainlink VRF, so Insanity is offered: the create form asks the contract (vrfAvailable)
//   · names and settled figures come from base-indexer, asked for with ?chain=base
import GamesList from '@/components/chain/GamesList';

export default function BaseGamesPage() {
  return <GamesList chain="base" />;
}
