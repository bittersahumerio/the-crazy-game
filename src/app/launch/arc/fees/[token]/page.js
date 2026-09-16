'use client';
// ─────────────────────────────────────────────────────────────────────────────────────────────
// /launch/arc/fees/<coin> — a TOLLY coin's trading fees: what is waiting, what collecting costs, and the
// two calls that pay the creator out.
//
// ⛔ IT IS NOT AUTOMATIC, and TOLLY shows no button for it. The coin's LP NFT lives in TOLLY's FeeLocker
//    forever; fees sit in that position until locker.collect(tokenId) splits them (permissionless), and
//    the creator's share then waits in a balance until THEY call locker.claim(USDC). Measured on
//    [test] dustpan, the first coin launched from /launch/arc.
//
// ⭐ THE COST IS SHOWN NEXT TO THE PAYOUT ON PURPOSE. A collect is ~528k gas — a fixed cost that does not
//    grow with the fees it releases. On dustpan it would have taken ~40% of a 0.106 USDC share; waiting
//    for volume is the right call, and the page should make that obvious rather than invite a bad trade.
// ─────────────────────────────────────────────────────────────────────────────────────────────
import { useState, useEffect, useCallback } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import Navbar from '@/components/Navbar';
import Tooltip from '@/components/Tooltip';
import WalletBar from '@/components/bnb/WalletBar';
import { CopyAddr } from '@/components/bnb/ui';
import { useEvmWallet } from '@/lib/evmWallet';
import { chainOf, clientFor, fmt, tokenInfo } from '@/lib/bnbGame';
import { TOLLY, tollyTokenUrl, coinFees, collectGas, canClaim, collectFees, claimFees } from '@/lib/tolly';

const CHAIN = 'arc';
const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const ZERO = '0x0000000000000000000000000000000000000000';

