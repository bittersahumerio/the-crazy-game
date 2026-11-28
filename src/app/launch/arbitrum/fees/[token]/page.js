'use client';
// ─────────────────────────────────────────────────────────────────────────────────────────────
// /launch/arbitrum/fees/<coin> — a coin's trading fees on OUR LAUNCHPAD (TcgLaunchpad, Arbitrum One). The Clanker
// fees page of 2026-11-25, switched 2026-11-26 with /launch/arbitrum.
//
// ⭐ THE LAUNCHPAD CREDITS, THE RECIPIENT CLAIMS: every buy and sale credits CREATOR_FEE_BPS of it, in ETH, to the coin's
//    fee recipient, fixed in the launch (its bot, or its creator for a coin alone); claimFees(recipient) pays all of it.
//    ANYONE CAN PRESS CLAIM and the ETH only ever goes to the recipient, so this page offers it to whoever is looking.
// ⚠️ PER RECIPIENT, NOT PER COIN: what is ready covers every coin that wallet receives the fees of.
// ─────────────────────────────────────────────────────────────────────────────────────────────
import { useState, useEffect, useCallback } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import Navbar from '@/components/Navbar';
import Tooltip from '@/components/Tooltip';
import WalletBar from '@/components/bnb/WalletBar';
import { CopyAddr } from '@/components/bnb/ui';
import { useEvmWallet } from '@/lib/evmWallet';
import { chainOf, fmt, tokenInfo } from '@/lib/bnbGame';
import { LAUNCHPAD, curveOf, feesOwed, claimFees, terms, explorerTokenUrl } from '@/lib/tcgLaunchpad';

const CHAIN = 'arbitrum';
const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const TERMS_DEPLOYED = { creatorFeeBps: 100, platformFeeBps: 50 };

