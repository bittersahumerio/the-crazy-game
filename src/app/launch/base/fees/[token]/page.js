'use client';
// ─────────────────────────────────────────────────────────────────────────────────────────────
// /launch/base/fees/<coin> — a Clanker coin's creator fees: what is ready, and the two calls that pay the creator out.
// /launch/robinhood/fees/<coin> is the source, adapted to how Clanker pays.
//
// ⭐ CLANKER COLLECTS, THEN THE CREATOR CLAIMS (checked on chain 2026-10-06 on a live coin): a coin's fees build up in
//    its Uniswap V4 position, held by Clanker's locker. collectRewards(coin) moves them into Clanker's fee locker,
//    converted to WETH for coins launched here (fee preference "paired"), and claim(owner, WETH) pays the owner out.
//    BOTH CAN BE CALLED BY ANYONE and both pay only the coin's fee recipient, so this page offers them to whoever is
//    looking, the way /launch/arc's page offers COLLECT.
// ⚠️ THE FEE LOCKER IS PER OWNER AND CURRENCY: what is ready covers every coin that wallet receives the fees of.
// ⭐ THE COIN'S ADMIN CAN FIX ITS PICTURE HERE. Our first live launch (DUSTPAN, 2026-10-06) wrote its image as ipfs://bafy…,
//    which clanker.world does not show; Clanker lets the admin call updateImage, so the admin gets a button that points the
//    coin at the same picture through an https gateway. Launches since write the https link themselves.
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
import { CLANKER, chartUrl, deploymentInfo, rewardsOf, claimable, collectFees, claimFees, coinInfo, updateImage, webImage } from '@/lib/clanker';

const CHAIN = 'base';
const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

