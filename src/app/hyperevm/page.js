'use client';
// /hyperevm — every game on the HyperEVM deployment (0xA1e4…6fD4, 2026-10-07).
//
// Everything that differs from the other chains lives in CHAINS.hyperevm, not here:
//   · HYPE wraps into WHYPE, so a game in the chain's own coin takes plain HYPE (as ETH does on Robinhood and Base)
//   · Insanity runs on Pyth Entropy through our adapter: the create form asks the contract (vrfAvailable)
//   · names and settled figures come from hyperevm-indexer, asked for with ?chain=hyperevm
import GamesList from '@/components/chain/GamesList';

export default function HyperevmGamesPage() {
  return <GamesList chain="hyperevm" />;
}
