'use client';
// ─────────────────────────────────────────────────────────────────────────────────────────────
// /launch/robinhood/fees/<coin> — a pons coin's trading fees: what is waiting, what is ready, and the one call that
// pays the creator out. /launch/arc/fees/<coin> is the source, adapted to how pons pays.
//
// ⭐ PONS SWEEPS, THE CREATOR CLAIMS (measured on a live curve, lib/pons.js): a trade's fees stay on the coin's curve
//    until pons' own fee-sweep operator moves them into its Fee Escrow, and only that operator can (sweepFees reverts
//    for anyone else). So where Arc's page has COLLECT and CLAIM, this one has CLAIM alone, and says what is still on
//    the curve waiting for pons.
// ⚠️ THE ESCROW IS PER RECIPIENT, NOT PER COIN: what is ready to claim covers every coin this wallet receives the
//    creator fees of, and one claim takes all of it.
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
import { PONS, ponsTokenUrl, launchedToken, curveFees, escrowBalance, claimEscrow } from '@/lib/pons';

const CHAIN = 'robinhood';
const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

export default function PonsCoinFeesPage() {
  const params = useParams();
  const token = String((params && params.token) || '');
  const valid = ADDR_RE.test(token);
  const c = chainOf(CHAIN);
  const wallet = useEvmWallet(CHAIN);
  const { provider, account, onChain: onRightChain } = wallet;

  const [info, setInfo] = useState(null);
  const [lt, setLt] = useState(undefined);          // undefined = reading, null = not a pons coin
  const [curve, setCurve] = useState(null);         // { taxWaiting, protocolShareBps }
  const [ready, setReady] = useState(null);         // escrow balance of the creator fee recipient, wei
  const [bot, setBot] = useState(null);             // the coin's bot, when a launch with a game named it the recipient
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [loadErr, setLoadErr] = useState('');

  const refresh = useCallback(async () => {
    if (!valid) return;
    try {
      const [l, i] = await Promise.all([launchedToken(token).catch(() => null), tokenInfo(token, CHAIN).catch(() => null)]);
      setInfo(i);
      if (!l || !l.exists) { setLt(null); return; }
      setLt(l);
      const [cf, esc, b] = await Promise.all([
        curveFees(l.curve).catch(() => null), escrowBalance(l.creatorFeeRecipient),
        fetch('/launchpad/robinhood/bot?token=' + token).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]);
      setCurve(cf); setReady(esc); setBot(b && b.address ? b : null);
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

  const isCreator = !!(lt && account && String(lt.creatorFeeRecipient).toLowerCase() === account.toLowerCase());
  // ⭐ A coin launched with a game names its own bot as the recipient; the bot claims these itself (rh-bot), so there
  //    is nobody here to press claim.
  const toBot = !!(lt && bot && String(lt.creatorFeeRecipient).toLowerCase() === String(bot.address).toLowerCase());

  async function claim() {
    setErr(''); setNote(''); setBusy('claiming');
    try {
      const out = await claimEscrow(provider, account);
      setNote(`Claimed ${fmt(out.amount, 18, 6)} ETH. It is in your wallet.`);
    } catch (e) {
      const m = String(e.shortMessage || e.message || e);
      setErr(/user rejected|user denied|rejected the request/i.test(m) ? 'Cancelled in your wallet.' : m);
    } finally { setBusy(''); refresh(); }
  }

  const labelStyle = { fontSize: '11px', color: 'var(--text-muted)', letterSpacing: '0.05em', display: 'inline-flex', alignItems: 'center' };
  const row = (label, value, tip, strong) => (
    <div key={label} style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', padding: '12px 0', borderBottom: '1px solid var(--border)', fontSize: '14px' }}>
      <span style={labelStyle}>{label}{tip ? <Tooltip>{tip}</Tooltip> : null}</span>
      <span style={{ color: value === '—' ? 'var(--text-muted)' : 'var(--text-primary)', fontWeight: strong ? 700 : 400, textAlign: 'right' }}>{value}</span>
    </div>
  );
  const eth = (v) => (v === null || v === undefined ? '—' : `${fmt(v, 18, 6)} ETH`);
  const sym = info ? info.symbol : 'COIN';
  const onRh = account && onRightChain;
  const creatorShare = curve ? 100 - curve.protocolShareBps / 100 : null;
  const graduated = !!(lt && Number(lt.phase) !== 0);

  return (
    <>
      <Navbar />
      <main style={{ maxWidth: '720px', margin: '0 auto', padding: '40px 24px' }}>
        <div style={{ marginBottom: '16px', fontSize: '13px' }}>
          <Link href="/launch/robinhood" style={{ color: 'var(--text-muted)', textDecoration: 'none' }}>← Launch a coin</Link>
        </div>
        <h1 className="h-display-lg" style={{ marginBottom: '8px' }}>{sym} TRADING FEES</h1>
        <p style={{ color: 'var(--text-secondary)', marginBottom: '24px', fontSize: '14px' }}>
          pons does not send these to your wallet: it moves them from the coin into its fee escrow on its own schedule,
          and the creator claims them from there.
        </p>

        <div style={{ marginBottom: '24px' }}><WalletBar wallet={wallet} /></div>

        {!valid ? (
          <div style={{ color: 'var(--accent-red)' }}>That is not a coin address.</div>
        ) : lt === undefined ? (
          <div style={{ color: 'var(--text-muted)' }}>{loadErr || 'Reading pons…'}</div>
        ) : lt === null ? (
          <div style={{ color: 'var(--accent-red)' }}>This address is not a coin launched on pons.</div>
        ) : (
          <>
            <div style={{ border: '1px solid var(--border)', background: 'var(--bg-card)', padding: '8px 24px 16px' }}>
              {row('COIN', info ? `${info.name} (${info.symbol})` : '—')}
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', padding: '12px 0', borderBottom: '1px solid var(--border)', fontSize: '13px' }}>
                <span style={labelStyle}>ADDRESS</span>
                <span style={{ display: 'flex', gap: '14px', alignItems: 'center' }}>
                  <CopyAddr value={token} title="Click to copy the coin address" />
                  <a href={ponsTokenUrl(token)} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>pons ↗</a>
                </span>
              </div>
              {toBot
                ? row('FEES GO TO', `this coin’s bot, ${String(bot.address).slice(0, 6)}…${String(bot.address).slice(-4)}`, 'The launch named the coin’s bot as its creator fee recipient. The bot claims them from pons’ escrow by itself and bets them into the game.')
                : row('CREATOR', isCreator ? 'you' : `${String(lt.creatorFeeRecipient).slice(0, 6)}…${String(lt.creatorFeeRecipient).slice(-4)}`)}
              {row('CREATOR TAX', `${Number(lt.creatorTaxBps) / 100}% of every buy and sale`, 'Fixed at launch, and all of it goes to the creator.')}
              {row('SHARE OF THE 1% TRADING FEE', creatorShare === null ? '—' : `${creatorShare}% to the creator`,
                'pons keeps the rest, read from the coin’s curve (protocolFeeShareBps).')}
              {graduated
                ? row('ON THE CURVE', 'graduated', 'This coin has moved to its Uniswap pool; its fees come from the pool now, and pons sweeps those too.')
                : row('CREATOR TAX WAITING ON THE CURVE', eth(curve ? curve.taxWaiting : null),
                  'Taken from trades and not yet swept by pons into its escrow. Your share of the trading fee waits alongside it.')}
              {row('READY TO CLAIM', eth(ready),
                'In pons’ fee escrow for this coin’s creator. The escrow is per wallet, so this covers every coin that wallet receives the fees of, and one claim takes all of it.', true)}
            </div>

            {toBot ? (
              <div style={{ marginTop: '22px', fontSize: '13px', color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                Nothing to press: the coin’s bot claims these from pons’ escrow on its own once they are worth the gas, and turns them into bets.
              </div>
            ) : isCreator ? (
              <button
                onClick={busy || !onRh || !ready ? undefined : claim}
                disabled={!!busy || !onRh || !ready}
                style={{
                  width: '100%', marginTop: '22px', background: 'var(--accent)', color: '#000', border: 'none', padding: '18px',
                  fontFamily: 'var(--font-display)', fontSize: '24px', letterSpacing: '0.05em',
                  cursor: busy || !onRh || !ready ? 'not-allowed' : 'pointer', opacity: busy || !onRh || !ready ? 0.5 : 1,
                }}
              >{busy ? 'CLAIMING…' : ready ? 'CLAIM' : 'NOTHING TO CLAIM YET'}</button>
            ) : (
              <div style={{ marginTop: '22px', fontSize: '13px', color: 'var(--text-muted)' }}>
                {onRh ? 'Connect the wallet that launched this coin to claim its fees.' : 'Connect a wallet to continue.'}
              </div>
            )}
            {note ? <div style={{ marginTop: '14px', fontSize: '13px', color: 'var(--accent)' }}>{note}</div> : null}
            {err ? <div style={{ marginTop: '14px', fontSize: '13px', color: 'var(--accent-red)', lineHeight: 1.5 }}>{err}</div> : null}
            <div style={{ marginTop: '20px', fontSize: '11px', color: 'var(--text-muted)' }}>
              <a href={c.explorer + '/address/' + lt.curve} target="_blank" rel="noreferrer" style={{ color: 'var(--text-muted)' }}>curve ↗</a>
              {' · '}
              <a href={c.explorer + '/address/' + PONS.feeEscrow} target="_blank" rel="noreferrer" style={{ color: 'var(--text-muted)' }}>fee escrow ↗</a>
            </div>
          </>
        )}
      </main>
    </>
  );
}
