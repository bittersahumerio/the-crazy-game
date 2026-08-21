'use client';

// The whole body of this page lives in components/game/GameDetail.js so the coin page can mount the
// REAL card instead of a second rebuild of it that would quietly drift out of step. The move was
// purely mechanical -- no logic changed -- which matters because that component places bets,
// withdraws and claims jackpots.
//
// PROD RAN AN INLINE 60KB COPY OF THIS UNTIL 2026-08-17 while staging used the component, so every
// game-card fix had to be made twice and staging never tested the page prod actually served. The
// only thing the inline copy had that the component did not was the chat, which is why GameDetail
// now takes a `chat` prop -- passed here, NOT on the coin page.
//
// This file is now only page chrome: the navbar and the page's own width and padding.

import { useParams } from 'next/navigation';
import Navbar from '@/components/Navbar';
import GameDetail from '@/components/game/GameDetail';

export default function GamePage() {
  const { gameId } = useParams();

  return (
    <>
      <Navbar />
      <main style={{ maxWidth: '1200px', margin: '0 auto', padding: '40px 24px' }}>
        <GameDetail gameId={gameId} chat />
      </main>
    </>
  );
}
