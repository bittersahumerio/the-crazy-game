// [2026-08-13] Server-side proxy for BNB coin metadata pinning.
//
// Same shape as cosign/route.js: attach LAUNCH_SECRET, forward, pass the response through. Multipart
// rather than JSON here, because this step carries the image file.
//
// The secret exists only in the server process. A pin endpoint reachable without it would let anyone
// spend our IPFS quota, and a key shipped to the browser is a public key.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const BACKEND = process.env.BACKEND_INTERNAL_URL || 'http://127.0.0.1:3012';

// GET — is pinning configured? The page uses this to say so plainly instead of silently
// substituting a placeholder image, which is exactly the surprise this route exists to end.
export async function GET() {
  try {
    const upstream = await fetch(`${BACKEND}/api/launch-bnb/status`, { cache: 'no-store' });
    const text = await upstream.text();
    return new Response(text, {
      status: upstream.status,
      headers: { 'content-type': upstream.headers.get('content-type') || 'application/json' },
    });
  } catch (e) {
    return Response.json({ pinning: false, error: 'launch service unavailable' }, { status: 502 });
  }
}

export async function POST(req) {
  const secret = process.env.LAUNCH_SECRET || '';
  if (!secret) {
    return Response.json({ error: 'launch is not configured on this server' }, { status: 503 });
  }

  let form;
  try {
    form = await req.formData();
  } catch (_) {
    return Response.json({ error: 'invalid multipart body' }, { status: 400 });
  }

  let upstream;
  try {
    // Passing the FormData straight through lets fetch regenerate a correct boundary; rebuilding
    // the body by hand is how multipart proxies usually break.
    upstream = await fetch(`${BACKEND}/api/launch-bnb/pin`, {
      method: 'POST',
      body: form,
      headers: { 'x-launch-secret': secret },
    });
  } catch (e) {
    console.error('[pin-bnb-proxy] upstream unreachable:', e.message);
    return Response.json({ error: 'launch service unavailable' }, { status: 502 });
  }

  const text = await upstream.text();
  return new Response(text, {
    status: upstream.status,
    headers: { 'content-type': upstream.headers.get('content-type') || 'application/json' },
  });
}
