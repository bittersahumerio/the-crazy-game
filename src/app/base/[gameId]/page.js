'use client';
// /base/<id> — one Base game. Names, bet times, salvations (Insanity rolls included) and settled figures come from
// base-indexer (cursor row 4 in the shared ledger, rows kept apart by contract), asked for with ?chain=base.
import ChainGamePage from '@/components/chain/ChainGamePage';

export default function BaseGamePage() {
  return <ChainGamePage chain="base" />;
}
