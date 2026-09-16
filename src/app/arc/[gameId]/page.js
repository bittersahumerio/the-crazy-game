'use client';
// /arc/<id> — one Arc game.
//
// Names, bet times, salvations and settled figures come from the Arc indexer (arc-indexer, its own
// cursor row in the shared ledger, rows kept apart by contract), asked for with ?chain=arc. Games that
// predate that indexer have no ledger rows, and the card falls back to what the chain itself knows.
import ChainGamePage from '@/components/chain/ChainGamePage';

export default function ArcGamePage() {
  return <ChainGamePage chain="arc" />;
}
