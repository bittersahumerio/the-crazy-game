'use client';
// /arc — every game on the Arc deployment.
//
// ⚠️ ARC IS NOT A SECOND BNB, and the differences are all in CHAINS.arc rather than here:
//   · USDC is the GAS ASSET and the ERC-20 at once, one balance seen at 18dp and 6dp
//   · so there is nothing to wrap — nativeWrapper is null and a payable call must never be made
//   · there is no VRF, so Insanity is refused at creation and never appears on a card
//   · there is no indexer yet, so a settled game shows a dash rather than a figure it cannot know
import GamesList from '@/components/chain/GamesList';

export default function ArcGamesPage() {
  return <GamesList chain="arc" />;
}
