'use client';
// ─────────────────────────────────────────────────────────────────────────────────────────────
// CurveChart — the chart of a coin on OUR LAUNCHPAD (TcgLaunchpad, Arbitrum One), 2026-11-26. DexScreener does not
// list a bonding curve, so the coin page draws its own, from /launchpad/arbitrum/trades (the launchpad's own Created
// and Trade events, scanned and cached on the server).
//
// ⭐ MARKET CAP IN US DOLLARS (operator, 2026-11-26: "Chart has to be against USD - it's an industry standard"), each
//    point at the ETH/USD price IN FORCE AT ITS TRADE (Chainlink's feed, read by the route), never today's price for
//    the past. Market cap in ETH = the curve's price × the 1B supply = vEth × SUPPLY / vToken, off each Trade event
//    (the reserves AFTER that trade); the first point is the launch, at the launchpad's virtual reserves.
// ⭐ A STEP LINE: the curve's price moves only when someone trades, so between trades the line is flat. Its last step
//    is NOW at today's ETH price, so the end of the line is what the coin is worth today.
// ⭐ BUYS FILLED, SALES HOLLOW, so the two read apart without colour. The trades table under the chart lists every
//    number the chart shows (the hover only adds convenience), and the arrow keys walk the points.
// ⚠️ If no dollar price can be had at all (the feed unreachable and nothing cached), the chart falls back to ETH and
//    says so.
// ─────────────────────────────────────────────────────────────────────────────────────────────
import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { fmt } from '@/lib/bnbGame';
import { SUPPLY } from '@/lib/tcgLaunchpad';

const PLOT_H = 220;
const AXIS_H = 24;
const PAD = { l: 6, r: 64, t: 12 };
const RANGES = [['1H', 3600], ['6H', 21600], ['1D', 86400], ['ALL', 0]];
const TABLE_STEP = 25;
const MAX_DOTS = 150;

const mcapWei = (vEth, vTok) => (BigInt(vEth) * SUPPLY) / BigInt(vTok);
const asEth = (wei) => Number(wei) / 1e18;
const short = (a) => `${String(a).slice(0, 6)}…${String(a).slice(-4)}`;
/** Dollars for reading: $1.23M, $12,345, $2,376, $0.85, $0.00123. */
const usd = (x) => (x >= 1e6 ? '$' + (x / 1e6).toFixed(2) + 'M'
  : x >= 1000 ? '$' + Math.round(x).toLocaleString('en-US')
  : x >= 1 ? '$' + x.toFixed(2)
  : '$' + x.toPrecision(3));

/** Decimals a tick step needs: 0.25 → 2, 0.5 → 1, 20 → 0. */
function decOf(m) {
  const p = 10 ** Math.floor(Math.log10(m));
  return Math.max(0, -Math.floor(Math.log10(m)) + (String(+(m / p).toFixed(6)).includes('.') ? 1 : 0));
}
/** Clean y ticks: steps of 1, 2, 2.5 or 5 × 10^k, about `count` of them, labelled by `label(v, step)`. */
function yTicks(min, max, label, count = 4) {
  const raw = (max - min) / count;
  const p = 10 ** Math.floor(Math.log10(raw));
  const m = [1, 2, 2.5, 5, 10].find((x) => x * p >= raw) * p;
  const out = [];
  for (let v = Math.ceil(min / m) * m; v <= max + m * 1e-9; v += m) out.push({ v, label: label(v, m) });
  return out;
}
const ethTick = (v, m) => v.toFixed(decOf(m));
/** In full under $10,000, then K and M (one style per axis, set by its top). */
const usdTick = (top) => (v, m) => {
  const [u, s] = top >= 1e6 ? [1e6, 'M'] : top >= 1e4 ? [1e3, 'K'] : [1, ''];
  const d = decOf(m / u);
  return '$' + (v / u).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) + s;
};

const TIME_STEPS = [10, 30, 60, 300, 900, 1800, 3600, 10800, 21600, 43200, 86400, 172800, 604800, 2592000];
/** Time ticks on the viewer's clock: the smallest step that leaves room (~90px) between labels. */
function xTicks(t0, t1, plotW) {
  const most = Math.max(2, Math.floor(plotW / 90));
  const step = TIME_STEPS.find((s) => (t1 - t0) / s <= most) || TIME_STEPS[TIME_STEPS.length - 1];
  const off = -new Date().getTimezoneOffset() * 60;
  const out = [];
  for (let t = Math.ceil((t0 + off) / step) * step - off; t <= t1; t += step) {
    const d = new Date(t * 1000);
    const label = step >= 86400 ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
      : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', ...(step < 60 ? { second: '2-digit' } : {}) });
    out.push({ t, label });
  }
  return out;
}

