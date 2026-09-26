'use client';
// /robinhood/<id> — one Robinhood Chain game. Names, bet times, salvations and settled figures come from
// rh-indexer (cursor row 3 in the shared ledger, rows kept apart by contract), asked for with ?chain=robinhood.
import ChainGamePage from '@/components/chain/ChainGamePage';

export default function RobinhoodGamePage() {
  return <ChainGamePage chain="robinhood" />;
}
