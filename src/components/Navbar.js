'use client';

import Link from 'next/link';
import dynamic from 'next/dynamic';
import { usePathname } from 'next/navigation';
import { useState, useEffect } from 'react';
import { TwitterIcon, TelegramIcon } from './SocialIcons';
import ThemeToggle from './ThemeToggle';
import EvmWalletButton from './EvmWalletButton';

const WalletMultiButton = dynamic(
  () => import('@solana/wallet-adapter-react-ui').then(m => m.WalletMultiButton),
  { ssr: false }
);

// ─────────────────────────────────────────────────────────────────────────────────────────────
// ONE NAVBAR PER CHAIN (operator, 2026-09-16: "we need to have different navbars for different chains").
//
// ⭐ The chain's own pages sit where Solana's are — GAMES, START A GAME, and the LAUNCH A COIN button — and
//    the pages that are not about a chain (AIRDROP, PROFILE, ROADMAP, SUPPORT, FAQ) are on every navbar.
//    HEAT is Solana's leaderboard and stays on Solana's. Each chain brings its own wallet: an EVM wallet is
//    not the Solana adapter, and one button meaning two wallets is how somebody signs on the wrong network.
// ⭐ WHICH CHAIN: the URL says, on a chain's own pages. On a shared page it is the chain you came from, so
//    opening FAQ from /arc does not drop you onto Solana's navbar.
// ─────────────────────────────────────────────────────────────────────────────────────────────
const NAVS = {
  sol: { label: 'SOL', title: 'Solana', games: '/games', create: '/create', launch: '/launch', extra: [{ href: '/leaderboard', label: 'HEAT' }] },
  bsc: { label: 'BNB', title: 'BNB Chain', games: '/bnb', create: '/bnb/create', launch: '/launch/bnb', extra: [] },
  arc: { label: 'ARC', title: 'Arc', games: '/arc', create: '/arc/create', launch: '/launch/arc', extra: [] },
  // Launches go through pons (/launch/robinhood, stage 1: the coin only). `launch: null` still hides the button on any
  // chain that has none.
  robinhood: { label: 'HOOD', title: 'Robinhood Chain', games: '/robinhood', create: '/robinhood/create', launch: '/launch/robinhood', extra: [] },
  // Base (2026-10-05): launches go through Clanker (/launch/base, stage 1 from 2026-10-06: the coin only).
  base: { label: 'BASE', title: 'Base', games: '/base', create: '/base/create', launch: '/launch/base', extra: [] },
  // HyperEVM (2026-10-07): games first. Launching comes with Signal; until then `launch: null` hides the button.
  hyperevm: { label: 'HYPE', title: 'HyperEVM', games: '/hyperevm', create: '/hyperevm/create', launch: '/launch/hyperevm', extra: [] },
  // Arbitrum One (2026-11-15): games first; launches on Clanker from 2026-11-25 (/launch/arbitrum, the coin alone first).
  arbitrum: { label: 'ARB', title: 'Arbitrum', games: '/arbitrum', create: '/arbitrum/create', launch: '/launch/arbitrum', extra: [] },
};
// ⭐ WHICH CHAINS THIS SITE SHOWS. NEXT_PUBLIC_CHAINS lists them ("sol,arc" in production until BSC is
//    ported: operator, 2026-09-16, "at the start we only port arc and bnb later"). Unset shows every chain.
//    Solana is always shown: it is where a hidden chain's visitor lands.
const SHOWN = (process.env.NEXT_PUBLIC_CHAINS || '').split(',').map((s) => s.trim()).filter((k) => NAVS[k]);
const CHAIN_ORDER = ['sol', 'bsc', 'arc', 'robinhood', 'base', 'hyperevm', 'arbitrum'].filter((k) => k === 'sol' || !SHOWN.length || SHOWN.includes(k));
const shown = (k) => (CHAIN_ORDER.includes(k) ? k : null);

const SHARED_LINKS = [
  { href: '/airdrop', label: 'AIRDROP' },
  { href: '/profile', label: 'PROFILE' },
  { href: '/roadmap', label: 'ROADMAP' },
  { href: '/support', label: 'SUPPORT' },
  { href: '/faq',     label: 'FAQ'     },
];

function linksFor(chain) {
  const n = NAVS[chain];
  return [
    { href: n.games, label: 'GAMES' },
    // ⭐ `accent` = accent-COLOURED TEXT, deliberately not a second filled button. LAUNCH A COIN is the one
    // filled CTA and stays the only one; two accent buttons side by side would compete for the same click
    // (user, 2026-08-17: "we definitely don't want 2 similar buttons next to each other"). Renamed from HOST
    // because "host" describes what you become, not what you do.
    // ⚠️ THE SPACE BETWEEN 'A' AND 'GAME' IS A NON-BREAKING SPACE ( ) AND MUST STAY ONE.
    // `width: min-content` below sizes to the widest WORD, which is 'START' — so with a normal
    // space the label broke into THREE lines and left the article stranded on its own row.
    // Gluing 'A GAME' makes it the widest token instead, giving the two rows we want, and it
    // is also the right typography: never end a line on an article.
    { href: n.create, label: 'START A GAME', accent: true, wrap: true },
    ...n.extra,
    ...SHARED_LINKS,
  ];
}