export default function ClankerCoinFeesPage() {
  const params = useParams();
  const token = String((params && params.token) || '');
  const valid = ADDR_RE.test(token);
  const c = chainOf(CHAIN);
  const wallet = useEvmWallet(CHAIN);
  const { provider, account, onChain: onRightChain } = wallet;

  const [info, setInfo] = useState(null);
  const [dep, setDep] = useState(undefined);        // undefined = reading, null = not a Clanker coin
  const [rewards, setRewards] = useState(null);     // { recipients, admins, bps }
  const [ready, setReady] = useState(null);         // { weth, coin } in the fee locker for the first recipient
  const [bot, setBot] = useState(null);             // the coin's bot, when a launch with a game named it the recipient
  const [coin, setCoin] = useState(null);           // what the coin itself holds: admin, image (Clanker allData)
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [loadErr, setLoadErr] = useState('');

  const refresh = useCallback(async () => {
    if (!valid) return;
    try {
      const [d, i] = await Promise.all([deploymentInfo(token).catch(() => null), tokenInfo(token, CHAIN).catch(() => null)]);
      setInfo(i);
      if (!d || !d.exists) { setDep(null); return; }
      setDep(d);
      const r = await rewardsOf(token);
      setRewards(r);
      const [cl, b, ci] = await Promise.all([
        r.recipients.length ? claimable(r.recipients[0], token) : Promise.resolve(null),
        fetch('/launchpad/base/bot?token=' + token).then((x) => (x.ok ? x.json() : null)).catch(() => null),
        coinInfo(token).catch(() => null),
      ]);
      setReady(cl); setBot(b && b.address ? b : null); setCoin(ci);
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

  const recipient = rewards && rewards.recipients.length ? rewards.recipients[0] : null;
  const isRecipient = !!(recipient && account && String(recipient).toLowerCase() === account.toLowerCase());
  // ⭐ A coin launched with a game names its own bot as the recipient; the bot collects and claims these itself.
  const toBot = !!(recipient && bot && String(recipient).toLowerCase() === String(bot.address).toLowerCase());
  const isAdmin = !!(coin && account && String(coin.admin).toLowerCase() === account.toLowerCase());
  const ipfsPicture = !!(coin && /^ipfs:\/\//i.test(coin.image || ''));

  async function run(kind, fn, done) {
    setErr(''); setNote(''); setBusy(kind);
    try {
      await fn();
      setNote(done);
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
  const sym = info ? info.symbol : 'COIN';
  const onBase = account && onRightChain;
  const short = (a) => `${String(a).slice(0, 6)}…${String(a).slice(-4)}`;
  const btn = (off) => ({
    flex: 1, background: 'var(--accent)', color: '#000', border: 'none', padding: '16px',
    fontFamily: 'var(--font-display)', fontSize: '20px', letterSpacing: '0.05em',
    cursor: off ? 'not-allowed' : 'pointer', opacity: off ? 0.5 : 1,
  });

  return (
    <>
      <Navbar />
      <main style={{ maxWidth: '720px', margin: '0 auto', padding: '40px 24px' }}>
        <div style={{ marginBottom: '16px', fontSize: '13px' }}>
          <Link href="/launch/base" style={{ color: 'var(--text-muted)', textDecoration: 'none' }}>← Launch a coin</Link>
        </div>
        <h1 className="h-display-lg" style={{ marginBottom: '8px' }}>{sym} TRADING FEES</h1>
        <p style={{ color: 'var(--text-secondary)', marginBottom: '24px', fontSize: '14px' }}>
          A Clanker coin&apos;s fees build up in its pool. COLLECT moves them into Clanker&apos;s fee locker, and CLAIM pays them
          to the coin&apos;s fee recipient. Anyone can press either; the money only ever goes to the recipient.
        </p>

        <div style={{ marginBottom: '24px' }}><WalletBar wallet={wallet} /></div>

        {!valid ? (
          <div style={{ color: 'var(--accent-red)' }}>That is not a coin address.</div>
        ) : dep === undefined ? (
          <div style={{ color: 'var(--text-muted)' }}>{loadErr || 'Reading Clanker…'}</div>
        ) : dep === null ? (
          <div style={{ color: 'var(--accent-red)' }}>This address is not a coin launched on Clanker.</div>
        ) : (
          <>
            <div style={{ border: '1px solid var(--border)', background: 'var(--bg-card)', padding: '8px 24px 16px' }}>
              {row('COIN', info ? `${info.name} (${info.symbol})` : '—')}
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', padding: '12px 0', borderBottom: '1px solid var(--border)', fontSize: '13px' }}>
                <span style={labelStyle}>ADDRESS</span>
                <span style={{ display: 'flex', gap: '14px', alignItems: 'center' }}>
                  <CopyAddr value={token} title="Click to copy the coin address" />
                  <a href={chartUrl(token)} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>Chart ↗</a>
                </span>
              </div>
              {toBot
                ? row('FEES GO TO', `this coin’s bot, ${short(bot.address)}`, 'The launch named the coin’s bot as its fee recipient. The bot collects and claims them by itself and bets them into the game.')
                : row('FEE RECIPIENT', !recipient ? '—' : isRecipient ? 'you' : short(recipient))}
              {String(dep.hook).toLowerCase() === CLANKER.hook.toLowerCase()
                ? row('CREATOR FEE', '1% of every buy and sale', 'Fixed at launch by Clanker’s static-fee hook. Clanker keeps its own share on top.')
                : row('FEE HOOK', short(dep.hook), 'Not the static-fee hook coins launched here use.')}
              {row('READY TO CLAIM', ready ? `${fmt(ready.weth, 18, 6)} WETH` : '—',
                'In Clanker’s fee locker for this coin’s recipient, collected from the pool. Per wallet: it covers every coin that wallet receives the fees of.', true)}
              {ready && ready.coin > 0n ? row(`READY IN ${sym}`, `${fmt(ready.coin, info ? info.decimals : 18, 2)} ${sym}`,
                'Fees taken in the coin itself, for a coin whose recipient chose to be paid in it.') : null}
            </div>

            {toBot ? (
              <div style={{ marginTop: '22px', fontSize: '13px', color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                Nothing to press: the coin’s bot collects and claims these on its own once they are worth the gas, and turns them into bets.
              </div>
            ) : (
              <div style={{ display: 'flex', gap: '12px', marginTop: '22px', flexWrap: 'wrap' }}>
                <button
                  onClick={busy || !onBase ? undefined : () => run('collecting', () => collectFees(provider, account, token), 'Collected: the pool’s fees are in Clanker’s fee locker now.')}
                  disabled={!!busy || !onBase} style={btn(!!busy || !onBase)}
                >{busy === 'collecting' ? 'COLLECTING…' : 'COLLECT'}</button>
                <button
                  onClick={busy || !onBase || !ready || ready.weth <= 0n ? undefined
                    : () => run('claiming', () => claimFees(provider, account, recipient, CLANKER.weth), `Claimed: the WETH went to ${isRecipient ? 'your wallet' : short(recipient)}.`)}
                  disabled={!!busy || !onBase || !ready || ready.weth <= 0n} style={btn(!!busy || !onBase || !ready || ready.weth <= 0n)}
                >{busy === 'claiming' ? 'CLAIMING…' : ready && ready.weth > 0n ? 'CLAIM' : 'NOTHING TO CLAIM'}</button>
              </div>
            )}
            {!onBase && !toBot ? <div style={{ marginTop: '12px', fontSize: '13px', color: 'var(--text-muted)' }}>Connect a wallet on Base to collect or claim. It pays gas only; the fees go to the recipient.</div> : null}
            {ipfsPicture && isAdmin && onBase ? (
              <div style={{ marginTop: '22px', border: '1px solid var(--border)', background: 'var(--bg-card)', padding: '14px 18px', fontSize: '13px', color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                You are this coin’s admin. Its picture is saved as an ipfs:// link, which Clanker’s site does not show. Point it at the
                same picture through a web link: one transaction, gas only.
                <div style={{ marginTop: '12px' }}>
                  <button
                    onClick={busy ? undefined : () => run('picture', () => updateImage(provider, account, token, webImage(coin.image)), 'Done: the coin’s picture is a web link now.')}
                    disabled={!!busy} style={{ ...btn(!!busy), flex: 'none', fontSize: '16px', padding: '10px 18px' }}
                  >{busy === 'picture' ? 'FIXING…' : 'FIX THE PICTURE'}</button>
                </div>
              </div>
            ) : null}
            {note ? <div style={{ marginTop: '14px', fontSize: '13px', color: 'var(--accent)' }}>{note}</div> : null}
            {err ? <div style={{ marginTop: '14px', fontSize: '13px', color: 'var(--accent-red)', lineHeight: 1.5 }}>{err}</div> : null}
            <div style={{ marginTop: '20px', fontSize: '11px', color: 'var(--text-muted)' }}>
              <a href={c.explorer + '/address/' + CLANKER.locker} target="_blank" rel="noreferrer" style={{ color: 'var(--text-muted)' }}>locker ↗</a>
              {' · '}
              <a href={c.explorer + '/address/' + CLANKER.feeLocker} target="_blank" rel="noreferrer" style={{ color: 'var(--text-muted)' }}>fee locker ↗</a>
            </div>
          </>
        )}
      </main>
    </>
  );
}
