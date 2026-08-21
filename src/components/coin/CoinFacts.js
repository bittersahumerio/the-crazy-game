'use client';

// The token card answers "is this thing alive, and how big is it?" and then gets out of the way.
//
// It shows MARKET CAP, not price-per-token. A pump.fun coin prices around 3e-8 SOL, which rendered
// as "3.210e-8 SOL / token" — scientific notation is developer output, not something anyone reads.
// Market cap in dollars is how coins are actually compared, and it is what pump.fun shows too.

import { useEffect, useRef } from 'react';
import { label, mono, fmtUsd, fmtPct } from './ui';

// Deliberately small. The chart answers "is this alive and which way is it going?" — it is not
// trying to be a trading view, and the link out covers anyone who wants one.
function Sparkline({ points, up }) {
  const ref = useRef(null);
  useEffect(() => {
    const c = ref.current;
    if (!c || !c.getContext || !points || points.length < 2) return;
    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = c.clientWidth, h = 48;
      c.width = w * dpr; c.height = h * dpr;
      const x = c.getContext('2d');
      x.setTransform(dpr, 0, 0, dpr, 0, 0);
      x.clearRect(0, 0, w, h);
      const vals = points.map((p) => p.c);
      const lo = Math.min(...vals), hi = Math.max(...vals);
      const span = hi - lo || hi || 1;
      const px = (i) => (i / (points.length - 1)) * (w - 2) + 1;
      const py = (v) => h - 5 - ((v - lo) / span) * (h - 12);
      const accent = up ? '#00ff88' : '#ff3333';

      const g = x.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, accent + '38'); g.addColorStop(1, accent + '00');
      x.beginPath(); x.moveTo(px(0), py(vals[0]));
      vals.forEach((v, i) => x.lineTo(px(i), py(v)));
      x.lineTo(px(vals.length - 1), h); x.lineTo(px(0), h); x.closePath();
      x.fillStyle = g; x.fill();

      x.beginPath();
      vals.forEach((v, i) => (i ? x.lineTo(px(i), py(v)) : x.moveTo(px(i), py(v))));
      x.strokeStyle = accent; x.lineWidth = 1.5; x.lineJoin = 'round'; x.stroke();

      x.beginPath();
      x.arc(px(vals.length - 1), py(vals[vals.length - 1]), 2.5, 0, Math.PI * 2);
      x.fillStyle = accent; x.fill();
    };
    draw();
    window.addEventListener('resize', draw);
    return () => window.removeEventListener('resize', draw);
  }, [points, up]);

  if (!points || points.length < 2) return null;
  return <canvas ref={ref} style={{ display: 'block', width: '100%', height: '48px', marginTop: '10px' }}
                 aria-label={points.length + '-day price history'} />;
}

