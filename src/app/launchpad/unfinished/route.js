// [2026-08-08] Proxy for "did this wallet strand a launch?".
//
// A host who signs #1 and stops owns a real, paid-for coin with no game. Before this existed the
// only way forward was launching again and paying twice. Same shape as the other launchpad proxies:
// attach LAUNCH_SECRET server-side, forward, pass the response through.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const BACKEND = process.env.BACKEND_INTERNAL_URL || 'http://127.0.0.1:3012';

export async function GET(req) {
  const secret = process.env.LAUNCH_SECRET || '';
  if (!secret) return Response.json({ error: 'launch is not configured on this server' }, { status: 503 });

  const wallet = new URL(req.url).searchParams.get('wallet');
  if (!wallet) return Response.json({ error: 'wallet is required' }, { status: 400 });

  try {
    const upstream = await fetch(`${BACKEND}/api/launch/unfinished/${encodeURIComponent(wallet)}`, {
      headers: { 'x-launch-secret': secret },
    });
    const text = await upstream.text();
    return new Response(text, {
      status: upstream.status,
      headers: { 'content-type': upstream.headers.get('content-type') || 'application/json' },
    });
  } catch (e) {
    // Never block the launch page on this check — a host with nothing stranded is the normal case.
    console.error('[unfinished-proxy] upstream unreachable:', e.message);
    return Response.json({ unfinished: [] }, { status: 200 });
  }
}
