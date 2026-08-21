// [2026-07-27] Server-side proxy for the launchpad.
//
// /api/launch/prepare on the BACKEND is gated by LAUNCH_SECRET. A browser cannot hold that secret —
// anything shipped to the client is public — so the page posts here instead and this route, which
// runs only on the server, attaches the header and forwards.
//
// The secret is read from LAUNCH_SECRET, deliberately NOT NEXT_PUBLIC_LAUNCH_SECRET: Next only
// inlines NEXT_PUBLIC_* into the client bundle, so this value stays server-side.
//
// This proxy is intentionally dumb: it adds the header and nothing else. Every validation, bound and
// rollback stays in the backend route, which is the only place that can be trusted.

export const runtime = 'nodejs';        // needs Node streams for multipart, not the edge runtime
export const dynamic = 'force-dynamic'; // never cache a launch

const BACKEND = process.env.BACKEND_INTERNAL_URL || 'http://127.0.0.1:3012';

export async function POST(req) {
  const secret = process.env.LAUNCH_SECRET || '';
  // Fail closed and loudly, exactly like the backend: an unconfigured proxy must never look open.
  if (!secret) {
    return Response.json({ error: 'launch is not configured on this server' }, { status: 503 });
  }

  let form;
  try {
    form = await req.formData();
  } catch (_) {
    return Response.json({ error: 'invalid form data' }, { status: 400 });
  }

  let upstream;
  try {
    upstream = await fetch(`${BACKEND}/api/launch/prepare`, {
      method: 'POST',
      body: form,                                  // fetch re-encodes and sets its own boundary
      headers: { 'x-launch-secret': secret },      // content-type deliberately NOT set by hand
    });
  } catch (e) {
    console.error('[launch-proxy] upstream unreachable:', e.message);
    return Response.json({ error: 'launch service unavailable' }, { status: 502 });
  }

  // Pass the backend's status and body through untouched — its 400s carry the actionable messages
  // (name too long, transaction too large, game name already taken) that the form displays.
  const body = await upstream.text();
  return new Response(body, {
    status: upstream.status,
    headers: { 'content-type': upstream.headers.get('content-type') || 'application/json' },
  });
}
