'use client';
// ─────────────────────────────────────────────────────────────────────────────────────────────
// evmWallet — connect an EVM wallet, on BSC, without the window.ethereum trap.
//
// Lifted out of /launch/bnb, which discovered all of this the hard way and is now the second
// caller rather than the only one. Two copies of wallet-connection logic drift, and the failure
// mode is "works in one place, opens the wrong extension in the other".
//
// ⚠️ NEVER REACH FOR window.ethereum FIRST. Phantom injects an EVM provider too, so with both
// extensions installed window.ethereum is whichever one won the injection race — pressing connect
// opened Phantom instead of MetaMask. EIP-6963 fixes it: every wallet announces itself and the
// user picks. The returned `provider` is the chosen EIP-1193 object and must be used for EVERY
// subsequent request; going back to window.ethereum anywhere re-introduces the bug.
// ─────────────────────────────────────────────────────────────────────────────────────────────
import { useState, useEffect, useCallback, useRef } from 'react';
import { spendEvmRef } from './referralRef';

export const BSC_CHAIN_ID = 56;
export const BSC_CHAIN_HEX = '0x38';

/**
 * ⛔ WHICH NETWORK THIS PAGE IS FOR. It used to be BSC, unconditionally, in a hook every EVM page
 * shares — so /arc would have asked a visitor's wallet to switch to BNB Chain before they touched
 * anything. Moving somebody's wallet to the wrong network is not a wrong label, it is a wrong act.
 */
const EXPECTED = {
  bsc: { id: 56, hex: '0x38', label: 'BNB Chain' },
  arc: { id: 5042, hex: '0x13b2', label: 'Arc' },
  robinhood: { id: 4663, hex: '0x1237', label: 'Robinhood Chain' },
  base: { id: 8453, hex: '0x2105', label: 'Base' },
  hyperevm: { id: 999, hex: '0x3e7', label: 'HyperEVM' },
  arbitrum: { id: 42161, hex: '0xa4b1', label: 'Arbitrum One' },
};
const expect = (key) => EXPECTED[key] || EXPECTED.bsc;

/**
 * WHICH wallet was chosen, so the reconnect goes back to the same one. The rdns and nothing else:
 * no address, no key, nothing an onlooker could not read off the screen anyway.
 *
 * ⚠️ Remembering WHICH is not optional on this stack. EIP-6963 exists here because Phantom also
 *    injects an EVM provider, so "reconnect to whatever answers" is how somebody who picked
 *    MetaMask silently comes back as Phantom — the exact bug the 6963 discovery was added to fix.
 */
const PICKED = 'tcg.evm.wallet';
const remember = (rdns) => { try { window.localStorage.setItem(PICKED, rdns || ''); } catch (e) { /* private mode */ } };
const forget = () => { try { window.localStorage.removeItem(PICKED); } catch (e) { /* private mode */ } };
// ⭐ One page can hold several copies of this hook — the navbar's wallet button and the page's own strip. A copy
//    that connects says so, and the others pick up the same wallet, so they never show different accounts.
const PEER_EVENT = 'tcg:evm-wallet';
const picked = () => { try { return window.localStorage.getItem(PICKED) || ''; } catch (e) { return ''; } };

/**
 * Discovery + connection. Returns the announced wallets, the connected account, and the raw
 * provider. Nothing here signs anything on its own.
 */
