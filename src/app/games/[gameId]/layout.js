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
// ─────────────────────────────────────────────────────────────────────────────────────────────
const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'https://thecrazygame.fun';
// Server-side, so prefer the backend directly rather than going back out through Cloudflare to our
// own hostname just to read our own data. Falls back to the public base if that ever moves.
const INTERNAL_API = process.env.INTERNAL_API_URL || 'http://127.0.0.1:3002';
const PUBLIC_API = process.env.NEXT_PUBLIC_API_URL || SITE_URL;

async function loadGame(gameId) {
  for (const base of [INTERNAL_API, PUBLIC_API]) {
    try {
      const r = await fetch(`${base}/api/games/${gameId}`, { next: { revalidate: 60 } });
      if (r.ok) return await r.json();
    } catch { /* try the next base */ }
  }
  return null;
}

export async function generateMetadata({ params }) {
  // ⚠️ Next 16: params is a Promise. Reading it synchronously yields undefined and every game
  // would quietly fall back to the inherited metadata — i.e. exactly the bug this file fixes,
  // with no error to notice.
  const { gameId } = await params;
  const g = await loadGame(gameId);

  // ⚠️ Return {} rather than a guess. An unreachable backend must inherit the generic /games
  // metadata, not publish a made-up title for a game we could not read.
  if (!g || !g.name) return {};

  const num = g.game_number ? `Game #${g.game_number}` : 'Game';
  const title = `${g.name} — ${num}`;
  const desc = g.is_active
    ? `${g.name} is live on The Crazy Game. Whoever holds the last bet when the timer runs out takes the pot.`
    : `${g.name} on The Crazy Game. The last bettor took the pot.`;

  // ⚠️ ABSOLUTE URLS ONLY. Unfurlers fetch this themselves and reject a relative path outright —
  // Telegram answers "failed to get HTTP URL content". That was the real cause of the blank launch
  // card, NOT the IPFS gateway (see the note in indexer/src/telegram.js). Our own uploads are
  // stored as "/api/uploads/…" and need the prefix; a launchpad coin's image is already an
  // absolute IPFS URL and is fine as-is.
  let img = g.image_url || null;
  if (img && img.startsWith('/')) img = SITE_URL + img;

  const url = `${SITE_URL}/games/${gameId}`;
  const shared = { title: `${title} | The Crazy Game`, description: desc, ...(img ? { images: [img] } : {}) };

  return {
    // ⚠️ `absolute` on purpose. A plain string here relies on the root layout's
    // title.template ("%s | The Crazy Game") cascading two segments down, and it does not —
    // verified on staging, where the tab read "Pepemon - Game #29" with no site name while
    // og:title (set explicitly) carried it. absolute bypasses template resolution entirely, so the
    // tab and the unfurl cannot drift apart depending on how the ancestors happen to be configured.
    title: { absolute: `${title} | The Crazy Game` },
    description: desc,
    alternates: { canonical: `/games/${gameId}` },
    openGraph: { ...shared, url },
    twitter: { card: 'summary_large_image', ...shared },
  };
}

export default function GameLayout({ children }) {
  return children;
}
