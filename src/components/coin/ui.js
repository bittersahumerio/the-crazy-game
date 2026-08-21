// Shared styling atoms for the coin page. Kept in one place so the pieces stay visually consistent
// while they get shuffled around — the page is expected to be revised many times before launch.
// Everything reads from the existing theme vars in globals.css; no new palette is introduced.

export const card = {
  background: 'var(--bg-card)',
  border: '1px solid var(--border)',
  borderRadius: '8px',
  padding: '20px',
};

export const label = {
  fontSize: '11px',
  letterSpacing: '0.12em',
  textTransform: 'uppercase',
  color: 'var(--text-muted)',
};

// Digits that sit in columns or tick should not reflow as they change.
export const mono = {
  fontVariantNumeric: 'tabular-nums',
  fontFeatureSettings: '"tnum"',
};

export const h2 = { fontSize: '18px', marginBottom: '16px', color: 'var(--text-primary)' };

// Token amounts arrive as base units, so DECIMALS ARE NOT OPTIONAL — the mint decides them (SOL is
// 9dp, most SPL and every pump.fun coin is 6dp). A default here is how a 1.426 SOL pot first
// rendered as "1,426 SOL". If decimals are unknown, say so rather than guessing.
export function fmtAmount(raw, decimals, maxFrac) {
  if (raw == null || decimals == null) return '—';
  const n = Number(raw) / Math.pow(10, decimals);
  if (!Number.isFinite(n)) return '—';
  // Amounts here span from fractions of a SOL to billions of a memecoin, so a fixed precision is
  // wrong at one end or the other: 2dp turns a 1.426 SOL pot into "1.43", while 6dp on a billion-
  // token pot is noise. Scale the precision to the number.
  const frac = maxFrac != null ? maxFrac
    : n === 0 ? 0
    : Math.abs(n) < 1 ? 6
    : Math.abs(n) < 1000 ? 4
    : 0;
  return n.toLocaleString('en-US', { maximumFractionDigits: frac });
}

export function fmtSol(lamports, maxFrac = 4) {
  if (lamports == null) return '—';
  const n = Number(lamports) / 1e9;
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('en-US', { maximumFractionDigits: maxFrac });
}

export function shortAddr(a, n = 4) {
  if (!a) return '—';
  return a.slice(0, n) + '…' + a.slice(-n);
}

export function fmtClock(secs) {
  if (secs == null) return '—';
  const s = Math.max(0, Math.floor(secs));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const p = (x) => String(x).padStart(2, '0');
  return h > 0 ? `${h}:${p(m)}:${p(sec)}` : `${p(m)}:${p(sec)}`;
}

// Money people recognise. Market cap is the number coins are compared by, so it gets compact
// notation ($32.4K) rather than a wall of digits.
export function fmtUsd(n, compact = true) {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  const v = Number(n);
  if (compact && Math.abs(v) >= 1000) {
    return '$' + v.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 });
  }
  return '$' + v.toLocaleString('en-US', { maximumFractionDigits: v < 1 ? 4 : 2 });
}

export function fmtPct(n) {
  if (n == null || !Number.isFinite(Number(n))) return null;
  const v = Number(n);
  return (v > 0 ? '+' : '') + v.toFixed(1) + '%';
}
