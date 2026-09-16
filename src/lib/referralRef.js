'use client';
// ─────────────────────────────────────────────────────────────────────────────────────────────
// Referral links, for every chain, in one place.
//
// ⛔ TWO KINDS OF CODE, TWO SLOTS. A Solana code is the first 8 characters of a base58 wallet; an EVM code is a
//    full 0x address (backend routes/bnb.js: eight hex characters would pay a stranger one time in 16 million).
//    Both arrive as ?ref=. This used to store ANY ref as Solana's `referral_code`, so an Arc link sat in the
//    Solana slot — first visit wins there, so it blocked a later genuine Solana referral — and was then spent on
//    the visitor's first Solana bet as an invalid code, while the Arc referral it was meant to be was lost.
//
// ⭐ BOTH SLOTS KEEP THE FIRST LINK, as Solana always has: a later link does not take a referral from whoever
//    brought the visitor. Each is cleared once it is spent.
//
// ⭐ AN EVM REF IS SPENT WHEN AN EVM WALLET CONNECTS, ANYWHERE (lib/evmWallet.js). It used to be spent only on a
//    game page, so a referred visitor who launched a coin or hosted a game — the biggest fees — was never bound.
// ─────────────────────────────────────────────────────────────────────────────────────────────

const EVM_KEY = 'bnb_ref';
const SOL_KEY = 'referral_code';
const EVM_RE = /^0x[0-9a-fA-F]{40}$/;
const SOL_RE = /^[1-9A-HJ-NP-Za-km-z]{8,44}$/;
const API = process.env.NEXT_PUBLIC_API_URL || '';

const get = (k) => { try { return window.localStorage.getItem(k); } catch (_) { return null; } };
const set = (k, v) => { try { window.localStorage.setItem(k, v); } catch (_) { /* private mode */ } };
const del = (k) => { try { window.localStorage.removeItem(k); } catch (_) { /* private mode */ } };

/** Remember a ?ref= value in the slot its format belongs to. First link wins. */
export function captureRef(ref) {
  const r = String(ref || '').trim();
  if (EVM_RE.test(r)) {
    if (!get(EVM_KEY)) set(EVM_KEY, r.toLowerCase());
    // An Arc link stored in Solana's slot by the old capture is not a Solana code: clear it.
    const sol = get(SOL_KEY);
    if (sol && EVM_RE.test(sol)) del(SOL_KEY);
  } else if (SOL_RE.test(r)) {
    if (!get(SOL_KEY)) set(SOL_KEY, r);
  }
}

/**
 * Bind this EVM wallet to whoever referred it, once. The server is first-write-wins (referee_wallet is the key),
 * so the slot is cleared BEFORE the request: a slow or failed request cannot fire again on every reconnect.
 */
export function spendEvmRef(account) {
  if (!account || !EVM_RE.test(account)) return;
  const ref = get(EVM_KEY);
  if (!ref || !EVM_RE.test(ref)) return;
  del(EVM_KEY);
  if (ref === account.toLowerCase()) return;              // nobody refers themselves
  fetch(API + '/api/bnb/referral', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ wallet: account, ref }),
  }).catch(() => {});
}
