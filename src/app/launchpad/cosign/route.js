// [2026-08-06] Server-side proxy for the launch co-signature step.
//
// The wallet signs first now, then the transaction comes back here to be co-signed by the mint.
// That order is the whole point: Phantom appends Lighthouse assertion instructions while signing,
// and appending invalidates any signature already on the message. Pre-signing with the mint made
// Lighthouse impossible, so Phantom blocked every launch as unguaranteeable.
//
// Same shape as prepare/route.js: attach LAUNCH_SECRET, forward, pass the response through. JSON
// rather than multipart here — there is no file at this step.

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

  let upstream;
  try {
    upstream = await fetch(`${BACKEND}/api/launch/cosign`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'x-launch-secret': secret },
    });
  } catch (e) {
    console.error('[cosign-proxy] upstream unreachable:', e.message);
    return Response.json({ error: 'launch service unavailable' }, { status: 502 });
  }

  // Pass status and body through untouched — a 410 here means "start again", and the page relies
  // on the backend's wording to say so.
  const text = await upstream.text();
  return new Response(text, {
    status: upstream.status,
    headers: { 'content-type': upstream.headers.get('content-type') || 'application/json' },
  });
}