export default function ArbitrumCoinFeesPage() {
  const params = useParams();
  const token = String((params && params.token) || '');
  const valid = ADDR_RE.test(token);
  const c = chainOf(CHAIN);
  const wallet = useEvmWallet(CHAIN);
  const { provider, account, onChain: onRightChain } = wallet;

  const [info, setInfo] = useState(null);
  const [curve, setCurve] = useState(undefined);    // undefined = reading, null = not a coin on our launchpad
  const [owed, setOwed] = useState(null);           // ETH wei waiting for the recipient
  const [bot, setBot] = useState(null);             // the coin's bot, when a launch with a game named it the recipient
  const [lp, setLp] = useState(TERMS_DEPLOYED);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [loadErr, setLoadErr] = useState('');

  const refresh = useCallback(async () => {
    if (!valid) return;
    try {
      const [cv, i] = await Promise.all([curveOf(token), tokenInfo(token, CHAIN).catch(() => null)]);
      setInfo(i);
      if (!cv) { setCurve(null); return; }
      setCurve(cv);
      const [o, b] = await Promise.all([
        feesOwed(cv.feeRecipient),
        fetch('/launchpad/arbitrum/bot?token=' + token).then((x) => (x.ok ? x.json() : null)).catch(() => null),
      ]);
      setOwed(o); setBot(b && b.address ? b : null);
      setLoadErr('');
    } catch (e) {
      setLoadErr(e.shortMessage || e.message || String(e));
    }
  }, [token, valid]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 30000);
    return () => clearInterval(t);
  }, [refresh]);
  useEffect(() => { terms().then(setLp).catch(() => {}); }, []);

  const recipient = curve ? curve.feeRecipient : null;
  const isRecipient = !!(recipient && account && String(recipient).toLowerCase() === account.toLowerCase());
  // ⭐ A coin launched with a game names its own bot as the recipient: claiming pays the bot, which bets it.
  const toBot = !!(recipient && bot && String(recipient).toLowerCase() === String(bot.address).toLowerCase());
  const short = (a) => `${String(a).slice(0, 6)}…${String(a).slice(-4)}`;

  async function claim() {
    const amount = owed;
    setErr(''); setNote(''); setBusy('claiming');
    try {
      await claimFees(provider, account, recipient);
      setNote(`Claimed: ${fmt(amount, 18, 6)} ETH went to ${isRecipient ? 'your wallet' : toBot ? 'the coin’s bot' : short(recipient)}.`);
    } catch (e) {
      const m = String(e.shortMessage || e.message || e);
      setErr(/user rejected|user denied|rejected the request/i.test(m) ? 'Cancelled in your wallet.' : m);
    } finally { setBusy(''); refresh(); }
  }

  const labelStyle = { fontSize: '11px', color: 'var(--text-muted)', letterSpacing: '0.05em', display: 'inline-flex', alignItems: 'center' };
  const row = (label, value, tip, strong) => (
    <div key={label} style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', padding: '12px 0', borderBottom: '1px solid var(--border)', fontSize: '14px' }}>
      <span style={labelStyle}>{label}{tip ? <Tooltip>{tip}</Tooltip> : null}</span>
      <span style={{ color: value === '—' ? 'var(--text-muted)' : 'var(--text-primary)', fontWeight: strong ? 700 : 400, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{value}</span>
    </div>
  );
  const sym = info ? info.symbol : 'COIN';
  const ready = account && onRightChain;
  const nothing = owed === null || owed <= 0n;
  const off = !!busy || !ready || nothing;

  return (
    <>
      <Navbar />
      <main style={{ maxWidth: '720px', margin: '0 auto', padding: '40px 24px' }}>
        <div style={{ marginBottom: '16px', fontSize: '13px' }}>
          <Link href="/launch/arbitrum" style={{ color: 'var(--text-muted)', textDecoration: 'none' }}>← Launch a coin</Link>
        </div>
        <h1 className="h-display-lg" style={{ marginBottom: '8px' }}>{sym} TRADING FEES</h1>
        <p style={{ color: 'var(--text-secondary)', marginBottom: '24px', fontSize: '14px' }}>
          Every buy and sale on this coin&apos;s curve credits a fee in ETH to its fee recipient. CLAIM pays out everything waiting.
          Anyone can press it; the money only ever goes to the recipient.
        </p>

        <div style={{ marginBottom: '24px' }}><WalletBar wallet={wallet} /></div>

        {!valid ? (
          <div style={{ color: 'var(--accent-red)' }}>That is not a coin address.</div>
        ) : curve === undefined ? (
          <div style={{ color: 'var(--text-muted)' }}>{loadErr || 'Reading the launchpad…'}</div>
        ) : curve === null ? (
          <div style={{ color: 'var(--accent-red)' }}>This address is not a coin launched on our launchpad.</div>
        ) : (
          <>
            <div style={{ border: '1px solid var(--border)', background: 'var(--bg-card)', padding: '8px 24px 16px' }}>
              {row('COIN', info ? `${info.name} (${info.symbol})` : '—')}
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', padding: '12px 0', borderBottom: '1px solid var(--border)', fontSize: '13px' }}>
                <span style={labelStyle}>ADDRESS</span>
                <span style={{ display: 'flex', gap: '14px', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  <CopyAddr value={token} title="Click to copy the coin address" />
                  <Link href={'/arbitrum/coin/' + token.toLowerCase()} style={{ color: 'var(--accent)', textDecoration: 'none' }}>Coin page →</Link>
                  <a href={explorerTokenUrl(token)} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>Arbiscan ↗</a>
                </span>
              </div>
              {toBot
                ? row('FEES GO TO', `this coin’s bot, ${short(bot.address)}`, 'The launch named the coin’s bot as its fee recipient, for good. Its fees are its fuel: it bets them into the game.')
                : row('FEE RECIPIENT', isRecipient ? 'you' : short(recipient), 'Named in the launch and fixed for good.')}
              {row('CREATOR FEE', `${lp.creatorFeeBps / 100}% of every buy and sale, in ETH`,
                `The same for every coin on this launchpad. The Crazy Game takes ${lp.platformFeeBps / 100}% on top, separately.`)}
              {row('READY TO CLAIM', owed === null ? '—' : `${fmt(owed, 18, 6)} ETH`,
                'Credited by the launchpad to this coin’s fee recipient. Per wallet: it covers every coin that wallet receives the fees of.', true)}
            </div>

            <div style={{ display: 'flex', gap: '12px', marginTop: '22px' }}>
              <button onClick={off ? undefined : claim} disabled={off}
                style={{ flex: 1, background: 'var(--accent)', color: '#000', border: 'none', padding: '16px', fontFamily: 'var(--font-display)', fontSize: '20px',
                  letterSpacing: '0.05em', cursor: off ? 'not-allowed' : 'pointer', opacity: off ? 0.5 : 1 }}>
                {busy === 'claiming' ? 'CLAIMING…' : nothing ? 'NOTHING TO CLAIM' : toBot ? 'CLAIM FOR THE BOT' : 'CLAIM'}
              </button>
            </div>
            {!ready ? <div style={{ marginTop: '12px', fontSize: '13px', color: 'var(--text-muted)' }}>Connect a wallet on Arbitrum to claim. It pays gas only; the fees go to the recipient.</div> : null}
            {toBot ? <div style={{ marginTop: '12px', fontSize: '13px', color: 'var(--text-secondary)', lineHeight: 1.6 }}>Claiming pays the coin&apos;s bot, which bets the fees into the game.</div> : null}
            {note ? <div role="status" style={{ marginTop: '14px', fontSize: '13px', color: 'var(--accent)' }}>{note}</div> : null}
            {err ? <div role="alert" style={{ marginTop: '14px', fontSize: '13px', color: 'var(--accent-red)', lineHeight: 1.5 }}>{err}</div> : null}
            <div style={{ marginTop: '20px', fontSize: '11px', color: 'var(--text-muted)' }}>
              <a href={c.explorer + '/address/' + LAUNCHPAD} target="_blank" rel="noreferrer" style={{ color: 'var(--text-muted)' }}>launchpad ↗</a>
            </div>
          </>
        )}
      </main>
    </>
  );
}
