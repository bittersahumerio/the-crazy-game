// [2026-07-27] Server-side proxy for /api/launch/verify — see ./prepare/route.js for the rationale.
// JSON rather than multipart, otherwise identical: attach the secret, forward, pass the reply back.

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
    body = await req.text();
  } catch (_) {
    return Response.json({ error: 'invalid request body' }, { status: 400 });
  }

  let upstream;
  try {
    upstream = await fetch(`${BACKEND}/api/launch/verify`, {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json', 'x-launch-secret': secret },
    });
  } catch (e) {
    console.error('[launch-proxy] upstream unreachable:', e.message);
    return Response.json({ error: 'launch service unavailable' }, { status: 502 });
  }

  const text = await upstream.text();
  return new Response(text, {
    status: upstream.status,
    headers: { 'content-type': upstream.headers.get('content-type') || 'application/json' },
  });
}