// Pages that belong to no chain: they keep the navbar of the chain you arrived from.
const SHARED_PATHS = SHARED_LINKS.map((l) => l.href);
const CHAIN_MEMORY = 'tcg.chain';

/** The chain a path belongs to, or null for a shared page. */
function chainOfPath(p) {
  if (/^\/(launch\/|win\/)?arc(\/|$)/.test(p)) return 'arc';
  if (/^\/(launch\/|win\/)?robinhood(\/|$)/.test(p)) return 'robinhood';
  if (/^\/(launch\/|win\/)?base(\/|$)/.test(p)) return 'base';
  if (/^\/(launch\/|win\/)?hyperevm(\/|$)/.test(p)) return 'hyperevm';
  if (/^\/(launch\/|win\/)?arbitrum(\/|$)/.test(p)) return 'arbitrum';
  if (/^\/(launch\/|win\/)?bnb(\/|$)/.test(p)) return 'bsc';
  if (SHARED_PATHS.some((s) => p === s || p.startsWith(s + '/'))) return null;
  return 'sol';
}

const SOCIAL_LINKS = [
  { href: 'https://twitter.com/thecraziestgame', label: 'TWITTER', icon: TwitterIcon, showLabelOnDesktop: false },
  { href: 'https://t.me/thecrazygame_news',     label: 'NEWS',    icon: TelegramIcon, showLabelOnDesktop: true  },
  { href: 'https://t.me/thecrazygamebets',      label: 'BETS',    icon: TelegramIcon, showLabelOnDesktop: true  },
];

const remember = (key) => { try { window.localStorage.setItem(CHAIN_MEMORY, key); } catch (e) { /* private mode */ } };

/** SOL · BNB · ARC. Each goes to that chain's games; the current one is filled. */
function ChainSwitcher({ chain, onPick, large = false }) {
  return (
    <div role="group" aria-label="Chain" style={{ display: large ? 'flex' : 'inline-flex', width: large ? '100%' : undefined, border: '1px solid var(--border)', borderRadius: '4px', overflow: 'hidden', flex: 'none' }}>
      {CHAIN_ORDER.map((k, i) => {
        const on = k === chain;
        return (
          <Link key={k} href={NAVS[k].games} title={NAVS[k].title} aria-current={on ? 'true' : undefined}
            onClick={() => { remember(k); if (onPick) onPick(); }}
            style={{
              padding: large ? '10px 0' : '5px 7px', flex: large ? 1 : 'none', textAlign: 'center',
              fontSize: large ? '13px' : '11px', letterSpacing: '0.08em', fontWeight: 700, textDecoration: 'none',
              background: on ? 'var(--accent)' : 'transparent', color: on ? 'var(--bg)' : 'var(--text-secondary)',
              borderLeft: i ? '1px solid var(--border)' : 'none',
              // The drawer styles every <a> as a list row; the switcher's links must not inherit that.
              borderBottom: 'none', display: 'block',
            }}>
            {NAVS[k].label}
          </Link>
        );
      })}
    </div>
  );
}

