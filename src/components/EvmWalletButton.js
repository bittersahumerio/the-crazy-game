'use client';
// The navbar's wallet on an EVM chain — the counterpart of Solana's WalletMultiButton, shaped like it.
//
// ⭐ THE SAME HOOK AS THE PAGES' WalletBar (lib/evmWallet), for the chain the navbar is on, so it asks the
//    wallet for that chain and nothing else. Connecting here tells the page's own strip too
//    (evmWallet's 'tcg:evm-wallet' event), so the two can never show different accounts.
// ⚠️ It never picks a wallet for the person when more than one is installed: Phantom injects an EVM
//    provider too, and choosing for them is how MetaMask users end up signing in Phantom.
import { useState, useEffect, useRef } from 'react';
import { useEvmWallet } from '@/lib/evmWallet';
import { shortAddr } from '@/lib/bnbGame';

// Matches .wallet-adapter-button in globals.css, so the two chains' navbars line up.
const base = {
  background: 'transparent', border: '1px solid var(--accent)', color: 'var(--accent)',
  fontFamily: 'var(--font-body)', fontSize: '14px', height: '40px', borderRadius: '4px',
  padding: '0 16px', cursor: 'pointer', whiteSpace: 'nowrap', transition: 'background 0.2s',
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
};

// Chains whose referral page exists. BSC joins when its indexer takes claims.
const REFERRAL_PAGES = { arc: '/arc/referrals' };

export default function EvmWalletButton({ chain = 'arc', block = false }) {
  const w = useEvmWallet(chain);
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const size = block ? { width: '100%' } : {};

  useEffect(() => {
    if (!open) return;
    const away = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  const [seenAccount, setSeenAccount] = useState('');
  // Close the connect picker once a wallet connects; the connected menu opens only when clicked.
  useEffect(() => { if (w.account !== seenAccount) { setSeenAccount(w.account); setOpen(false); } }, [w.account, seenAccount]);

  if (w.account && w.onChain) {
    // ⭐ The connected address opens a small menu: the chain's referral page (Arc first, operator 2026-09-16)
    //    and a copy of the address.
    const referrals = REFERRAL_PAGES[chain];
    const item = { ...base, height: '36px', justifyContent: 'flex-start', border: '1px solid var(--border)', color: 'var(--text-primary)', width: '100%', textDecoration: 'none' };
    return (
      <div ref={ref} style={{ position: 'relative', ...size }}>
        <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="true" aria-expanded={open}
          title={`${w.walletName || 'Wallet'} · ${w.account} · ${w.wantChain.label}`} style={{ ...base, ...size }}>
          <span aria-hidden="true" style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--accent)' }} />
          {shortAddr(w.account)}
        </button>
        {open ? (
          <div role="menu" style={{
            background: 'var(--bg-card)', border: '1px solid var(--border)', padding: '8px', minWidth: '200px',
            display: 'flex', flexDirection: 'column', gap: '6px', zIndex: 150,
            ...(block ? { marginTop: '8px' } : { position: 'absolute', top: '46px', right: 0 }),
          }}>
            {referrals ? <a role="menuitem" href={referrals} style={item}>Referrals</a> : null}
            <button type="button" role="menuitem" style={item}
              onClick={() => { navigator.clipboard.writeText(w.account).catch(() => {}); setOpen(false); }}>
              Copy address
            </button>
            {/* Like Solana's wallet menu: the way out when the wrong account is connected. */}
            <button type="button" role="menuitem" style={item}
              onClick={() => { setOpen(false); w.disconnect(); }}>
              Disconnect
            </button>
          </div>
        ) : null}
      </div>
    );
  }
  if (w.account) {
    // Every write on this chain fails until the wallet is on it, and MetaMask picks a network per site.
    return (
      <button type="button" onClick={w.switchChain} title={w.error || `Your wallet is on chain ${w.chainId}`}
        style={{ ...base, ...size, borderColor: 'var(--accent-red)', color: 'var(--accent-red)' }}>
        SWITCH TO {String(w.wantChain.label).toUpperCase()}
      </button>
    );
  }

  const pick = () => {
    if (w.providers.length === 1) { w.connect(w.providers[0]); return; }
    setOpen((o) => !o);
  };
  const menu = {
    background: 'var(--bg-card)', border: '1px solid var(--border)', padding: '8px', minWidth: '220px',
    display: 'flex', flexDirection: 'column', gap: '6px', zIndex: 150,
    ...(block ? { marginTop: '8px' } : { position: 'absolute', top: '46px', right: 0 }),
  };
  return (
    <div ref={ref} style={{ position: 'relative', ...size }}>
      <button type="button" onClick={pick} aria-haspopup={w.providers.length === 1 ? undefined : 'true'} aria-expanded={open}
        style={{ ...base, ...size }}
        onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--accent-dim)'; }}
        onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}>
        Connect wallet
      </button>
      {open ? (
        <div role="menu" style={menu}>
          {w.providers.length ? w.providers.map((p) => (
            <button key={p.info.uuid} type="button" role="menuitem" onClick={() => w.connect(p)}
              style={{ ...base, height: '36px', justifyContent: 'flex-start', border: '1px solid var(--border)', color: 'var(--text-primary)', width: '100%' }}>
              {p.info.icon ? <img src={p.info.icon} alt="" width={18} height={18} /> : null}
              {p.info.name}
            </button>
          )) : (
            <span style={{ fontSize: '12px', color: 'var(--text-muted)', padding: '4px' }}>
              No EVM wallet detected. Install MetaMask or Rabby, then reload.
            </span>
          )}
          {w.error ? <span style={{ fontSize: '12px', color: 'var(--accent-red)', padding: '4px' }}>{w.error}</span> : null}
        </div>
      ) : null}
    </div>
  );
}
