// [2026-08-07] Server-side proxy for releasing an unsigned launch.
//
// /prepare has to draw a vanity key and mint a bot wallet BEFORE the transaction exists — the bot
// is the coin's creator and the mint address goes into the metadata URL. So cancelling at the
// wallet prompt used to burn a ground key and orphan a sidecar the runner then adopts forever.
// The backend reaper reclaims those within a minute; this route just makes it instant, which
// matters because checking Phantom's verdict on prod means cancelling on purpose.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const BACKEND = process.env.BACKEND_INTERNAL_URL || 'http://127.0.0.1:3012';

export async function POST(req) {
  const secret = process.env.LAUNCH_SECRET || '';
  if (!secret) {
    return Response.json({ error: 'launch is not configured on this server' }, { status: 503 });
  }

  let body;
  try {
    body = await req.json();
  } catch (_) {
    return Response.json({ error: 'invalid request body' }, { status: 400 });
  }

  try {
    const upstream = await fetch(`${BACKEND}/api/launch/abandon`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'x-launch-secret': secret },
    });
    const text = await upstream.text();
    return new Response(text, {
      status: upstream.status,
      headers: { 'content-type': upstream.headers.get('content-type') || 'application/json' },
    });
  } catch (e) {
    // Best-effort by design: the reaper is the guarantee, this is only the fast path. Never let a
    // failure here surface over the actual reason the launch stopped (the user's rejection).
    console.error('[abandon-proxy] upstream unreachable:', e.message);
    return Response.json({ reclaimed: false }, { status: 200 });
  }
}
