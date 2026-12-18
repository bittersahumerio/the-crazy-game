'use client';
// /bnb — every game on the BSC deployment.
//
// ⭐ THE PAGE IS A ROUTE, NOT A COPY. Everything here lives in components/chain/GamesList, which
// /arc renders with one different word. Before this, adding a second chain meant duplicating about
// 3,000 lines across /bnb — the failure CrazyGame.sol warns about for its own source, and which is
// no less real for being in a frontend.
import GamesList from '@/components/chain/GamesList';

export default function BnbGamesPage() {
  return <GamesList chain="bsc" />;
}
