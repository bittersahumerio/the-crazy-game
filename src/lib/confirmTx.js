// ─────────────────────────────────────────────────────────────────────────────────────────────
// One confirmation poller for every send path. There were FIVE copies of this loop (game detail,
// launch x2, create, profile x2) and they had already drifted; this is the single implementation.
//
// ⭐ BOUND BY BLOCK HEIGHT, NOT WALL CLOCK. A blockhash lives 150 SLOTS — the number of SECONDS that
// buys is not a constant. When Solana halved slot time (400ms -> 200ms) the wall-clock life of a
// blockhash halved with it, so every fixed `Date.now() + 60000` deadline started spending its second
// half polling for a transaction that could no longer land, then reporting a "timeout".
//
// ⭐ PAST lastValidBlockHeight THE TRANSACTION IS DEAD, NOT PENDING. That is a strictly better answer
// than "it may still have landed, check before retrying": the user can just retry, and we can say so.
//
// ⚠️ The wall-clock value here is a BACKSTOP for a broken getBlockHeight, never the primary bound.
// Without lastValidBlockHeight we fall back to the old behaviour rather than guessing.
//
// ⚠️ HTTP polling, not WebSocket: the frontend RPC proxy has no WS, so anchor's own confirmation
// false-fails on transactions that actually landed.
// ─────────────────────────────────────────────────────────────────────────────────────────────

const POLL_MS = 2000;
const BACKSTOP_MS = 180000;

export async function confirmSignature(connection, sig, opts = {}) {
  const { lastValidBlockHeight = null, label = 'Transaction' } = opts;
  const backstop = Date.now() + BACKSTOP_MS;

  while (Date.now() < backstop) {
    await new Promise((r) => setTimeout(r, POLL_MS));

    const st = (await connection.getSignatureStatuses([sig])).value[0];
    if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) {
      if (st.err) throw new Error(label + ' failed: ' + JSON.stringify(st.err));
      return sig;
    }

    if (lastValidBlockHeight != null) {
      let h = null;
      try { h = await connection.getBlockHeight('confirmed'); } catch (e) { /* bad read: keep polling */ }
      if (h !== null && h > lastValidBlockHeight) {
        throw new Error(label + ' expired before it landed — nothing was charged, please try again');
      }
    }
  }
  throw new Error(label + ': confirmation timed out — it may still have landed, check before retrying');
}