const when = (t) => new Date(t * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });

export default function CurveChart({ token, symbol, lp, refreshKey, explorer }) {
  const [data, setData] = useState(null);          // the route's answer
  const [loading, setLoading] = useState(false);
  const [loadErr, setLoadErr] = useState('');
  const [range, setRange] = useState(RANGES.length - 1);   // ALL
  const [active, setActive] = useState(null);      // index into the visible points
  const [shown, setShown] = useState(TABLE_STEP);
  const [width, setWidth] = useState(640);
  // ⚠️ A CALLBACK REF, not an effect: the chart's box appears only once the trades are in, and an effect keyed on the
  //    data could run before it existed and never measure it (a phone kept the 640px default, 2026-11-26).
  const ro = useRef(null);
  const box = useCallback((el) => {
    if (ro.current) { ro.current.disconnect(); ro.current = null; }
    if (!el) return;
    const w0 = Math.floor(el.getBoundingClientRect().width);
    if (w0 > 0) setWidth(w0);
    if (typeof ResizeObserver === 'undefined') return;
    ro.current = new ResizeObserver((es) => { const w = Math.floor(es[0].contentRect.width); if (w > 0) setWidth(w); });
    ro.current.observe(el);
  }, []);
  useEffect(() => () => { if (ro.current) ro.current.disconnect(); }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch('/launchpad/arbitrum/trades?token=' + token);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'the trades could not be read');
      setData(j); setLoadErr('');
    } catch (e) {
      setLoadErr(String(e.message || e));
    } finally { setLoading(false); }
  }, [token]);
  useEffect(() => {
    load();
    const t = setInterval(load, 20000);
    return () => clearInterval(t);
  }, [load, refreshKey]);

  // Every point in time order: the launch at the virtual reserves, each trade's reserves after it, and NOW. Each point's
  // dollar price is the one of its own moment; NOW is today's.
  const series = useMemo(() => {
    if (!data || !data.created || !lp || !lp.vEth) return null;
    const pts = [{ t: data.created.t, mc: mcapWei(lp.vEth, lp.vTok), px: data.created.usd, kind: 'launch' }];
    for (const x of data.trades) pts.push({ t: x.t, mc: mcapWei(x.vEth, x.vTok), px: x.usd, kind: x.buy ? 'buy' : 'sell', x });
    const last = pts[pts.length - 1];
    const now = Math.max(data.now, last.t);
    pts.push({ t: now, mc: last.mc, px: data.ethUsd != null ? data.ethUsd : last.px, kind: 'now' });
    // A missing price (a trade read before the feed had one) borrows today's; with no price anywhere, the chart is in ETH.
    const inUsd = pts.every((p) => p.px != null || data.ethUsd != null);
    for (const p of pts) {
      p.price = p.px != null ? p.px : data.ethUsd;
      p.val = inUsd ? asEth(p.mc) * p.price : asEth(p.mc);
    }
    return { pts, inUsd, now };
  }, [data, lp]);

  const view = useMemo(() => {
    if (!series) return null;
    const { pts, now } = series;
    const first = pts[0].t;
    const span = RANGES[range][1];
    let t0 = span ? Math.max(now - span, first) : first;
    const t1 = Math.max(now, t0 + 60);
    if (t1 - t0 < 60) t0 = t1 - 60;
    const lead = [...pts].reverse().find((p) => p.t < t0) || null;
    const vis = pts.filter((p) => p.t >= t0);
    const all = (lead ? [lead] : []).concat(vis).map((p) => p.val);
    let lo = Math.min(...all), hi = Math.max(...all);
    const pad = (hi - lo) * 0.12 || hi * 0.04 || 0.01;
    lo -= pad; hi += pad;
    return { t0, t1, lead, vis, lo, hi };
  }, [series, range]);

  const plotW = Math.max(120, width - PAD.l - PAD.r);
  const X = (t) => PAD.l + ((t - view.t0) / (view.t1 - view.t0)) * plotW;
  const Y = (v) => PAD.t + (1 - (v - view.lo) / (view.hi - view.lo)) * PLOT_H;

  const path = useMemo(() => {
    if (!view) return '';
    const startT = view.lead ? view.t0 : view.vis[0].t;
    let d = `M${X(startT).toFixed(1)},${Y((view.lead || view.vis[0]).val).toFixed(1)}`;
    for (const p of view.vis) d += `H${X(p.t).toFixed(1)}V${Y(p.val).toFixed(1)}`;
    return d;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, width]);

  useEffect(() => { setActive(null); }, [range, data]);

  if (!data && !loadErr) return <div style={card}><span style={label}>CHART</span><div style={muted}>Reading the trades…</div></div>;
  if (!data || !series) {
    return <div style={card}><span style={label}>CHART</span><div style={muted}>{loadErr || 'No trades read yet. Check back in a moment.'}</div></div>;
  }

  const { pts, inUsd } = series;
  const nowP = pts[pts.length - 1];
  const launchP = pts[0];
  const show = (v) => (inUsd ? usd(v) : `${v.toFixed(4)} ETH`);
  const change = (nowP.val / launchP.val - 1) * 100;
  const up = change >= 0;
  const top = Math.max(Math.abs(view.hi), Math.abs(view.lo));
  const yt = yTicks(view.lo, view.hi, inUsd ? usdTick(top) : ethTick);
  const xt = xTicks(view.t0, view.t1, plotW);
  const dots = view.vis.filter((p) => p.kind === 'buy' || p.kind === 'sell');
  const act = active !== null ? view.vis[active] : null;

  const nearest = (px) => {
    let best = null, bd = Infinity;
    view.vis.forEach((p, i) => { const dd = Math.abs(X(p.t) - px); if (dd < bd) { bd = dd; best = i; } });
    return best;
  };
  const onMove = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    setActive(nearest(e.clientX - r.left));
  };
  const onKey = (e) => {
    const n = view.vis.length;
    if (!n) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const d = e.key === 'ArrowRight' ? 1 : -1;
      setActive((i) => (i === null ? (d > 0 ? 0 : n - 1) : Math.min(n - 1, Math.max(0, i + d))));
    } else if (e.key === 'Home') { e.preventDefault(); setActive(0); }
    else if (e.key === 'End') { e.preventDefault(); setActive(n - 1); }
    else if (e.key === 'Escape') setActive(null);
  };

  const what = (p) => (p.kind === 'launch' ? 'Launched'
    : p.kind === 'now' ? 'Now, at today’s ETH price'
    : p.kind === 'buy' ? `Buy · ${fmt(BigInt(p.x.eth), 18, 6)} ETH → ${fmt(BigInt(p.x.tok), 18, 0)} ${symbol}`
    : `Sell · ${fmt(BigInt(p.x.tok), 18, 0)} ${symbol} → ${fmt(BigInt(p.x.eth), 18, 6)} ETH`);
  // The tooltip stays inside the chart: right of the crosshair, else left of it, else pinned to the edge (a phone).
  const tipW = Math.min(250, width - 4);
  const tipX = act ? X(act.t) : 0;
  const tipLeft = tipX + 12 + tipW <= width ? tipX + 12 : tipX - 12 - tipW >= 0 ? tipX - 12 - tipW : Math.max(0, width - tipW);
  const rows = [...data.trades].reverse();
  const tradeUsd = (x) => (x.usd != null ? x.usd : data.ethUsd);

  return (
    <div style={card}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: '12px', flexWrap: 'wrap', marginBottom: '12px' }}>
        <div>
          <span style={label}>MARKET CAP</span>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '26px', fontWeight: 700, color: 'var(--text-primary)' }}>{show(nowP.val)}</span>
            {inUsd ? <span style={{ fontSize: '14px', color: 'var(--text-secondary)' }}>{fmt(nowP.mc, 18, 4)} ETH</span> : null}
            <span style={{ fontSize: '13px', color: up ? 'var(--accent)' : 'var(--accent-red)' }}>
              {up ? '▲' : '▼'} {up ? '+' : ''}{change.toFixed(2)}% since launch
            </span>
          </div>
        </div>
        <div role="group" aria-label="Time range" style={{ display: 'flex', border: '1px solid var(--border)' }}>
          {RANGES.map(([name], i) => (
            <button key={name} onClick={() => setRange(i)} aria-pressed={range === i}
              style={{ background: range === i ? 'var(--bg-card-hover)' : 'transparent', color: range === i ? 'var(--text-primary)' : 'var(--text-muted)',
                border: 'none', padding: '6px 12px', fontSize: '12px', letterSpacing: '0.06em', cursor: 'pointer', fontFamily: 'inherit', fontWeight: range === i ? 700 : 400 }}>
              {name}
            </button>
          ))}
        </div>
      </div>

      <div ref={box} style={{ position: 'relative', opacity: loading && data ? 0.85 : 1, transition: 'opacity 0.2s' }}>
        <svg width={width} height={PAD.t + PLOT_H + AXIS_H} role="img" tabIndex={0}
          aria-label={`${symbol} market cap in ${inUsd ? 'US dollars' : 'ETH'} over time: ${dots.length} trades in view, now ${show(nowP.val)}. Arrow keys step through the points.`}
          onPointerMove={onMove} onPointerLeave={() => setActive(null)} onKeyDown={onKey} onBlur={() => setActive(null)}
          style={{ display: 'block', outline: 'none', touchAction: 'pan-y', cursor: 'crosshair' }}>
          {yt.map((g) => (
            <g key={g.v}>
              <line x1={PAD.l} x2={PAD.l + plotW} y1={Y(g.v)} y2={Y(g.v)} stroke="var(--border)" strokeWidth="1" />
              <text x={PAD.l + plotW + 8} y={Y(g.v) + 4} fontSize="11" fill="var(--text-muted)" style={{ fontVariantNumeric: 'tabular-nums' }}>{g.label}</text>
            </g>
          ))}
          <line x1={PAD.l} x2={PAD.l + plotW} y1={PAD.t + PLOT_H} y2={PAD.t + PLOT_H} stroke="var(--border)" strokeWidth="1" />
          {xt.map((g) => (
            <text key={g.t} x={X(g.t)} y={PAD.t + PLOT_H + 17} fontSize="11" fill="var(--text-muted)" textAnchor="middle"
              style={{ fontVariantNumeric: 'tabular-nums' }}>{g.label}</text>
          ))}
          <path d={path} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          {act ? <line x1={X(act.t)} x2={X(act.t)} y1={PAD.t} y2={PAD.t + PLOT_H} stroke="var(--text-muted)" strokeWidth="1" /> : null}
          {dots.length <= MAX_DOTS ? dots.map((p) => (
            <circle key={p.x.tx + ':' + p.x.li} cx={X(p.t)} cy={Y(p.val)} r="4"
              fill={p.kind === 'buy' ? 'var(--accent)' : 'var(--bg-card)'} stroke={p.kind === 'buy' ? 'var(--bg-card)' : 'var(--accent)'}
              strokeWidth="2" paintOrder="stroke" />
          )) : null}
          <circle cx={X(nowP.t)} cy={Y(nowP.val)} r="5" fill="var(--accent)" stroke="var(--bg-card)" strokeWidth="2" paintOrder="stroke" />
          {act ? (
            <circle cx={X(act.t)} cy={Y(act.val)} r="6" fill={act.kind === 'sell' ? 'var(--bg-card)' : 'var(--accent)'}
              stroke={act.kind === 'sell' ? 'var(--accent)' : 'var(--bg-card)'} strokeWidth="2" paintOrder="stroke" />
          ) : null}
        </svg>
        {act ? (
          <div role="status" style={{
            position: 'absolute', top: '4px', pointerEvents: 'none', background: 'var(--bg)', border: '1px solid var(--border)',
            padding: '8px 10px', fontSize: '12px', lineHeight: 1.5, width: `${tipW}px`, left: `${tipLeft}px`, boxSizing: 'border-box',
          }}>
            <div style={{ fontWeight: 700, fontSize: '14px', color: 'var(--text-primary)', fontVariantNumeric: 'tabular-nums' }}>{show(act.val)}</div>
            {inUsd ? (
              <div style={{ color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                {fmt(act.mc, 18, 4)} ETH · ETH at {usd(act.price)}
              </div>
            ) : null}
            <div style={{ color: 'var(--text-secondary)' }}>{what(act)}</div>
            <div style={{ color: 'var(--text-muted)' }}>{when(act.t)}{act.x ? ' · ' + short(act.x.who) : ''}</div>
          </div>
        ) : null}
      </div>

      <div style={{ ...muted, display: 'flex', gap: '14px', flexWrap: 'wrap', alignItems: 'center', marginTop: '6px' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <svg width="10" height="10" aria-hidden="true"><circle cx="5" cy="5" r="4" fill="var(--accent)" /></svg> buy
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <svg width="10" height="10" aria-hidden="true"><circle cx="5" cy="5" r="3.5" fill="none" stroke="var(--accent)" strokeWidth="1.5" /></svg> sale
        </span>
        <span>
          {inUsd
            ? 'Market cap in US dollars at the ETH price of each trade (Chainlink); the last step is today’s ETH price. The coin’s own price only moves when someone trades.'
            : 'Dollar prices are unavailable right now, so this shows ETH. The price only moves when someone trades.'}
        </span>
        {data.stale ? <span>Could not reach the chain just now: showing what was read last.</span> : null}
      </div>

      <div style={{ marginTop: '18px' }}>
        <span style={label}>TRADES ({data.total})</span>
        {rows.length === 0 ? <div style={muted}>No trades yet.</div> : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', fontVariantNumeric: 'tabular-nums' }}>
              <thead>
                <tr>
                  {['TIME', 'SIDE', 'USD', 'ETH', symbol, 'MARKET CAP', 'WALLET', ''].map((h, i) => (
                    <th key={i} scope="col" style={{ ...th, textAlign: i >= 2 && i <= 5 ? 'right' : 'left' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, shown).map((x) => {
                  const px = tradeUsd(x);
                  const mc = mcapWei(x.vEth, x.vTok);
                  return (
                    <tr key={x.tx + ':' + x.li}>
                      <td style={td}>{when(x.t)}</td>
                      <td style={td}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                          <svg width="10" height="10" aria-hidden="true">
                            {x.buy ? <circle cx="5" cy="5" r="4" fill="var(--accent)" />
                              : <circle cx="5" cy="5" r="3.5" fill="none" stroke="var(--accent)" strokeWidth="1.5" />}
                          </svg>
                          {x.buy ? 'Buy' : 'Sell'}
                        </span>
                      </td>
                      <td style={{ ...td, textAlign: 'right' }}>{px != null ? usd(asEth(BigInt(x.eth)) * px) : '—'}</td>
                      <td style={{ ...td, textAlign: 'right' }}>{fmt(BigInt(x.eth), 18, 6)}</td>
                      <td style={{ ...td, textAlign: 'right' }}>{fmt(BigInt(x.tok), 18, 0)}</td>
                      <td style={{ ...td, textAlign: 'right' }}>{px != null ? usd(asEth(mc) * px) : `${fmt(mc, 18, 4)} ETH`}</td>
                      <td style={td}><a href={explorer + '/address/' + x.who} target="_blank" rel="noreferrer" style={a}>{short(x.who)}</a></td>
                      <td style={td}><a href={explorer + '/tx/' + x.tx} target="_blank" rel="noreferrer" style={a}>tx ↗</a></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {rows.length > shown ? (
          <button onClick={() => setShown((n) => n + TABLE_STEP)}
            style={{ marginTop: '10px', background: 'transparent', border: '1px solid var(--border)', color: 'var(--text-secondary)', padding: '6px 12px', cursor: 'pointer', fontFamily: 'inherit', fontSize: '12px' }}>
            SHOW MORE
          </button>
        ) : null}
      </div>
    </div>
  );
}

const card = { background: 'var(--bg-card)', border: '1px solid var(--border)', padding: '20px 24px', marginBottom: '20px' };
const label = { fontSize: '11px', letterSpacing: '0.1em', color: 'var(--text-muted)', display: 'block', marginBottom: '8px' };
const muted = { fontSize: '12px', color: 'var(--text-muted)', lineHeight: 1.6 };
const th = { fontSize: '11px', letterSpacing: '0.08em', color: 'var(--text-muted)', fontWeight: 400, padding: '6px 8px', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' };
const td = { padding: '7px 8px', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap', color: 'var(--text-primary)' };
const a = { color: 'var(--accent)', textDecoration: 'none' };
