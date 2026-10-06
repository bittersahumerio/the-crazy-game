'use client';
// /base/create — host a game on the Base deployment, in ETH or USDC (launching a coin on Base comes with Clanker). A
// game in ETH wraps exactly the deposit into WETH inside createGame; Insanity is offered because Base has VRF.
import CreateGame from '@/components/chain/CreateGame';

export default function BaseCreatePage() {
  return <CreateGame chain="base" />;
}
