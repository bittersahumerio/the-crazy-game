'use client';
// /robinhood/create — host a game on the Robinhood Chain deployment, on any coin already there (launching a coin is
// not on Robinhood yet). A game in ETH wraps exactly the deposit into WETH inside createGame; it is named through the
// ledger with ?chain=robinhood, like Arc's.
import CreateGame from '@/components/chain/CreateGame';

export default function RobinhoodCreatePage() {
  return <CreateGame chain="robinhood" />;
}
