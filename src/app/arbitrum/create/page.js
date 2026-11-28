'use client';
// /arbitrum/create — host a game on the Arbitrum One deployment, in ETH, USDC or ARB (launching a coin there comes with
// Clanker). A game in ETH wraps exactly the deposit into WETH inside createGame; Insanity is offered because Arbitrum has VRF.
import CreateGame from '@/components/chain/CreateGame';

export default function ArbitrumCreatePage() {
  return <CreateGame chain="arbitrum" />;
}
