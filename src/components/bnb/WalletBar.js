'use client';
// The connect strip shared by every EVM page. Deliberately not the Solana WalletProvider: these
// are different chains with different wallets, and a single button that means two things is how you
// end up signing on the wrong network.
//
// ⛔ IT NAMES THE CHAIN FROM THE WALLET, NOT FROM A LITERAL. It used to say "BSC" in both states,
//    which on /arc meant a green badge lying about which network a correct wallet was on, and a red
//    one telling somebody to go to the single network that page cannot transact on.
import { useCallback, useEffect, useState } from 'react';
import { shortAddr, chainOf, balanceOfToken, unwrapNative, fmt } from '@/lib/bnbGame';

const bar = {
  display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap',
  background: 'var(--bg-card)', border: '1px solid var(--border)', padding: '12px 14px', marginBottom: '20px',
};
const btn = {
  background: 'transparent', border: '1px solid var(--border)', color: 'var(--text-primary)',
  padding: '7px 12px', fontSize: '13px', cursor: 'pointer', fontFamily: 'inherit',
};

/**
 * ⭐ WINNINGS ARRIVE WRAPPED. A game in the chain's own coin holds it as WETH9 (WETH on Base and Robinhood, WHYPE on
 *    HyperEVM) and pays every winner, bounty and ROI in it. The wallet bot unwraps on the spot; on this site a MetaMask
 *    player was left holding it with no way back (2026-10-07: 1.1323 WHYPE after two HyperEVM games). So wherever this
 *    strip shows a connected wallet on the right chain, it also shows any wrapped balance and unwraps all of it in one
 *    transaction. Nothing on a chain with no WETH9 (Arc: its USDC is native and ERC-20 at once).
 */
function useWrapped(wallet) {
  const { provider, account, onChain, chainKey } = wallet;
  const c = chainKey ? chainOf(chainKey) : null;
  const wrapper = c && c.nativeWrapper ? c.nativeWrapper : null;
  const native = (c && c.viem && c.viem.nativeCurrency && c.viem.nativeCurrency.symbol) || 'ETH';
  const [held, setHeld] = useState(0n);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const read = useCallback(async () => {
    if (!wrapper || !account || !onChain) { setHeld(0n); return; }
    try { setHeld(BigInt(await balanceOfToken(wrapper, account, chainKey))); } catch { /* keep the last reading */ }
  }, [wrapper, account, onChain, chainKey]);
  useEffect(() => {
    read();
    const t = setInterval(read, 15000);
    return () => clearInterval(t);
  }, [read]);
  const unwrap = async () => {
    if (!held || busy) return;
    setBusy(true); setMsg('');
    try {
      await unwrapNative(provider, account, held, chainKey);
      setMsg(`Unwrapped ${fmt(held, 18, 6)} W${native} to ${native}.`);
      await read();
    } catch (e) {
      setMsg('Unwrap failed: ' + (e.shortMessage || e.message || String(e)));
    } finally { setBusy(false); }
  };
  return { held, busy, msg, unwrap, native, show: Boolean(wrapper && account && onChain && (held > 0n || msg)) };
}

export default function WalletBar({ wallet }) {
  const { providers, account, walletName, chainId, onChain, wantChain, error, connect, switchChain } = wallet;
  const w = useWrapped(wallet);

  return (
    <div style={bar}>
      {account ? (
        <>
          <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{walletName}</span>
          <strong style={{ fontSize: '13px' }}>{shortAddr(account)}</strong>
          {onChain
            ? <span style={{ fontSize: '11px', color: 'var(--status-open-fg)', background: 'var(--status-open-bg)', padding: '3px 7px' }}>{wantChain.label}</span>
            // Not a passive badge: every write below will fail until this is fixed, and the wallet's
            // own error for it is unhelpful. ⭐ And it is a BUTTON, because the wallet may already
            // believe it is on the right network — MetaMask picks one PER SITE, so the only thing
            // that reliably moves this page is the page asking.
            : (
              <>
                <span style={{ fontSize: '11px', color: 'var(--accent-red)' }}>
                  WRONG NETWORK (chain {chainId}) — this page plays on {wantChain.label} (chain {wantChain.id})
                </span>
                <button
                  style={{ ...btn, borderColor: 'var(--accent)', color: 'var(--accent)' }}
                  onClick={switchChain}
                >
                  SWITCH TO {String(wantChain.label).toUpperCase()}
                </button>
              </>
            )}
        </>
      ) : providers.length ? (
        <>
          <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>connect</span>
          {providers.map((p) => (
            <button key={p.info.uuid} style={btn} onClick={() => connect(p)}>{p.info.name}</button>
          ))}
        </>
      ) : (
        <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
          No EVM wallet detected. Install MetaMask or Rabby, then reload.
        </span>
      )}
      {w.show && w.held > 0n ? (
        <>
          <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
            {fmt(w.held, 18, 6)} W{w.native} <span style={{ opacity: 0.75 }}>(winnings arrive wrapped, worth 1:1)</span>
          </span>
          <button
            style={{ ...btn, borderColor: 'var(--accent)', color: 'var(--accent)', opacity: w.busy ? 0.5 : 1, cursor: w.busy ? 'wait' : 'pointer' }}
            disabled={w.busy}
            onClick={w.unwrap}
          >
            {w.busy ? 'UNWRAPPING…' : `UNWRAP TO ${w.native}`}
          </button>
        </>
      ) : null}
      {w.show && w.msg ? <span style={{ fontSize: '12px', color: /failed/.test(w.msg) ? 'var(--accent-red)' : 'var(--status-open-fg)', flexBasis: '100%' }}>{w.msg}</span> : null}
      {error ? <span style={{ fontSize: '12px', color: 'var(--accent-red)', flexBasis: '100%' }}>{error}</span> : null}
    </div>
  );
}
