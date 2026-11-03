// ─────────────────────────────────────────────────────────────────────────────────────────────
// A JSON request body, refused if it is big BEFORE it is parsed or stored. Server-side only.
//
// ⛔ WHY (2026-11-03): /launchpad/<chain>/prepare needs no wallet and no payment, and it writes what it is given to disk.
//    `logo` had no length limit and nginx allows 16 MB, so one script, inside every rate limit, could write about 800 MB a
//    minute across the chains and fill the disk in under two hours, stopping the database and every process on the box.
// ⭐ A real launch request is a few hundred bytes: names and links, with the image pinned elsewhere and sent as a URL.
// ─────────────────────────────────────────────────────────────────────────────────────────────
export const MAX_LAUNCH_BODY = 16 * 1024;
export const MAX_LOGO_URL = 2048;

/** { body } or { error, status }. The declared length is checked first, so an honest big request is not even read. */
export async function readSmallJson(req, max = MAX_LAUNCH_BODY) {
  if (Number(req.headers.get('content-length') || 0) > max) return { error: 'request too large', status: 413 };
  let text;
  try { text = await req.text(); } catch (_) { return { error: 'invalid JSON body', status: 400 }; }
  if (text.length > max) return { error: 'request too large', status: 413 };
  try { return { body: JSON.parse(text) }; } catch (_) { return { error: 'invalid JSON body', status: 400 }; }
}
