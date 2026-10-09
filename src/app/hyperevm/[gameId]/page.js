'use client';
// /hyperevm/<id> — one HyperEVM game. Names, bet times, salvations (Insanity rolls included) and settled figures come
// from hyperevm-indexer (cursor row 5 in the shared ledger, rows kept apart by contract), asked for with ?chain=hyperevm.
import ChainGamePage from '@/components/chain/ChainGamePage';

export default function HyperevmGamePage() {
  return <ChainGamePage chain="hyperevm" />;
}
