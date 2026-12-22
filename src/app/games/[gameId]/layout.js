// ─────────────────────────────────────────────────────────────────────────────────────────────
// [meta] PER-GAME METADATA — why this file exists at all.
//
// `page.js` in this folder is a CLIENT component ('use client'), and a client component cannot
// export `metadata` — Next only reads it from server components. So every /games/<id> URL silently
// inherited /games/layout.js wholesale and announced itself as "Active games | The Crazy Game",
// with the generic site image. Not just the browser tab: openGraph and twitter come from the same
// place, so every game link ever shared in Telegram, X or Discord unfurled as the games LIST.
//
// A layout is the smallest fix: it is a server component by default, it runs for this segment only,
// and page.js renders inside it untouched.
//
// ⭐ 2026-12-22: the title, the words and the card now come from lib/preview.js, shared with every
// coin page and every EVM game page. Before that this one showed the coin's bare picture (or nothing:
// game #43 had none) and never the pot. What it learned is kept there: absolute image addresses only
// (Telegram refuses a relative one), and an unreadable game inherits the generic card, never a guess.
// ─────────────────────────────────────────────────────────────────────────────────────────────
import { solGameMetadata } from '@/lib/preview';

export async function generateMetadata({ params }) { return solGameMetadata(params); }

export default function GameLayout({ children }) {
  return children;
}
