'use client';
// /arc/create — host a game on the Arc deployment.
//
// ⚠️ Two things behave differently here and both are handled inside the component, from CHAINS.arc:
//   · there is no indexer on Arc, so a game is NOT named through the ledger — naming it would file
//     it under the BNB contract, which is worse than leaving it unnamed
//   · USDC is the gas asset and the ERC-20 at once, so nothing is ever wrapped and a payable
//     createGame is never attempted
import CreateGame from '@/components/chain/CreateGame';

export default function ArcCreatePage() {
  return <CreateGame chain="arc" />;
}
