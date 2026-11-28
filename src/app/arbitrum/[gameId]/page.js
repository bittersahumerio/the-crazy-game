'use client';
// /arbitrum/<id> — one Arbitrum game. Names, bet times, salvations (Insanity rolls included) and settled figures come
// from arbitrum-indexer (cursor row 11 in the shared ledger, rows kept apart by contract), asked for with ?chain=arbitrum.
import ChainGamePage from '@/components/chain/ChainGamePage';

export default function ArbitrumGamePage() {
  return <ChainGamePage chain="arbitrum" />;
}
