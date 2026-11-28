'use client';
// /arbitrum — every game on the Arbitrum One deployment (0x5E79…804B, 2026-11-15).
//
// Everything that differs from the other chains lives in CHAINS.arbitrum, not here:
//   · ETH wraps into WETH, so a game in the chain's own coin takes plain ETH (as on Base)
//   · Arbitrum HAS Chainlink VRF, so Insanity is offered: the create form asks the contract (vrfAvailable)
//   · names and settled figures come from arbitrum-indexer, asked for with ?chain=arbitrum
import GamesList from '@/components/chain/GamesList';

export default function ArbitrumGamesPage() {
  return <GamesList chain="arbitrum" />;
}
