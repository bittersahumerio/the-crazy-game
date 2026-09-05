// [2026-09-05] /c/<code> — the short link for pump.fun callouts.
//
// ⭐ WHY IT EXISTS: callout posts allow links but they are NOT CLICKABLE, so a reader retypes or
// copies what they see. That makes the URL itself the attribution mechanism, and it has to survive
// being typed by hand. `thecrazygame.fun/games/42?src=c42` does not; `thecrazygame.fun/c/42` does.
//
// ⭐ RECORDED SERVER-SIDE, then redirected to a CLEAN url. The client-side SourceTracker needs JS to
// run and dedupes per session, neither of which is wanted here: a callout visit is worth counting
// even from someone who bounces, and the visitor should not be looking at a tagging parameter.
//
// ⚠️ SO THIS COUNTS HITS, NOT UNIQUE PEOPLE. A refresh counts twice. That is the honest reading of
// the number and it must be described that way wherever it is shown.
//
// The code is <game number><optional suffix>, so several callouts can point at one game and still be
// told apart:  /c/42 -> game 42, tag c42   ·   /c/42b -> game 42, tag c42b
const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';

export const dynamic = 'force-dynamic';   // never cache a redirect whose whole job is to count

export async function GET(req, { params }) {
  const raw = String((await params).code || '');
  const site = new URL(req.url).origin;

  // Leading digits are the game number; the whole code becomes the tag.
  const m = /^(\d{1,6})([a-zA-Z0-9]{0,8})$/.exec(raw);
  if (!m) {
    // A mistyped code is not a dead end — send them to the games list rather than an error page.
    return Response.redirect(site + '/games', 302);
  }
  const gameNumber = m[1];
  const tag = ('c' + raw).slice(0, 64);

  // ⛔ Never let the counter break the link. If tracking fails the visitor still arrives; a lost row
  // is a lost row, a failed redirect is a lost person.
  try {
    await fetch(API_URL + '/api/platform/track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: tag }),
      cache: 'no-store',
    });
  } catch (_) { /* deliberately ignored */ }

  return Response.redirect(site + '/games/' + gameNumber, 302);
}