export function useEvmWallet(chainKey = 'bsc') {
  const want = expect(chainKey);
  const [providers, setProviders] = useState([]);
  const [provider, setProvider] = useState(null);
  const [walletName, setWalletName] = useState('');
  const [account, setAccount] = useState('');
  const [chainId, setChainId] = useState(null);
  const [error, setError] = useState('');

  // Only ever restore once per mount, however many wallets announce themselves.
  const restored = useRef(false);

  useEffect(() => {
    const found = new Map();

    /**
     * Silently pick up a connection the wallet already holds. eth_accounts does NOT prompt: it
     * answers with what this site is already authorised for, or an empty array. A wallet the user
     * has disconnected on their side therefore reports nothing and we stay logged out, which is
     * the behaviour they asked for by disconnecting.
     */
    const restore = async (entry) => {
      if (restored.current) return;
      try {
        const accounts = await entry.provider.request({ method: 'eth_accounts' });
        if (!accounts || !accounts.length) return;
        const chain = parseInt(await entry.provider.request({ method: 'eth_chainId' }), 16);
        restored.current = true;
        setProvider(entry.provider);
        setWalletName(entry.info.name || 'wallet');
        setAccount(accounts[0]);
        setChainId(chain);
      } catch (e) { /* a wallet that will not answer is simply one we do not restore */ }
    };

    const onAnnounce = (e) => {
      const d = e.detail;
      if (!d || !d.info || !d.provider) return;
      found.set(d.info.uuid, d);
      setProviders([...found.values()]);
      if (d.info.rdns && d.info.rdns === picked()) restore(d);
    };
    window.addEventListener('eip6963:announceProvider', onAnnounce);
    const onPeer = (e) => {
      // A copy of this hook that DISCONNECTED says so, and every other copy drops the same session with it.
      if (e && e.detail && e.detail.disconnect) {
        restored.current = false;
        setProvider(null); setWalletName(''); setAccount(''); setChainId(null);
        return;
      }
      const rdns = e && e.detail && e.detail.rdns;
      const entry = [...found.values()].find((x) => x.info.rdns === rdns);
      if (!entry) return;
      restored.current = false;
      restore(entry);
    };
    window.addEventListener(PEER_EVENT, onPeer);
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    // Wallets predating EIP-6963 never announce. Only THEN is window.ethereum a reasonable guess.
    const t = setTimeout(() => {
      if (found.size === 0 && typeof window !== 'undefined' && window.ethereum) {
        const legacy = { info: { uuid: 'legacy', name: 'Injected wallet', rdns: 'legacy' }, provider: window.ethereum };
        found.set('legacy', legacy);
        setProviders([legacy]);
        if (picked() === 'legacy') restore(legacy);
      }
    }, 700);
    return () => { window.removeEventListener('eip6963:announceProvider', onAnnounce); window.removeEventListener(PEER_EVENT, onPeer); clearTimeout(t); };
  }, []);

  // ⭐ A REFERRAL IS BOUND THE MOMENT AN EVM WALLET CONNECTS, on any page: launch, host, play or the navbar. It
  //    was bound only on a game page, so a referred visitor who launched a coin or hosted a game was never
  //    bound. Spent once (lib/referralRef.js clears it first), so several copies of this hook cannot double it.
  useEffect(() => { if (account) spendEvmRef(account); }, [account]);

  // A wallet can switch account or network under us at any time, and a page that keeps showing the
  // old one will happily build a transaction for the wrong address. Track both.
  useEffect(() => {
    if (!provider) return;
    // ⛔ AN EMPTY LIST IS A DISCONNECT, and it has to be honoured or the next page would restore
    //    the session the user just ended in their wallet.
    const onAccounts = (accs) => {
      const next = (accs && accs[0]) || '';
      if (!next) { forget(); restored.current = false; setProvider(null); setWalletName(''); }
      setAccount(next);
    };
    const onChain = (hex) => setChainId(parseInt(hex, 16));
    provider.on?.('accountsChanged', onAccounts);
    provider.on?.('chainChanged', onChain);
    return () => {
      provider.removeListener?.('accountsChanged', onAccounts);
      provider.removeListener?.('chainChanged', onChain);
    };
  }, [provider]);

  /**
   * Move THIS SITE to the chain the page is for. Separate from connect() because the wallet can
   * wander off afterwards -- and because MetaMask scopes the selected network per site, so
   * "switch it in your wallet" is advice that can be followed and still not work.
   *
   * ⛔ Still no wallet_addEthereumChain. 4902 means the wallet has never heard of this network, and
   *    pushing an RPC URL and a chain id at somebody's wallet is not ours to do -- say so instead.
   */
  const switchChain = useCallback(async () => {
    setError('');
    if (!provider) return;
    try {
      await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: want.hex }] });
      setChainId(parseInt(await provider.request({ method: 'eth_chainId' }), 16));
    } catch (e) {
      const code = e && (e.code || (e.data && e.data.originalError && e.data.originalError.code));
      setError(code === 4902
        ? `Your wallet does not have ${want.label} (chain ${want.id}) yet. Add it in the wallet, then press this again.`
        : (e.shortMessage || e.message || String(e)));
    }
  }, [provider, want]);

  const connect = useCallback(async (entry) => {
    setError('');
    if (!entry || !entry.provider) { setError('No EVM wallet found. Install MetaMask or Rabby.'); return; }
    const p = entry.provider;
    try {
      const accounts = await p.request({ method: 'eth_requestAccounts' });
      let chain = parseInt(await p.request({ method: 'eth_chainId' }), 16);
      if (chain !== want.id) {
        // Throws 4902 if the wallet has never seen BSC; the user adds the network themselves rather
        // than us pushing a chain config at them.
        await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: want.hex }] });
        chain = parseInt(await p.request({ method: 'eth_chainId' }), 16);
      }
      restored.current = true;
      remember(entry.info.rdns);
      setProvider(p);
      setWalletName(entry.info.name || 'wallet');
      setAccount(accounts[0]);
      setChainId(chain);
      window.dispatchEvent(new CustomEvent(PEER_EVENT, { detail: { rdns: entry.info.rdns } }));
    } catch (e) { setError(e.shortMessage || e.message || String(e)); }
  }, []);

  /**
   * ⭐ DISCONNECT, which did not exist: a visitor who connected the wrong account had no way out on our side, and
   *    every page restored the same account again (operator, 2026-09-25). Forget the remembered wallet so nothing
   *    restores it, drop the session in every copy of this hook, and ask the wallet to drop this site's permission
   *    (EIP-2255 wallet_revokePermissions; MetaMask supports it), so the next Connect asks which account again.
   *    A wallet that cannot revoke is still disconnected HERE.
   */
  const disconnect = useCallback(async () => {
    const p = provider;
    forget();
    restored.current = false;
    setProvider(null); setWalletName(''); setAccount(''); setChainId(null); setError('');
    window.dispatchEvent(new CustomEvent(PEER_EVENT, { detail: { disconnect: true } }));
    if (p) {
      try { await p.request({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] }); } catch (e) { /* not every wallet can */ }
    }
  }, [provider]);

  return {
    providers, provider, account, walletName, chainId, error, connect, switchChain, disconnect,
    // `onChain` is the honest name; `onBsc` stays as an alias so nothing that still reads it
    // breaks, but it means "on the chain this page is for" and not "on BSC".
    onChain: chainId === want.id,
    onBsc: chainId === want.id,
    wantChain: want,
    // The CHAINS key this hook was opened for, so shared pieces (WalletBar) can read that chain's own contracts.
    chainKey,
    setError,
  };
}
