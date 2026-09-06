// [2026-09-05] /c/<code> — the short link for pump.fun callouts and X posts.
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
// told apart:  /c/42 -> game 42, tag c42   ·   /c/42x -> game 42, tag c42x (the X post)
const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';

export const dynamic = 'force-dynamic';   // never cache a redirect whose whole job is to count

// ⛔⛔ [2026-09-06] LINK PREVIEWS WOULD OTHERWISE READ AS TRAFFIC.
// The moment this URL goes in an X post, X fetches it to build the preview card. So do Telegram,
// Discord, Slack and every link-safety scanner that sees the post. None of them is a person, and
// with no filter they land in visit_sources looking exactly like someone who read the post and
// typed the link. On a channel whose whole question is "did ANYONE come", three crawler hits read
// as traction that does not exist.
//
// ⭐ They are RECORDED, not dropped, under a `.bot` suffix: a crawler hit is proof the link in the
// post actually resolves, which is worth knowing on its own. It just is not a visitor.
//
// ⚠️ `curl` IS IN THIS LIST ON PURPOSE, so my own probes stop polluting the counts. The consequence
// is that verifying this route with a plain `curl` will now (correctly) record nothing under the
// human tag — pass a browser user-agent when probing, or read the `.bot` row instead.
const BOT_UA = /bot|crawler|spider|crawl|preview|fetch|curl|wget|python-requests|axios|headless|scrapy|monitor|uptime|slurp|facebookexternalhit|whatsapp|telegram|discord|slack|embedly|quora link preview|vkshare|applebot|bytespider|petalbot/i;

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

  // No user-agent at all is a bot too. A browser always sends one.
  const ua = req.headers.get('user-agent') || '';
  const isBot = !ua || BOT_UA.test(ua);
  const tag = ('c' + raw + (isBot ? '.bot' : '')).slice(0, 64);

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
