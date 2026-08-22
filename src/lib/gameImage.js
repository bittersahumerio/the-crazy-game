// ─────────────────────────────────────────────────────────────────────────────────────────────
// Which URL should a game's picture actually load from?
//
// ⛔ NEVER POINT A BROWSER AT A PUBLIC IPFS GATEWAY. A coin launched through /launch gets its
// image_url from pump.fun metadata, which is a raw https://ipfs.io/ipfs/<cid> link. That URL can be
// perfectly healthy from our server and still not render for a visitor: ipfs.io rate-limits
// browsers, some networks block it outright, and — as routes/coin.js puts it — "some of this
// audience cannot reach pump.fun at all". THE ENGINE lost its picture this way on 2026-08-22 while
// the exact same CID returned a valid 337KB JPEG from the box in 0.1s.
//
// routes/coin.js already solved this for the coin page: GET /api/coin/:mint/image fetches the
// picture server-side, validates the content type, caches it for an hour and serves it from our own
// origin. The game page simply was not using it. Same fix, same endpoint.
//
// ⭐ A HOST-UPLOADED IMAGE STILL WINS. It is same-origin already and it is the host's deliberate
// choice; the coin's own artwork is only the fallback.
// ─────────────────────────────────────────────────────────────────────────────────────────────
export function gameImageSrc(game, tokenInfo, apiUrl = '') {
  if (!game) return null;

  // 1. A custom upload (/api/uploads/<gameId>.jpg) — already ours, already reliable.
  const uploaded = game.image_url;
  if (uploaded && uploaded.startsWith('/')) return uploaded;

  // 2. The coin's artwork, through our own proxy rather than whatever gateway the metadata named.
  if (game.token_mint) return apiUrl + '/api/coin/' + game.token_mint + '/image';

  // 3. Nothing to proxy: fall back to whatever we were given. The caller's onError handler still
  //    swaps in the letter badge if this fails to load.
  return uploaded || (tokenInfo && tokenInfo.image) || null;
}
