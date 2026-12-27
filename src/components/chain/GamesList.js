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
// ⭐ LISTS FROM THE LEDGER, AS /games DOES (2026-10-03): GET /api/bnb/games, a page of 50 at a time, sorted and
// counted by the server. It used to read every game straight off the chain, every 15 s, for every visitor.
import { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import Navbar from '@/components/Navbar';
import TypeBadge, { timerBadgeKind, modeBadgeKind } from '@/components/TypeBadge';
import HowToPlay from '@/components/HowToPlay';
import { fmt, pct, phaseOf, symbolOf, shortAddr, chainOf, STAGING, tokenInfo } from '@/lib/bnbGame';
import { flagFor } from '@/lib/evmAccept';
import { useRates } from '@/lib/usd';
import { gameRate, usdOf } from '@/lib/usdMath';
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
  // Below 1, significant digits: a cirBTC minimum bet (~0.0000033, 8 dp) read as "0" with five places.
  return n > 0 && n < 1 ? n.toLocaleString('en-US', { maximumSignificantDigits: 3 }) : n.toLocaleString('en-US', { maximumFractionDigits: 2 });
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

const PAGE_SIZE = 50;
// A coin's name, symbol and decimals, read once per coin: the ledger row carries the address (and decimals) only.
const tokenCache = new Map();
function tokenOf(address, chain) {
  const k = chain + ':' + String(address).toLowerCase();
  if (!tokenCache.has(k)) tokenCache.set(k, tokenInfo(address, chain).catch(() => { tokenCache.delete(k); return null; }));
  return tokenCache.get(k);
}

/** A ledger row (GET /api/bnb/games) as the object the cards and phaseOf() have always read: loadGame()'s shape. */
function gameOf(row, token, now, chain) {
  const big = (v) => (v == null ? 0n : BigInt(String(v).split('.')[0]));
  return {
    id: Number(row.game_id), host: row.host, chain, now,
    token: token || { address: row.token, symbol: '', name: '', decimals: Number(row.token_decimals ?? 18) },
    minBet: big(row.min_bet), roiBps: big(row.roi_bps), hostFeeBps: big(row.host_fee_bps),
    timerMode: big(row.timer_mode), timerDuration: big(row.timer_duration), timeIncrement: big(row.time_increment),
    timerEnd: big(row.timer_end), poolBalance: big(row.pool_balance), reservedBalance: big(row.reserved_balance),
    betCount: big(row.bet_count), lastBettor: row.last_bettor, isActive: row.is_active === true,
    jackpotClaimed: row.jackpot_claimed === true, salvadorMode: Number(row.salvador_mode || 0),
    salvationPendingNum: big(row.salvation_pending_num), salvationLastActivity: big(row.salvation_last_activity),
    jackpot: big(row.jackpot), opensAt: big(row.opens_at),
    // ⭐ An EARLIER contract's game (contract history): its own link (/arc/v2/3) and its own keys, because ids restart.
    v: row.v || null,
  };
}
/** A game's key in this page's maps and lists: ids restart with every contract, so 'v2:3' and '3' are different games. */
const keyOf = (v, id) => (v ? 'v' + v + ':' : '') + String(id);

export default function GamesList({ chain = 'bsc' }) {
  const c = chainOf(chain);
  const rates = useRates();
  const [games, setGames] = useState(null);
  const [error, setError] = useState('');
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState(null);
  const [loadingMore, setLoadingMore] = useState(false);
  // Keyed by game id, as the cards below have always looked them up. A settled game shows what it PAID
  // (final_jackpot, from the JackpotClaimed event), because claimJackpot leaves jackpotOf() at 0 for ever.
  const [names, setNames] = useState({});
  const [settled, setSettled] = useState({});
  // /games' OWN CONTROLS, SAME WORDS: LIVE / ENDED, and NEWEST / BIGGEST POOL / ENDING SOON, now asked of the server.
  const [tab, setTab] = useState('live');
  const [sort, setSort] = useState('newest');

  // ⭐ THE LEDGER'S LIST (GET /api/bnb/games, Solana's /api/games copied, operator 2026-10-03). This page used to
  //    read EVERY game off the contract every 15 s for every visitor; the indexer now keeps each game's live state
  //    in the ledger, so this asks for one page of 50 at a time, sorted and counted by the server, as /games does.
  //    [TEST] games are the server's call too: production leaves them out, staging lists them.
  const ask = useCallback(async (offset) => {
    const q = new URLSearchParams({
      chain, status: tab === 'live' ? 'active' : 'ended',
      sort: sort === 'pool' ? 'pool_balance' : sort === 'ending' ? 'timer_end' : 'created_at',
      // ENDING SOON: the nearest clock first while games run; once they have ended, the most recent first.
      order: sort === 'ending' && tab === 'live' ? 'ASC' : 'DESC',
      limit: String(PAGE_SIZE), offset: String(offset),
      // ⭐ ENDED includes the chain's EARLIER contracts (contract history, 2026-10-11), after the current one's games.
      ...(tab === 'live' ? {} : { history: '1' }),
    });
    const r = await fetch(API + '/api/bnb/games?' + q.toString());
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'the game list is unavailable right now');
    const now = Number(j.now) || Math.floor(Date.now() / 1000);
    const rows = j.games || [];
    const tokens = await Promise.all(rows.map((row) => tokenOf(row.token, chain)));
    setNames((m) => ({ ...m, ...Object.fromEntries(rows.filter((x) => x.name).map((x) => [keyOf(x.v, x.game_id), x.name])) }));
    setSettled((m) => ({ ...m, ...Object.fromEntries(rows.filter((x) => x.final_jackpot != null)
      .map((x) => [keyOf(x.v, x.game_id), { winner: x.winner, final_jackpot: x.final_jackpot }])) }));
    setTotal(Number(j.total) || 0);
    setCounts(j.counts ? { live: j.counts.active, ended: j.counts.ended } : null);
    return rows.map((row, i) => gameOf(row, tokens[i], now, chain));
  }, [chain, tab, sort]);

  // The first page now, and again every 15 s; pages added with LOAD MORE stay as they were loaded, as on /games.
  const refresh = useCallback(async () => {
    try {
      const first = await ask(0);
      setGames((prev) => (prev && prev.length > PAGE_SIZE ? [...first, ...prev.slice(PAGE_SIZE)] : first));
      setError('');
    } catch (e) { setError(e.message || String(e)); }
  }, [ask]);

  useEffect(() => {
    setGames(null);
    refresh();
    const t = setInterval(refresh, 15000);
    return () => clearInterval(t);
  }, [refresh]);

  async function loadMore() {
    if (!games) return;
    setLoadingMore(true);
    try {
      const more = await ask(games.length);
      setGames((prev) => [...(prev || []), ...more]);
    } catch (e) { setError(e.message || String(e)); }
    finally { setLoadingMore(false); }
  }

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

  const shown = games;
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
          <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: '16px', marginBottom: '32px' }}>
            {shown.map((g) => {
              const phase = phaseOf(g);
              const sym = symbolOf(g.token, chain);
              const dec = g.token.decimals;
              const done = phase.key === 'finished';
              const k = keyOf(g.v, g.id);
              const fin = settled[k] || null;
              // Dollars beside the coins; null (nothing drawn) while the coin or its price is unknown.
              const rate = sym ? gameRate(rates, { chain, token: g.token.address, id: g.id, contract: chainOf(g.v ? chain + '@v' + g.v : chain).game,
                over: phase.key !== 'running' && phase.key !== 'opening', end: g.timerEnd }) : null;
              const potUsd = usdOf(rate, done ? (fin ? fin.final_jackpot : null) : g.jackpot, dec);
              const title = names[k] || (sym ? sym + ' GAME' : 'GAME #' + String(g.id).padStart(4, '0'));
              return (
                <div key={k} style={cardBox}
                  onMouseEnter={(e) => { e.currentTarget.style.borderColor = 'var(--accent)'; e.currentTarget.style.background = 'var(--bg-card-hover)'; }}
                  onMouseLeave={(e) => { e.currentTarget.style.borderColor = 'var(--border)'; e.currentTarget.style.background = 'var(--bg-card)'; }}>
                  {/* A real link stretched OVER the card, as /games does it: the host's address below is a link
                      to the explorer, and a link inside a link is invalid HTML the parser tears apart. */}
                  <Link href={`${c.home}/${g.v ? 'v' + g.v + '/' : ''}${g.id}`} aria-label={title} style={{ position: 'absolute', inset: 0, zIndex: 1 }} />
                  <div style={{ padding: '24px' }}>
                    <div style={{ display: 'flex', alignItems: 'flex-start', marginBottom: '20px', gap: '14px' }}>
                      <CoinTile chain={chain} v={g.v} gameId={g.id} address={g.token.address} symbol={sym || String(g.id)} style={tile} />
                      <div style={{ flex: 1, minWidth: 0, display: 'flex', justifyContent: 'space-between', gap: '10px' }}>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: '15px', color: 'var(--text-primary)', fontWeight: 600, marginBottom: '4px', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', wordBreak: 'break-word' }}>
                            {title}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '4px' }}>
                            <span style={{ fontSize: '10px', color: 'var(--text-muted)', letterSpacing: '0.08em' }}>
                              #{String(g.id).padStart(4, '0')}
                            </span>
                            {g.v ? (
                              <span title={'Played on ' + c.label + "'s earlier contract v" + g.v + ', before the game was redeployed'}
                                style={{ fontSize: '9px', color: 'var(--text-muted)', border: '1px solid var(--border)', padding: '1px 5px', letterSpacing: '0.08em', whiteSpace: 'nowrap' }}>
                                V{g.v} CONTRACT
                              </span>
                            ) : null}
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
                      {potUsd ? <span style={{ fontSize: '15px', color: 'var(--text-primary)', fontWeight: 600, marginRight: '6px' }}>{potUsd}</span> : null}
                      {done ? 'JACKPOT WON' : 'IN POOL'}
                    </div>

                    <div className="grid-stats-4" style={{ gap: '8px' }}>
                      {[
                        // Compact, as /games shows it: a 320px card has no room for 52,732.75.
                        { label: 'MIN BET', value: compact(g.minBet, dec), unit: sym, usd: usdOf(rate, g.minBet, dec) },
                        { label: 'ROI', value: pct(g.roiBps) },
                        { label: 'BETS', value: String(g.betCount) },
                        { label: 'TIMER', value: Number(g.timerMode) === 1
                            ? `+${Math.round(Number(g.timeIncrement) / 60)}m/bet`
                            : `${Math.round(Number(g.timerDuration) / 60)}m reset` },
                      ].map((stat) => (
                        <div key={stat.label} style={{ background: 'var(--bg)', padding: '10px', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', textAlign: 'center' }}>
                          <div style={{ fontSize: '16px', fontWeight: 700, color: 'var(--accent)' }}>{stat.value}</div>
                          {stat.unit ? <div style={{ fontSize: '10px', color: 'var(--text-secondary)', marginTop: '1px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{stat.unit}</div> : null}
                          {stat.usd ? <div style={{ fontSize: '10px', color: 'var(--text-secondary)', marginTop: '1px', whiteSpace: 'nowrap' }}>{stat.usd}</div> : null}
                          <div style={{ fontSize: '10px', color: 'var(--text-muted)', letterSpacing: '0.08em', marginTop: '4px' }}>{stat.label}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          {/* /games' own button, same words: LOAD MORE (shown / total). */}
          {shown.length < total ? (
            <div style={{ textAlign: 'center' }}>
              <button type="button" onClick={loadMore} disabled={loadingMore}
                style={{
                  background: 'transparent', color: 'var(--text-secondary)',
                  border: '1px solid var(--border)', padding: '12px 32px',
                  fontSize: '12px', letterSpacing: '0.08em',
                  cursor: loadingMore ? 'not-allowed' : 'pointer', transition: 'all 0.2s',
                }}
                onMouseEnter={(e) => { if (!loadingMore) e.currentTarget.style.borderColor = 'var(--accent)'; }}
                onMouseLeave={(e) => { e.currentTarget.style.borderColor = 'var(--border)'; }}>
                {loadingMore ? 'LOADING...' : `LOAD MORE (${shown.length} / ${total})`}
              </button>
            </div>
          ) : null}
          </>
        )}
      </main>
    </>
  );
}