export default function Navbar({ chain: forced }) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const pathname = usePathname() || '/';
  // A hidden chain's path or memory reads as a shared page: the navbar falls back rather than offering it.
  const fromPath = shown(forced || chainOfPath(pathname));
  const [remembered, setRemembered] = useState('sol');
  useEffect(() => {
    if (fromPath) { remember(fromPath); return; }
    try {
      const v = window.localStorage.getItem(CHAIN_MEMORY);
      if (shown(v)) setRemembered(v);
    } catch (e) { /* private mode: Solana's navbar */ }
  }, [fromPath]);
  const chain = fromPath || remembered;
  const nav = NAVS[chain];
  const links = linksFor(chain);
  const wallet = (block) => (chain === 'sol'
    ? <WalletMultiButton />
    : <EvmWalletButton key={chain} chain={chain} block={block} />);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e) => { if (e.key === 'Escape') setDrawerOpen(false); };
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [drawerOpen]);

  return (
    <>
      <nav style={{
        borderBottom: '1px solid var(--border)',
        padding: '0 24px',
        height: '60px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        position: 'sticky',
        top: 0,
        background: 'var(--bg)',
        zIndex: 100,
        gap: '16px',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flex: 'none' }}>
          <Link href={nav.games} style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'baseline', gap: '8px' }}>
            <span style={{
              fontFamily: 'var(--font-display)',
              fontSize: 'clamp(20px, 5vw, 28px)',
              color: 'var(--accent)',
              letterSpacing: '0.1em',
              whiteSpace: 'nowrap',
            }}>
              THE CRAZY GAME
            </span>
            <span style={{
              fontFamily: 'var(--font-display)',
              fontSize: 'clamp(20px, 5vw, 28px)',
              color: 'var(--text-muted)',
              letterSpacing: '0.1em',
              whiteSpace: 'nowrap',
            }}>BETA</span>
          </Link>
          <span className="desktop-only"><ChainSwitcher chain={chain} /></span>
        </div>

        <div className="desktop-only nav-row" style={{ display: 'flex', alignItems: 'center' }}>
          {links.map(l => (
            <Link key={l.href} href={l.href} style={{
              color: l.accent ? 'var(--accent)' : 'var(--text-secondary)',
              textDecoration: 'none', fontSize: '14px',
              // ⚠️ WRAPS ON PURPOSE, and only on desktop. One line, this label is 94px against
              // HOST's 35px and the row is ALREADY 1180px wide in a 768px viewport — the page
              // scrolls sideways on a tablet today, before this change. Broken over two lines it
              // costs the width of its longest word (41px, +6px) and 42px of height inside a 60px
              // bar, so it fits without touching the layout. `min-content` is what picks the break.
              ...(l.wrap ? { whiteSpace: 'normal', width: 'min-content', textAlign: 'center', lineHeight: 1.15 } : {}),
            }}>{l.label}</Link>
          ))}
          {/* ⭐ THE LAUNCHPAD CTA, for this chain. Deliberately NOT in the links: those render muted secondary
              text, and this is the one action the whole product exists to sell. */}
          {nav.launch ? (
          <Link href={nav.launch} style={{
            background: 'var(--accent)', color: 'var(--bg)', textDecoration: 'none',
            fontSize: '14px', fontWeight: 700, letterSpacing: '0.04em',
            padding: '9px 18px', borderRadius: '6px', whiteSpace: 'nowrap',
          }}>LAUNCH A COIN</Link>
          ) : null}
          {SOCIAL_LINKS.map(s => (
            <a key={s.href} href={s.href} target="_blank" rel="noopener noreferrer" title={s.label} style={{ color: 'var(--text-secondary)', textDecoration: 'none', display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px', letterSpacing: '0.05em' }}>
              <s.icon />
              {s.showLabelOnDesktop && <span className="nav-social-label">{s.label}</span>}
            </a>
          ))}
          <ThemeToggle />
          {wallet(false)}
        </div>

        <div className="mobile-only" style={{ display: 'flex', alignItems: 'center' }}>
          <button
            onClick={() => setDrawerOpen(true)}
            aria-label="Open menu"
            aria-expanded={drawerOpen}
            className="tap-target"
            style={{ background: 'transparent', border: '1px solid var(--border)', borderRadius: '4px', cursor: 'pointer', padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'center', justifyContent: 'center' }}
          >
            <span style={{ width: 18, height: 2, background: 'var(--text-primary)' }} />
            <span style={{ width: 18, height: 2, background: 'var(--text-primary)' }} />
            <span style={{ width: 18, height: 2, background: 'var(--text-primary)' }} />
          </button>
        </div>
      </nav>

      {drawerOpen && (
        <>
          <div className="mobile-drawer-backdrop" onClick={() => setDrawerOpen(false)} />
          <aside className="mobile-drawer" role="dialog" aria-label="Site navigation">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <span style={{ fontFamily: 'var(--font-display)', color: 'var(--accent)', fontSize: '14px', letterSpacing: '0.1em' }}>MENU</span>
              <button
                onClick={() => setDrawerOpen(false)}
                aria-label="Close menu"
                className="tap-target"
                style={{ background: 'transparent', border: 'none', color: 'var(--text-primary)', fontSize: '24px', cursor: 'pointer', padding: '8px', fontFamily: 'var(--font-body)', lineHeight: 1 }}
              >×</button>
            </div>
            <div style={{ display: 'flex', marginBottom: '14px' }}>
              <ChainSwitcher chain={chain} large onPick={() => setDrawerOpen(false)} />
            </div>
            <div style={{ marginBottom: '16px', paddingBottom: '16px', borderBottom: '1px solid var(--border)' }}>
              {wallet(true)}
            </div>
            <div style={{ marginBottom: '12px' }}>
              <ThemeToggle inline />
            </div>
            {/* Same CTA on mobile, ABOVE the muted list rather than buried in it. */}
            {nav.launch ? (
            <Link href={nav.launch} onClick={() => setDrawerOpen(false)} style={{
              background: 'var(--accent)', color: 'var(--bg)', textDecoration: 'none',
              fontSize: '15px', fontWeight: 700, letterSpacing: '0.04em',
              padding: '12px 16px', borderRadius: '6px', textAlign: 'center',
              display: 'block', marginBottom: '14px',
            }}>LAUNCH A COIN</Link>
            ) : null}
            {links.map(l => (
              <Link key={l.href} href={l.href} onClick={() => setDrawerOpen(false)} style={l.accent ? { color: 'var(--accent)' } : undefined}>{l.label}</Link>
            ))}
            <div style={{ marginTop: '16px', paddingTop: '16px', borderTop: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              {SOCIAL_LINKS.map(s => (
                <a key={s.href} href={s.href} target="_blank" rel="noopener noreferrer" onClick={() => setDrawerOpen(false)} style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <s.icon size={18} />
                  {s.label}
                </a>
              ))}
            </div>
          </aside>
        </>
      )}
    </>
  );
}