// `compact` lays the same facts out ACROSS instead of DOWN, for the header band beside the coin's
// identity. That band is short and wide — dropping the tall card into it leaves a hole under the
// identity strip — so the shape of the slot picks the variant, not the other way round.
export default function CoinFacts({ coin, mint, compact = false }) {
  if (!coin) {
    if (compact) return null;   // nothing to say about a tokenless game up in the header
    return (
      <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: '8px', padding: '20px' }}>
        <h2 style={{ fontSize: '18px', marginBottom: '12px' }}>THE TOKEN</h2>
        <div style={{ fontSize: '14px', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
          This game runs on an existing token rather than a launchpad coin, so there is no bonding
          curve, no creator rewards and no bot.
        </div>
      </div>
    );
  }

  const hist = coin.history || [];
  // With no 24h figure from the price source, derive the direction from the series we do have —
  // otherwise a coin with a real chart would show no trend at all.
  const derived = hist.length >= 2
    ? ((hist[hist.length - 1].c - hist[0].c) / (hist[0].c || 1)) * 100
    : null;
  const changeVal = coin.priceChange24h != null ? coin.priceChange24h : derived;
  const change = fmtPct(changeVal);
  const changeLabel = coin.priceChange24h != null ? '24h' : (hist.length ? hist.length + 'd' : '');
  const up = changeVal == null || changeVal >= 0;

  if (compact) {
    return (
      <div style={{
        background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: '8px',
        padding: '12px 16px', display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap',
      }}>
        <div style={{ flex: 'none' }}>
          <div style={{ ...label }}>Market cap</div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px' }}>
            <span style={{ ...mono, fontFamily: 'var(--font-display)', fontSize: '24px', lineHeight: 1.1 }}>
              {fmtUsd(coin.marketCapUsd)}
            </span>
            {change ? (
              <span style={{ ...mono, fontSize: '12px', color: up ? 'var(--accent)' : 'var(--accent-red)' }}>
                {change}{changeLabel ? ' · ' + changeLabel : ''}
              </span>
            ) : null}
          </div>
        </div>

        {/* The chart earns its place by answering "is this alive?" at a glance — it is not trying to
            be a trading view, which is what the link out is for. */}
        <div style={{ flex: '1 1 120px', minWidth: '100px' }}>
          <Sparkline points={hist} up={up} />
        </div>

        <div style={{ flex: 'none', textAlign: 'right', display: 'grid', gap: '3px' }}>
          {coin.graduated ? (
            <span style={{ ...mono, fontSize: '12px', color: 'var(--status-warn-fg)' }}>Graduated</span>
          ) : (
            <span style={{ ...mono, fontSize: '12px' }}>
              {coin.graduationPct != null ? coin.graduationPct.toFixed(1) : '—'}% to graduation
            </span>
          )}
          {coin.liquidityUsd != null ? (
            <span style={{ ...mono, fontSize: '11.5px', color: 'var(--text-secondary)' }}>
              {fmtUsd(coin.liquidityUsd)} liquidity
            </span>
          ) : null}
          <a href={coin.dexUrl || coin.pumpUrl} target="_blank" rel="noopener noreferrer"
             style={{ fontSize: '11px', color: 'var(--text-muted)', textDecoration: 'none' }}>
            {coin.graduated && coin.dexUrl ? 'chart ↗' : 'pump.fun ↗'}
          </a>
        </div>
      </div>
    );
  }

  return (
    <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: '8px', padding: '20px' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '10px', marginBottom: '14px' }}>
        <h2 style={{ fontSize: '18px' }}>THE COIN</h2>
        <a href={coin.dexUrl || coin.pumpUrl} target="_blank" rel="noopener noreferrer"
           style={{ fontSize: '12px', color: 'var(--text-muted)', textDecoration: 'none' }}>
          {coin.graduated && coin.dexUrl ? 'chart ↗' : 'pump.fun ↗'}
        </a>
      </div>

      <div style={{ ...label }}>Market cap</div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px', flexWrap: 'wrap' }}>
        <div style={{ ...mono, fontFamily: 'var(--font-display)', fontSize: '30px', lineHeight: 1.1, letterSpacing: '0.02em' }}>
          {fmtUsd(coin.marketCapUsd)}
        </div>
        {change ? (
          <span style={{
            ...mono, fontSize: '13px',
            color: up ? 'var(--accent)' : 'var(--accent-red)',
          }}>
            {change}{changeLabel ? ' · ' + changeLabel : ''}
          </span>
        ) : null}
      </div>

      <Sparkline points={hist} up={up} />

      {coin.graduated ? (
        <div style={{
          marginTop: '16px', fontSize: '13.5px', color: 'var(--text-secondary)', lineHeight: 1.5,
          padding: '10px 12px', borderRadius: '6px',
          background: 'var(--status-warn-bg)',
        }}>
          <strong style={{ color: 'var(--status-warn-fg)' }}>Graduated.</strong>{' '}
          This coin filled its bonding curve and trades on the open market now.
        </div>
      ) : (
        <div style={{ marginTop: '18px' }}>
          <div style={{ ...label, marginBottom: '6px' }}>
            Bonding curve to graduation — {coin.graduationPct != null ? coin.graduationPct.toFixed(1) : '—'}%
          </div>
          <div style={{ height: '6px', borderRadius: '3px', background: 'var(--border)', overflow: 'hidden' }}>
            <div style={{
              height: '100%', background: 'var(--accent)',
              width: Math.max(1, Math.min(100, coin.graduationPct || 0)) + '%',
            }} />
          </div>
        </div>
      )}

      <div style={{ marginTop: '16px', paddingTop: '14px', borderTop: '1px solid var(--border)', display: 'grid', gap: '10px' }}>
        {coin.liquidityUsd != null ? (
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '10px' }}>
            <span style={label}>Liquidity</span>
            <span style={{ ...mono, fontSize: '13px' }}>{fmtUsd(coin.liquidityUsd)}</span>
          </div>
        ) : null}
        <div>
          <div style={label}>Mint</div>
          <div style={{ ...mono, fontSize: '11.5px', color: 'var(--text-secondary)', wordBreak: 'break-all' }}>
            {mint}
          </div>
        </div>
      </div>
    </div>
  );
}
