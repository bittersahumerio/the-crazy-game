'use client';
// A chain's referral page: your link, who you referred, what you have earned, and CLAIM.
//
// ⭐ THE CLAIM IS SOLANA'S, SIGNED BY AN EVM WALLET. The server hands back the exact lines to sign for the
//    balance it holds (GET /api/bnb/referral/balance), a single-use nonce comes from POST /api/auth/nonce,
//    the wallet personal_signs that canonical message, and POST /api/bnb/referral/claim verifies the
//    signature over that exact amount and queues it. The chain's indexer — the only process holding the
//    payout key — pays it, usually within half a minute. This page never builds an amount of its own.
// ⚠️ The link works from any Arc page: the games list and every game page keep ?ref, and the referral is
//    bound the first time that visitor connects a wallet on a game page (first write wins, forever).
import { useCallback, useEffect, useState } from 'react';
import { toHex } from 'viem';
import Navbar from '@/components/Navbar';
import WalletBar from '@/components/bnb/WalletBar';
import { ChainBanner } from '@/components/chain/GamesList';
import { useEvmWallet } from '@/lib/evmWallet';
import { chainOf, shortAddr } from '@/lib/bnbGame';

const API = process.env.NEXT_PUBLIC_API_URL || '';
const DOMAIN = 'thecrazygame.fun';          // backend signedMessage.js DOMAIN
const OPEN = new Set(['requested', 'processing']);

const card = { background: 'var(--bg-card)', border: '1px solid var(--border)', padding: '20px' };
const label = { fontSize: '10px', color: 'var(--text-muted)', letterSpacing: '0.1em', marginBottom: '6px' };
const big = { fontFamily: 'var(--font-display)', fontSize: '34px', color: 'var(--text-primary)', lineHeight: 1.05 };

/** Native 18dp as a person reads it: up to six decimals, no trailing zeros past two. */
function amount(wei) {
  const w = BigInt(wei || 0);
  const whole = w / 10n ** 18n;
  const frac = String((w % 10n ** 18n) / 10n ** 12n).padStart(6, '0').replace(/0{1,4}$/, '');
  return `${whole.toLocaleString('en-US')}.${frac.length < 2 ? frac.padEnd(2, '0') : frac}`;
}

function claimLine(claim, symbol, explorer) {
  if (!claim) return null;
  const tx = claim.txHash
    ? <> · <a href={explorer + '/tx/' + claim.txHash} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>transaction</a></> : null;
  const amt = `${amount(claim.amountWei)} ${symbol}`;
  if (OPEN.has(claim.status)) return <span>Paying {amt} — usually under a minute.</span>;
  if (claim.status === 'submitted' && claim.payoutStatus !== 'confirmed') return <span>Sent {amt}, waiting for the chain to confirm it{tx}.</span>;
  if (claim.status === 'paid' || claim.payoutStatus === 'confirmed') return <span style={{ color: 'var(--accent)' }}>Paid {amt}{tx}.</span>;
  const why = String(claim.reason || '');
  if (why.startsWith('stale')) return <span>Your balance changed while you were signing, so nothing was paid. Press claim again to sign the new amount.</span>;
  return <span style={{ color: 'var(--accent-red)' }}>The last claim paid nothing: {why || 'no reason was recorded'}.</span>;
}