export default function CoinFeesPage() {
  const params = useParams();
  const token = String((params && params.token) || '');
  const valid = ADDR_RE.test(token);
  const c = chainOf(CHAIN);
  const wallet = useEvmWallet(CHAIN);
  const { provider, account, onChain: onRightChain } = wallet;

  const [info, setInfo] = useState(null);
  const [fees, setFees] = useState(undefined);      // undefined = reading, null = not a TOLLY coin
  const [gasUnits, setGasUnits] = useState(null);
  const [claimGas, setClaimGas] = useState(null);   // non-null = a simulated claim from this wallet succeeds
  const [paidWei, setPaidWei] = useState(null);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [loadErr, setLoadErr] = useState('');

  const refresh = useCallback(async () => {
    if (!valid) return;
    try {
      const pub = clientFor(CHAIN);
      const [f, i, block, fe] = await Promise.all([
        coinFees(token, account && onRightChain ? account : null),
        tokenInfo(token, CHAIN).catch(() => null),
        pub.getBlock(),
        pub.estimateFeesPerGas(),
      ]);
      setFees(f);
      setInfo(i);
      setPaidWei(BigInt(block.baseFeePerGas || 0n) + BigInt(fe.maxPriorityFeePerGas || 0n));
      if (f) setGasUnits(await collectGas(f.lpTokenId).catch(() => null));
      setClaimGas(account && onRightChain ? await canClaim(account) : null);
      setLoadErr('');
    } catch (e) {
      setLoadErr(e.shortMessage || e.message || String(e));
    }
  }, [token, valid, account, onRightChain]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 30000);
    return () => clearInterval(t);
  }, [refresh]);

  const isCreator = !!(fees && account && fees.creator.toLowerCase() === account.toLowerCase());
  const hasPayout = !!(fees && fees.payout && fees.payout !== ZERO);
  const collectCostWei = gasUnits !== null && paidWei !== null ? gasUnits * paidWei : null;
  // Gas is 18dp native and the share is 6dp USDC: compare at one scale, never across the two.
  const collectCost6 = collectCostWei === null ? null : collectCostWei / 10n ** 12n;
  const share = fees ? fees.creatorShareEstimate : null;
  const costPct = share && share > 0n && collectCost6 !== null ? Number((collectCost6 * 1000n) / share) / 10 : null;

  async function run(what, fn) {
    setErr(''); setNote(''); setBusy(what);
    try { await fn(); } catch (e) {
      const m = String(e.shortMessage || e.message || e);
      setErr(/user rejected|user denied|rejected the request/i.test(m) ? 'Cancelled in your wallet.' : m);
    } finally { setBusy(''); refresh(); }
  }

  const collectAndClaim = () => run('claim', async () => {
    if (fees.uncollectedUsdc > 0n) {
      setBusy('collecting');
      await collectFees(provider, account, fees.lpTokenId);
    }
    setBusy('claiming');
    if ((await canClaim(account)) === null) {
      setNote(fees.uncollectedUsdc > 0n
        ? 'Collected. The locker has nothing for this wallet to claim — if a payout address is set, the share went there.'
        : 'Nothing to claim yet.');
      return;
    }
    await claimFees(provider, account);
    setNote('Claimed. The USDC is in your wallet.');
  });

  const collectOnly = () => run('collecting', async () => {
    await collectFees(provider, account, fees.lpTokenId);
    setNote(hasPayout ? 'Collected. The creator’s share was paid to their payout address.' : 'Collected. The creator can now claim their share.');
  });

  const labelStyle = { fontSize: '11px', color: 'var(--text-muted)', letterSpacing: '0.05em', display: 'inline-flex', alignItems: 'center' };
  const row = (label, value, tip, strong) => (
    <div key={label} style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', padding: '12px 0', borderBottom: '1px solid var(--border)', fontSize: '14px' }}>
      <span style={labelStyle}>{label}{tip ? <Tooltip>{tip}</Tooltip> : null}</span>
      <span style={{ color: value === '—' ? 'var(--text-muted)' : 'var(--text-primary)', fontWeight: strong ? 700 : 400, textAlign: 'right' }}>{value}</span>
    </div>
  );
  const usdc6 = (v) => (v === null || v === undefined ? '—' : `${fmt(v, 6)} USDC`);
  const sym = info ? info.symbol : 'COIN';

  const onArc = account && onRightChain;
  const buttonOff = !!busy || !onArc || !fees;
  const primary = !fees ? null
    : isCreator
      ? {
        label: busy === 'collecting' ? 'COLLECTING… (1 OF 2)' : busy === 'claiming' ? 'CLAIMING… (2 OF 2)'
          : fees.uncollectedUsdc > 0n ? 'COLLECT & CLAIM' : claimGas !== null ? 'CLAIM' : 'NOTHING TO CLAIM YET',
        off: buttonOff || (fees.uncollectedUsdc === 0n && claimGas === null),
        onClick: collectAndClaim,
      }
      : hasPayout && fees.uncollectedUsdc > 0n
        ? { label: busy ? 'COLLECTING…' : 'COLLECT (PAYS THE PAYOUT ADDRESS)', off: buttonOff, onClick: collectOnly }
        : null;

  return (
    <>
      <Navbar />
      <main style={{ maxWidth: '720px', margin: '0 auto', padding: '40px 24px' }}>
        <div style={{ marginBottom: '16px', fontSize: '13px' }}>
          <Link href="/launch/arc" style={{ color: 'var(--text-muted)', textDecoration: 'none' }}>← Launch a coin</Link>
        </div>
        <h1 className="h-display-lg" style={{ marginBottom: '8px' }}>{sym} TRADING FEES</h1>
        <p style={{ color: 'var(--text-secondary)', marginBottom: '24px', fontSize: '14px' }}>
          TOLLY does not pay these out on its own: the fees wait in the pool until they are collected, and the
          creator&apos;s share waits until the creator claims it.
        </p>

        <div style={{ marginBottom: '24px' }}><WalletBar wallet={wallet} /></div>

        {!valid ? (
          <div style={{ color: 'var(--accent-red)' }}>That is not a coin address.</div>
        ) : fees === undefined ? (
          <div style={{ color: 'var(--text-muted)' }}>{loadErr || 'Reading the pool…'}</div>
        ) : fees === null ? (
          <div style={{ color: 'var(--accent-red)' }}>This address is not a coin launched on TOLLY.</div>
        ) : (
          <>
            <div style={{ border: '1px solid var(--border)', background: 'var(--bg-card)', padding: '8px 24px 16px' }}>
              {row('COIN', info ? `${info.name} (${info.symbol})` : '—')}
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', padding: '12px 0', borderBottom: '1px solid var(--border)', fontSize: '13px' }}>
                <span style={labelStyle}>ADDRESS</span>
                <span style={{ display: 'flex', gap: '14px', alignItems: 'center' }}>
                  <CopyAddr value={token} title="Click to copy the coin address" />
                  <a href={tollyTokenUrl(token)} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>TOLLY ↗</a>
                </span>
              </div>
              {row('CREATOR', isCreator ? 'you' : `${fees.creator.slice(0, 6)}…${fees.creator.slice(-4)}`)}
              {row('WAITING IN THE POOL', usdc6(fees.uncollectedUsdc),
                'Every buy pays the 1% pool fee in USDC. This is the exact amount a collect would move right now, read from the position itself.')}
              {hasPayout
                ? row('CREATOR SHARE GOES TO', `${fees.payout.slice(0, 6)}…${fees.payout.slice(-4)}`, 'A payout address is set, so the creator’s share is sent there when fees are collected — nothing to claim here.')
                : row('CREATOR SHARE (ESTIMATE)', usdc6(share),
                  'TOLLY’s split of the USDC side: 64% creator, 12% holder pot, 10% protocol, 9% buys back TOLLY, 5% buys back the coin. Sell-side fees arrive in the coin and are burned.', true)}
              {isCreator && !hasPayout ? row('ALREADY COLLECTED, READY TO CLAIM', fees.claimableUsdc === null ? '—' : usdc6(fees.claimableUsdc)) : null}
              {row('COLLECTING COSTS', collectCostWei === null ? '—' : `~${fmt(collectCostWei, 18)} USDC`,
                'A collect is about 528,000 gas, whatever the amount. The claim afterwards is small.')}
            </div>

            {costPct !== null && fees.uncollectedUsdc > 0n ? (
              <div style={{ marginTop: '14px', fontSize: '13px', color: costPct >= 25 ? 'var(--status-warn-fg)' : 'var(--text-secondary)', lineHeight: 1.6 }}>
                {costPct >= 100
                  ? `Collecting now would cost more than the share it releases. Waiting for more volume costs nothing — the gas stays the same while the fees grow.`
                  : `Collecting now would spend about ${costPct.toFixed(0)}% of the share on gas.${costPct >= 25 ? ' The gas is fixed and the fees grow with volume, so waiting makes it cheaper as a share.' : ''}`}
              </div>
            ) : null}

            {primary ? (
              <button
                onClick={primary.off ? undefined : primary.onClick}
                disabled={primary.off}
                style={{
                  width: '100%', marginTop: '22px', background: 'var(--accent)', color: '#000', border: 'none', padding: '18px',
                  fontFamily: 'var(--font-display)', fontSize: '24px', letterSpacing: '0.05em',
                  cursor: primary.off ? 'not-allowed' : 'pointer', opacity: primary.off ? 0.5 : 1,
                }}
              >{!onArc ? 'CONNECT THE CREATOR WALLET' : primary.label}</button>
            ) : (
              <div style={{ marginTop: '22px', fontSize: '13px', color: 'var(--text-muted)' }}>
                {onArc ? 'Connect the wallet that launched this coin to claim its fees.' : 'Connect a wallet to continue.'}
              </div>
            )}
            {isCreator && fees.uncollectedUsdc > 0n && !busy ? (
              <div style={{ fontSize: '11px', color: 'var(--text-muted)', textAlign: 'center', marginTop: '8px' }}>
                Two wallet prompts: collect from the pool, then claim to your wallet.
              </div>
            ) : null}
            {note ? <div style={{ marginTop: '14px', fontSize: '13px', color: 'var(--accent)' }}>{note}</div> : null}
            {err ? <div style={{ marginTop: '14px', fontSize: '13px', color: 'var(--accent-red)', lineHeight: 1.5 }}>{err}</div> : null}
            <div style={{ marginTop: '20px', fontSize: '11px', color: 'var(--text-muted)' }}>
              LP position #{String(fees.lpTokenId)} ·{' '}
              <a href={c.explorer + '/address/' + TOLLY.locker} target="_blank" rel="noreferrer" style={{ color: 'var(--text-muted)' }}>fee locker ↗</a>
            </div>
          </>
        )}
      </main>
    </>
  );
}
