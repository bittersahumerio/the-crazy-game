'use client';
// The connect strip shared by every EVM page. Deliberately not the Solana WalletProvider: these
// are different chains with different wallets, and a single button that means two things is how you
// end up signing on the wrong network.
//
// ⛔ IT NAMES THE CHAIN FROM THE WALLET, NOT FROM A LITERAL. It used to say "BSC" in both states,
//    which on /arc meant a green badge lying about which network a correct wallet was on, and a red
//    one telling somebody to go to the single network that page cannot transact on.
import { shortAddr } from '@/lib/bnbGame';

const bar = {
  display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap',
  background: 'var(--bg-card)', border: '1px solid var(--border)', padding: '12px 14px', marginBottom: '20px',
};
const btn = {
  background: 'transparent', border: '1px solid var(--border)', color: 'var(--text-primary)',
  padding: '7px 12px', fontSize: '13px', cursor: 'pointer', fontFamily: 'inherit',
};

export default function WalletBar({ wallet }) {
  const { providers, account, walletName, chainId, onChain, wantChain, error, connect, switchChain } = wallet;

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
      {error ? <span style={{ fontSize: '12px', color: 'var(--accent-red)', flexBasis: '100%' }}>{error}</span> : null}
    </div>
  );
}