export default function ReferralsPage({ chain = 'arc' }) {
  const c = chainOf(chain);
  const wallet = useEvmWallet(chain);
  const { account, provider } = wallet;
  const [balance, setBalance] = useState(null);
  const [referred, setReferred] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [link, setLink] = useState('');

  useEffect(() => {
    if (!account) { setLink(''); return; }
    setLink(`${window.location.origin}${c.home}?ref=${account.toLowerCase()}`);
  }, [account, c.home]);

  const refresh = useCallback(async () => {
    if (!account) { setBalance(null); setReferred(null); return; }
    const lower = account.toLowerCase();
    try {
      const [b, r] = await Promise.all([
        fetch(`${API}/api/bnb/referral/balance/${lower}?chain=${chain}`).then((x) => x.json()),
        fetch(`${API}/api/bnb/referrals/${lower}`).then((x) => x.json()),
      ]);
      if (b.error) setError(b.error); else setBalance(b);
      if (!r.error) setReferred(r);
    } catch (e) {
      setError('Could not reach the referral service.');
    }
  }, [account, chain]);

  useEffect(() => { refresh(); }, [refresh]);
  // While a claim is being paid, follow it.
  const open = balance && balance.claim && (OPEN.has(balance.claim.status) || (balance.claim.status === 'submitted' && balance.claim.payoutStatus !== 'confirmed'));
  useEffect(() => {
    if (!open) return;
    const t = setInterval(refresh, 4000);
    return () => clearInterval(t);
  }, [open, refresh]);

  async function claim() {
    setError('');
    if (!account || !provider) return;
    const lower = account.toLowerCase();
    setBusy('preparing');
    try {
      // Fresh: the amount signed must be the server's figure at this moment.
      const b = await fetch(`${API}/api/bnb/referral/balance/${lower}?chain=${chain}`).then((x) => x.json());
      if (b.error) throw new Error(b.error);
      setBalance(b);
      if (BigInt(b.pendingWei) < BigInt(b.minWei)) throw new Error(`The minimum claim is ${amount(b.minWei)} ${b.symbol}.`);
      const n = await fetch(`${API}/api/auth/nonce`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ wallet: lower, purpose: b.purpose }),
      }).then((x) => x.json());
      if (!n.nonce) throw new Error(n.error || 'Could not start the claim.');
      // signedMessage.js buildMessage, line for line.
      const message = [
        b.purpose, `Wallet: ${lower}`,
        ...Object.entries(b.payload).map(([k, v]) => `${k}: ${v}`),
        `Nonce: ${n.nonce}`, `Exp: ${n.exp}`, `Domain: ${DOMAIN}`,
      ].join('\n');
      setBusy('signing');
      const signature = await provider.request({ method: 'personal_sign', params: [toHex(message), account] });
      setBusy('sending');
      const r = await fetch(`${API}/api/bnb/referral/claim`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ wallet: lower, chain, message, signature }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'The claim was refused.');
      await refresh();
    } catch (e) {
      const m = String((e && (e.shortMessage || e.message)) || e);
      setError(/rejected|denied/i.test(m) ? 'Cancelled in your wallet. Nothing was claimed.' : m);
    } finally {
      setBusy('');
    }
  }

  const pending = balance ? BigInt(balance.pendingWei) : 0n;
  const canClaim = balance && !open && pending >= BigInt(balance.minWei) && !busy;

  return (
    <>
      <Navbar />
      <main style={{ maxWidth: '900px', margin: '0 auto', padding: '40px 24px' }}>
        <ChainBanner chain={chain} />
        <h1 className="h-display-lg" style={{ marginBottom: '8px' }}>REFERRALS</h1>
        <p style={{ color: 'var(--text-secondary)', fontSize: '14px', maxWidth: '62ch', marginBottom: '24px', lineHeight: 1.6 }}>
          Share your link. Anyone who opens it and then connects a wallet on {/^[AEIOU]/i.test(c.label) ? 'an' : 'a'} {c.label} game is referred by you for
          good, and you earn 20% of the platform fees their bets and games realize — paid in {balance ? balance.symbol : 'USDC'} on {c.label}.
        </p>
        <div style={{ marginBottom: '24px' }}><WalletBar wallet={wallet} /></div>

        {!account ? (
          <div style={{ ...card, color: 'var(--text-secondary)' }}>Connect a wallet to see your link and your earnings.</div>
        ) : (
          <div style={{ display: 'grid', gap: '16px' }}>
            <div style={card}>
              <div style={label}>YOUR LINK</div>
              <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                <code style={{ fontSize: '13px', color: 'var(--text-primary)', wordBreak: 'break-all', flex: '1 1 320px' }}>{link}</code>
                <button type="button"
                  onClick={() => { navigator.clipboard.writeText(link).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {}); }}
                  style={{ background: 'transparent', border: '1px solid var(--accent)', color: 'var(--accent)', padding: '8px 14px', cursor: 'pointer', fontFamily: 'inherit', fontSize: '12px', letterSpacing: '0.06em' }}>
                  {copied ? 'COPIED' : 'COPY'}
                </button>
              </div>
            </div>

            <div className="grid-stats-4" style={{ gap: '12px', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
              <div style={card}>
                <div style={label}>REFERRED</div>
                <div style={big}>{referred ? referred.count : '—'}</div>
              </div>
              <div style={card}>
                <div style={label}>CLAIMABLE</div>
                <div style={big}>{balance ? amount(balance.pendingWei) : '—'}</div>
                <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>{balance ? balance.symbol : ''}</div>
              </div>
              <div style={card}>
                <div style={label}>EARNED IN TOTAL</div>
                <div style={big}>{balance ? amount(balance.earnedWei) : '—'}</div>
                <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>{balance ? balance.symbol : ''}</div>
              </div>
            </div>

            <div style={{ ...card, display: 'grid', gap: '12px' }}>
              <div style={{ display: 'flex', gap: '14px', alignItems: 'center', flexWrap: 'wrap' }}>
                <button type="button" onClick={claim} disabled={!canClaim}
                  style={{
                    background: canClaim ? 'var(--accent)' : 'transparent', color: canClaim ? '#000' : 'var(--text-muted)',
                    border: '1px solid ' + (canClaim ? 'var(--accent)' : 'var(--border)'), padding: '12px 24px',
                    fontWeight: 700, fontSize: '13px', letterSpacing: '0.06em', cursor: canClaim ? 'pointer' : 'not-allowed', fontFamily: 'inherit',
                  }}>
                  {busy === 'signing' ? 'SIGN IN YOUR WALLET…' : busy ? 'CLAIMING…'
                    : `CLAIM ${balance ? amount(balance.pendingWei) + ' ' + balance.symbol : ''}`}
                </button>
                {balance && pending < BigInt(balance.minWei) ? (
                  <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>The minimum claim is {amount(balance.minWei)} {balance.symbol}.</span>
                ) : (
                  <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>You sign a message; no transaction and no gas on your side.</span>
                )}
              </div>
              {balance && balance.claim ? <div style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>{claimLine(balance.claim, balance.symbol, c.explorer)}</div> : null}
              {error ? <div style={{ fontSize: '13px', color: 'var(--accent-red)' }}>{error}</div> : null}
            </div>

            {referred && referred.count ? (
              <div style={card}>
                <div style={label}>WALLETS YOU REFERRED</div>
                <div style={{ display: 'grid', gap: '6px' }}>
                  {referred.referred.map((x) => (
                    <div key={x.wallet} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                      <a href={c.explorer + '/address/' + x.wallet} target="_blank" rel="noreferrer" style={{ color: 'var(--text-primary)' }}>{shortAddr(x.wallet)}</a>
                      <span style={{ color: 'var(--text-muted)' }}>{new Date(x.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        )}
      </main>
    </>
  );
}
