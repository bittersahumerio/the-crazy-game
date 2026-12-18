'use client';
// /bnb/create — host a game on the BSC deployment. The page is a route; the work is in
// components/chain/CreateGame, which /arc/create renders with one different word.
import CreateGame from '@/components/chain/CreateGame';

export default function BnbCreatePage() {
  return <CreateGame chain="bsc" />;
}
