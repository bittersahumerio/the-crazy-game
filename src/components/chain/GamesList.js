'use client';
// Every game on one EVM deployment of CrazyGame, for whichever chain it is handed.
//
// ⛔ ONE COMPONENT, TWO CHAINS, AND THAT IS THE POINT. The alternative was copying the /bnb tree to
// /arc — about 3,000 lines — and this project has already paid for that shape twice. CrazyGame.sol
// makes the argument for itself in as many words: "two source files would mean two copies of a
// 1,560-line money contract, and a fix applied to one would silently miss the other". A frontend is
// no different, it is only cheaper to be wrong in. The contract is ONE bytecode deployed twice with
// different constructor arguments; the page that reads it should be one page rendered twice.
//
// ⚠️ EVERYTHING CHAIN-SPECIFIC COMES FROM CHAINS[key] — the address, the RPCs, the explorer, the
// coin's name and the URL prefix. Nothing about BSC is spelled out below.
//
// Reads the chain directly (see lib/bnbGame.js for why). That makes this slower than /games; its tabs and sorts
// run in the browser over every game, and it cannot search or paginate. It is honest about
// what it is: the smallest UI that can prove a deployment works.
import { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import Navbar from '@/components/Navbar';
import TypeBadge, { timerBadgeKind, modeBadgeKind } from '@/components/TypeBadge';
import HowToPlay from '@/components/HowToPlay';
import { loadGames, fmt, pct, phaseOf, symbolOf, shortAddr, chainOf, STAGING, isTestName } from '@/lib/bnbGame';
import { flagFor } from '@/lib/evmAccept';
import { CoinTile, Addr, PHASE_COLOR } from '@/components/bnb/ui';

const API = process.env.NEXT_PUBLIC_API_URL || '';

// Same shell as the Solana card: hover moves the border to the accent and lifts the background, and a link
// stretched over it (below) makes the whole card one anchor, so middle-click and ctrl-click just work.
const cardBox = {
  position: 'relative', overflow: 'hidden', cursor: 'pointer',
  background: 'var(--bg-card)', border: '1px solid var(--border)',
  transition: 'border-color 0.2s, background 0.2s',
};

/** /games' compact figure (107k, 11M) for the stats row, from raw units. */
function compact(raw, dec) {
  const n = Number(raw) / 10 ** Number(dec || 18);
  if (n >= 1e9) return (n / 1e9).toFixed(n >= 1e10 ? 0 : 1).replace(/\.0$/, '') + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'k';
  return n.toLocaleString('en-US', { maximumFractionDigits: n > 0 && n < 1 ? 5 : 2 });
}
const tile = {
  width: '100px', height: '100px', borderRadius: '16px', overflow: 'hidden', background: 'var(--bg)',
  border: '1px solid var(--border)', flex: 'none', display: 'flex', alignItems: 'center',
  justifyContent: 'center', color: 'var(--accent)', fontFamily: 'var(--font-display)', fontSize: '32px',
};

/**
 * ⚠️ ON EVERY PAGE, NOT JUST THE FIRST — ON STAGING. Staging talks to MAINNET (there is no testnet deployment of
 * either chain), so every button spends real money on a hostname whose whole convention is that nothing does.
 * People arrive on deep links, so a warning shown once on the list would be missed by exactly the person who
 * needed it. ⛔ Production shows nothing: real money is simply what the site is (operator, 2026-09-17: "Do we
 * really need that plack?").
 */
export function ChainBanner({ chain = 'bsc' }) {
  if (!STAGING) return null;
  const c = chainOf(chain);
  return (
    <div style={{
      background: 'var(--status-warn-bg)', border: '1px solid var(--status-warn-fg)',
      padding: '10px 14px', marginBottom: '18px', fontSize: '12px', color: 'var(--status-warn-fg)',
    }}>
      <strong>{c.label.toUpperCase()} MAINNET.</strong> Real funds. Contract{' '}
      <a href={c.explorer + '/address/' + c.game} target="_blank" rel="noreferrer"
         style={{ color: 'inherit', textDecoration: 'underline' }}>
        {shortAddr(c.game)}
      </a>
    </div>
  );
}

export default function GamesList({ chain = 'bsc' }) {
  const c = chainOf(chain);
  const [games, setGames] = useState(null);
  const [error, setError] = useState('');

  // ⭐ WHAT A FINISHED GAME PAID, WHICH THE CHAIN NO LONGER KNOWS. claimJackpot does
  // poolBalance -= jackpot and leaves poolBalance == reservedBalance, so jackpotOf() reads 0
  // forever after and a settled card announced "0 — JACKPOT WON". The figure survives only in
  // the JackpotClaimed event, i.e. in the ledger.
  // ⭐ EVERY EVM CHAIN HAS A LEDGER NOW (one indexer each, rows kept apart by contract). This was a
  //    BSC-only guard, written when that was true, and it outlived the reason: /arc showed a dash for
  //    every settled game and a number for every name. `?chain=` resolves through the backend's
  //    allowlist, so the list can only ever ask about a deployment that exists.
  const [settled, setSettled] = useState({});
  // null until the ledger has answered once: [TEST] games are recognised by name, so the list waits for the
  // names rather than showing a test game and then taking it away.
  const [names, setNames] = useState(null);

  const refresh = useCallback(async () => {
    try { setGames(await loadGames(chain)); setError(''); }
    catch (e) { setError(e.shortMessage || e.message || String(e)); }
    const q = '?chain=' + encodeURIComponent(chain);
    // Own try each: a stopped indexer must cost the settled figures and the names, and nothing else.
    try {
      const r = await fetch(API + '/api/bnb/games/settled' + q);
      setSettled(r.ok ? ((await r.json()).games || {}) : {});
    } catch { setSettled({}); }
    try {
      const r = await fetch(API + '/api/bnb/games/names' + q);
      setNames(r.ok ? ((await r.json()).names || {}) : {});
    } catch { setNames({}); }
  }, [chain]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 15000);
    return () => clearInterval(t);
  }, [refresh]);

  // ⚠️ A GAME ON A COIN THE CREATE PAGE WOULD REFUSE (lib/evmAccept) can still exist: createGame is open on chain.
  //    Listed, and marked, because its players need the warning more than anyone. Answers are cached per coin.
  const [flags, setFlags] = useState({});
  useEffect(() => {
    if (!games) return;
    let live = true;
    const coins = [...new Set(games.map((g) => String(g.token.address).toLowerCase()))];
    Promise.all(coins.map((t) => flagFor(t, chain).then((f) => [t, f])))
      .then((pairs) => { if (live) setFlags(Object.fromEntries(pairs.filter(([, f]) => f))); })
      .catch(() => {});
    return () => { live = false; };
  }, [games, chain]);

  // ⭐ /games' OWN CONTROLS, SAME WORDS: LIVE / ENDED, and NEWEST / BIGGEST POOL / ENDING SOON. Done here in the
  //    browser because the list is read straight off the chain — there is no query to hand them to.
  const [tab, setTab] = useState('live');
  const [sort, setSort] = useState('newest');
  // LIVE is /games' rule: still taking bets, or about to (a launch game waiting out its window). A timer that
  // has run out is ENDED even before its jackpot is claimed, exactly as the backend counts it.
  const isLive = (g) => { const k = phaseOf(g).key; return k === 'opening' || k === 'running'; };
  // ⛔ [TEST] GAMES ARE STAGING'S, as on Solana: real games with real money, but not the product's (operator,
  //    2026-09-17: "test games are still visible in ended games"). Still reachable by their own URL.
  const listed = games && names !== null ? games.filter((g) => STAGING || !isTestName(names[String(g.id)])) : null;
  const counts = listed ? { live: listed.filter(isLive).length, ended: listed.filter((g) => !isLive(g)).length } : null;
  // ⚠️ The pot in WHOLE COINS, so an 18-decimal coin and a 6-decimal one compare by amount rather than by raw
  //    units. A settled game compares by what it paid (the ledger's figure), not by its now-empty pool.
  const potOf = (g) => {
    const fin = settled[String(g.id)];
    const raw = phaseOf(g).key === 'finished' ? (fin ? BigInt(fin.final_jackpot) : 0n) : BigInt(g.jackpot || 0n);
    return Number(raw) / 10 ** Number(g.token.decimals || 18);
  };
  const shown = listed ? listed.filter((g) => (tab === 'live' ? isLive(g) : !isLive(g))).sort((a, b) => {
    if (sort === 'pool') return potOf(b) - potOf(a);
    // ENDING SOON: the nearest clock first while games run; once they have ended, the most recent first.
    if (sort === 'ending') return tab === 'live' ? Number(a.timerEnd) - Number(b.timerEnd) : Number(b.timerEnd) - Number(a.timerEnd);
    return Number(b.id) - Number(a.id);
  }) : null;
  const pill = (on) => ({
    background: on ? 'var(--accent)' : 'transparent', color: on ? '#000' : 'var(--text-secondary)',
    border: '1px solid', borderColor: on ? 'var(--accent)' : 'var(--border)',
    padding: '8px 16px', fontSize: '11px', letterSpacing: '0.08em', cursor: 'pointer',
    transition: 'all 0.2s', fontFamily: 'inherit',
  });

  return (
    <>
      <Navbar />
      {/* ⭐ /games' LAYOUT (operator, 2026-09-16: "you can fit many more games per page"): 1200px wide, a grid of
          320px cards, the title with HOW TO PLAY and the tabs on one side and the sorts on the other. */}
      <main style={{ maxWidth: '1200px', margin: '0 auto', padding: '40px 24px' }}>
        <ChainBanner chain={chain} />

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: '24px', flexWrap: 'wrap', gap: '16px' }}>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: '24px', flexWrap: 'wrap' }}>
            {/* GAMES, as on /games: the switcher and the banner already say which chain this is. */}
            <h1 className="h-display-lg">GAMES</h1>
            <div style={{ marginBottom: '8px' }}><HowToPlay /></div>
            <div role="tablist" aria-label="Games" style={{ display: 'flex', marginBottom: '8px' }}>
              {[{ label: 'LIVE', value: 'live' }, { label: 'ENDED', value: 'ended' }].map((t) => (
                <button key={t.value} type="button" role="tab" aria-selected={tab === t.value} onClick={() => setTab(t.value)}
                  style={{ ...pill(tab === t.value), marginRight: '-1px' }}>
                  {t.label}{counts ? ` (${counts[t.value]})` : ''}
                </button>
              ))}
            </div>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {[{ label: 'NEWEST', value: 'newest' }, { label: 'BIGGEST POOL', value: 'pool' }, { label: 'ENDING SOON', value: 'ending' }].map((s) => (
              <button key={s.value} type="button" aria-pressed={sort === s.value} onClick={() => setSort(s.value)} style={pill(sort === s.value)}>
                {s.label}
              </button>
            ))}
          </div>
        </div>

        {!c.game ? (
          <p style={{ color: 'var(--accent-red)' }}>No contract is configured for {c.label}, so there is nothing to read.</p>
        ) : error ? (
          <p style={{ color: 'var(--accent-red)' }}>{error}</p>
        ) : shown === null ? (
          <div style={{ color: 'var(--text-secondary)', textAlign: 'center', padding: '80px' }}>LOADING...</div>
        ) : shown.length === 0 ? (
          <div style={{ border: '1px solid var(--border)', padding: '80px 24px', textAlign: 'center', color: 'var(--text-secondary)' }}>
            <div style={{ fontFamily: 'var(--font-display)', fontSize: '48px', marginBottom: '16px' }}>
              {tab === 'live' ? 'NO LIVE GAMES' : 'NO ENDED GAMES'}
            </div>
            {tab === 'live' ? (
              <>
                <p style={{ marginBottom: '24px' }}>Be the first to host one.</p>
                <Link href={c.home + '/create'} style={{ background: 'var(--accent)', color: '#000', padding: '12px 24px', textDecoration: 'none', fontWeight: 700, fontSize: '13px' }}>
                  HOST A GAME →
                </Link>
              </>
            ) : null}
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: '16px', marginBottom: '32px' }}>
            {shown.map((g) => {
              const phase = phaseOf(g);
              const sym = symbolOf(g.token, chain);
              const dec = g.token.decimals;
              const done = phase.key === 'finished';
              const fin = settled[String(g.id)] || null;
              const title = names[String(g.id)] || (sym ? sym + ' GAME' : 'GAME #' + String(g.id).padStart(4, '0'));
              return (
                <div key={g.id} style={cardBox}
                  onMouseEnter={(e) => { e.currentTarget.style.borderColor = 'var(--accent)'; e.currentTarget.style.background = 'var(--bg-card-hover)'; }}
                  onMouseLeave={(e) => { e.currentTarget.style.borderColor = 'var(--border)'; e.currentTarget.style.background = 'var(--bg-card)'; }}>
                  {/* A real link stretched OVER the card, as /games does it: the host's address below is a link
                      to the explorer, and a link inside a link is invalid HTML the parser tears apart. */}
                  <Link href={`${c.home}/${g.id}`} aria-label={title} style={{ position: 'absolute', inset: 0, zIndex: 1 }} />
                  <div style={{ padding: '24px' }}>
                    <div style={{ display: 'flex', alignItems: 'flex-start', marginBottom: '20px', gap: '14px' }}>
                      <CoinTile chain={chain} gameId={g.id} address={g.token.address} symbol={sym || String(g.id)} style={tile} />
                      <div style={{ flex: 1, minWidth: 0, display: 'flex', justifyContent: 'space-between', gap: '10px' }}>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: '15px', color: 'var(--text-primary)', fontWeight: 600, marginBottom: '4px', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', wordBreak: 'break-word' }}>
                            {title}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '4px' }}>
                            <span style={{ fontSize: '10px', color: 'var(--text-muted)', letterSpacing: '0.08em' }}>
                              #{String(g.id).padStart(4, '0')}
                            </span>
                            <TypeBadge kind={timerBadgeKind({ timer_mode: Number(g.timerMode) })} size={18} />
                            <TypeBadge kind={modeBadgeKind({ salvador_mode: Number(g.salvadorMode) })} size={18} />
                            {flags[String(g.token.address).toLowerCase()] ? (
                              <span title={flags[String(g.token.address).toLowerCase()]}
                                style={{ fontSize: '9px', color: 'var(--accent-red)', border: '1px solid var(--accent-red)', padding: '1px 5px', letterSpacing: '0.08em', whiteSpace: 'nowrap' }}>
                                ⚠ UNCHECKED COIN
                              </span>
                            ) : null}
                          </div>
                          <div style={{ fontSize: '10px', color: 'var(--text-muted)' }}>
                            hosted by <span style={{ position: 'relative', zIndex: 2 }}><Addr value={g.host} chain={chain} /></span>
                          </div>
                        </div>
                        <div style={{ textAlign: 'right', flex: 'none' }}>
                          <div style={{ fontSize: '11px', color: PHASE_COLOR[phase.key], letterSpacing: '0.1em', marginBottom: '2px' }}>
                            ● {phase.label}
                          </div>
                          <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{phase.detail}</div>
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap', marginBottom: '4px' }}>
                      <span style={{ fontFamily: 'var(--font-display)', fontSize: '42px', color: 'var(--text-primary)', lineHeight: 1 }}>
                        {/* ⛔ A DASH, NEVER A ZERO, when the game is settled and the ledger has not told us the
                            figure. Zero is a claim about the prize; a dash is a claim about our knowledge. */}
                        {done ? (fin ? fmt(BigInt(fin.final_jackpot), dec) : '—') : fmt(g.jackpot, dec)}
                      </span>
                      {sym ? <span style={{ fontSize: '24px', color: 'var(--text-secondary)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '50%' }}>{sym}</span> : null}
                    </div>
                    <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginBottom: '20px', letterSpacing: '0.05em' }}>
                      {done ? 'JACKPOT WON' : 'IN POOL'}
                    </div>

                    <div className="grid-stats-4" style={{ gap: '8px' }}>
                      {[
                        // Compact, as /games shows it: a 320px card has no room for 52,732.75.
                        { label: 'MIN BET', value: compact(g.minBet, dec), unit: sym },
                        { label: 'ROI', value: pct(g.roiBps) },
                        { label: 'BETS', value: String(g.betCount) },
                        { label: 'TIMER', value: Number(g.timerMode) === 1
                            ? `+${Math.round(Number(g.timeIncrement) / 60)}m/bet`
                            : `${Math.round(Number(g.timerDuration) / 60)}m reset` },
                      ].map((stat) => (
                        <div key={stat.label} style={{ background: 'var(--bg)', padding: '10px', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', textAlign: 'center' }}>
                          <div style={{ fontSize: '16px', fontWeight: 700, color: 'var(--accent)' }}>{stat.value}</div>
                          {stat.unit ? <div style={{ fontSize: '10px', color: 'var(--text-secondary)', marginTop: '1px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{stat.unit}</div> : null}
                          <div style={{ fontSize: '10px', color: 'var(--text-muted)', letterSpacing: '0.08em', marginTop: '4px' }}>{stat.label}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>
    </>
  );
}
