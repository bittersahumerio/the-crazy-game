'use client';
// EVM wallets on a Solana profile (backend routes/links.js; operator, 2026-09-17: "let's link the wallets").
//
// ⭐ BOTH WALLETS SIGN, AND NEITHER PAYS. The Solana wallet signs a message naming the EVM wallet and the EVM wallet
//    signs one naming the Solana wallet; the server checks both before it stores the link. Messages, not transactions.
// ⛔ A LINK IS PERMANENT, and an EVM wallet belongs to one profile, so the card says so before anyone signs: the
//    linked wallet's Seeds count toward this profile's airdrop for good.
// ⚠️ EVM WALLETS ARE CHAIN-AGNOSTIC. The same address plays on Arc and BNB Chain, so what is shown is that address's
//    figures across both, and connecting needs no particular network: a signed message is not sent to any chain.
import { useCallback, useEffect, useState } from 'react';
import { toHex } from 'viem';
import bs58 from 'bs58';
import { useEvmWallet } from '@/lib/evmWallet';
import { shortAddr } from '@/lib/bnbGame';

const API = process.env.NEXT_PUBLIC_API_URL || '';
const DOMAIN = 'thecrazygame.fun';       // backend signedMessage.js DOMAIN
const PURPOSE = 'link_wallets';
const EXPLORER = 'https://arc-scan.org/address/';
const CHAIN_NAMES = { arc: ['Arc', 'USDC'], bnb: ['BNB Chain', 'BNB'] };

const card = { border: '1px solid var(--border)', background: 'var(--bg-card)', padding: '24px' };
const label = { fontSize: '11px', color: 'var(--text-muted)', letterSpacing: '0.1em' };
const btn = {
  background: 'transparent', border: '1px solid var(--border)', color: 'var(--text-primary)',
  padding: '8px 12px', fontSize: '12px', cursor: 'pointer', fontFamily: 'inherit',
};

const seedsText = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 1 });
/** Native 18dp, as a person reads it. */
function units(wei) {
  const w = BigInt(wei || 0);
  const whole = w / 10n ** 18n;
  const frac = String((w % 10n ** 18n) / 10n ** 14n).padStart(4, '0').replace(/0+$/, '');
  return whole.toLocaleString('en-US') + (frac ? '.' + frac : '');
}

async function readLinks(wallet) {
  const r = await fetch(`${API}/api/links/${wallet}`);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Could not read linked wallets.');
  return j;
}

async function nonceFor(wallet) {
  const r = await fetch(`${API}/api/auth/nonce`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ wallet, purpose: PURPOSE }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.nonce) throw new Error(j.error || 'Could not start linking.');
  return j;
}

// backend signedMessage.buildMessage, line for line.
const messageFor = (wallet, payload, n) => [
  PURPOSE, `Wallet: ${wallet}`, ...Object.entries(payload).map(([k, v]) => `${k}: ${v}`),
  `Nonce: ${n.nonce}`, `Exp: ${n.exp}`, `Domain: ${DOMAIN}`,
].join('\n');

/** One EVM wallet's figures: Seeds, games hosted, bets, wins, and what its referrals earned. */
export function EvmStats({ w }) {
  const cell = (k, v) => (
    <div>
      <div style={{ fontFamily: 'var(--font-display)', fontSize: '22px', color: 'var(--text-primary)' }}>{v}</div>
      <div style={{ ...label, fontSize: '10px' }}>{k}</div>
    </div>
  );
  const refs = (w.referral || []).filter((r) => BigInt(r.earnedWei || 0) > 0n || Number(r.seeds) > 0);
  return (
    <>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '12px', marginTop: '10px' }}>
        {cell('SEEDS 🌱', seedsText(w.seeds))}
        {cell('GAMES HOSTED', w.gamesHosted || 0)}
        {cell('BETS', w.bets || 0)}
        {cell('JACKPOTS WON', w.wins || 0)}
      </div>
      {refs.map((r) => {
        const [chain, symbol] = CHAIN_NAMES[r.chain] || [r.chain, ''];
        return (
          <div key={r.chain} style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '8px' }}>
            Referrals on {chain}: {units(r.earnedWei)} {symbol} earned
            {Number(r.seeds) > 0 ? ` · ${seedsText(r.seeds)} Seeds` : ''}
            {BigInt(r.pendingWei || 0) > 0n && r.chain === 'arc'
              ? <> · <a href="/arc/referrals" style={{ color: 'var(--accent)' }}>{units(r.pendingWei)} {symbol} to claim</a></>
              : null}
          </div>
        );
      })}
    </>
  );
}

function EvmConnect({ evm }) {
  if (evm.account) return null;
  return evm.providers.length ? (
    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
      <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Connect an EVM wallet:</span>
      {evm.providers.map((p) => (
        <button key={p.info.uuid} type="button" style={btn} onClick={() => evm.connect(p)}>{p.info.name}</button>
      ))}
    </div>
  ) : (
    <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>No EVM wallet detected. Install MetaMask or Rabby, then reload.</div>
  );
}

/** On a connected Solana profile: its linked EVM wallets, and linking one more. */
export default function LinkedWallets({ solana, signMessage, onLinked }) {
  const evm = useEvmWallet('arc');
  const [data, setData] = useState(null);
  const [owner, setOwner] = useState(undefined);   // the profile the connected EVM wallet belongs to, if any
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    try { setData(await readLinks(solana)); } catch (e) { setError(e.message); }
  }, [solana]);
  useEffect(() => { refresh(); }, [refresh]);

  const account = evm.account ? evm.account.toLowerCase() : '';
  useEffect(() => {
    setOwner(undefined);
    if (!account) return;
    readLinks(account).then((j) => setOwner(j.solana || null)).catch(() => setOwner(undefined));
  }, [account]);

  const linkedHere = data && data.linked.some((l) => l.address === account);

  async function link() {
    setError('');
    if (typeof signMessage !== 'function') { setError('This Solana wallet cannot sign messages.'); return; }
    setBusy('preparing');
    try {
      const [ns, ne] = await Promise.all([nonceFor(solana), nonceFor(account)]);
      const solanaMessage = messageFor(solana, { EVM: account }, ns);
      const evmMessage = messageFor(account, { Solana: solana }, ne);
      setBusy('solana');
      const solanaSignature = bs58.encode(await signMessage(new TextEncoder().encode(solanaMessage)));
      setBusy('evm');
      const evmSignature = await evm.provider.request({ method: 'personal_sign', params: [toHex(evmMessage), evm.account] });
      setBusy('saving');
      const r = await fetch(`${API}/api/links/evm`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ solana, evm: account, solanaMessage, solanaSignature, evmMessage, evmSignature }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'The link was refused.');
      await refresh();
      setOwner(solana);
      if (onLinked) onLinked();
    } catch (e) {
      const m = String((e && (e.shortMessage || e.message)) || e);
      setError(/reject|denied|cancel/i.test(m) ? 'Cancelled in your wallet. Nothing was linked.' : m);
    } finally {
      setBusy('');
    }
  }

  return (
    <div style={{ ...card, marginBottom: '32px' }}>
      <div style={{ ...label, marginBottom: '6px' }}>LINKED EVM WALLETS</div>
      <p style={{ fontSize: '13px', color: 'var(--text-secondary)', margin: '0 0 16px', lineHeight: 1.6, maxWidth: '70ch' }}>
        Play on Arc with an EVM wallet? Link it here and its Seeds count toward this profile&apos;s airdrop, next to your
        Solana Seeds. Both wallets sign a message; nothing is sent and no gas is paid.
      </p>

      {data && data.linked.length ? (
        <div style={{ display: 'grid', gap: '14px', marginBottom: '20px' }}>
          {data.linked.map((w) => (
            <div key={w.address} style={{ borderTop: '1px solid var(--border)', paddingTop: '12px' }}>
              <a href={EXPLORER + w.address} target="_blank" rel="noreferrer"
                style={{ fontFamily: 'monospace', fontSize: '13px', color: 'var(--text-primary)' }}>{w.address}</a>
              <EvmStats w={w} />
            </div>
          ))}
        </div>
      ) : null}

      <div style={{ borderTop: '1px solid var(--border)', paddingTop: '14px', display: 'grid', gap: '10px' }}>
        <EvmConnect evm={evm} />
        {account && linkedHere ? (
          <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
            {shortAddr(evm.account)} is linked to this profile. Switch accounts in your wallet to link another.
          </div>
        ) : null}
        {account && !linkedHere && owner && owner !== solana ? (
          <div style={{ fontSize: '12px', color: 'var(--accent-red)' }}>
            {shortAddr(evm.account)} is already linked to another profile, and links are permanent.
          </div>
        ) : null}
        {account && !linkedHere && owner !== undefined && !owner ? (
          <div style={{ display: 'flex', gap: '14px', alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="button" onClick={link} disabled={!!busy}
              style={{
                background: busy ? 'transparent' : 'var(--accent)', color: busy ? 'var(--text-muted)' : '#000',
                border: '1px solid var(--accent)', padding: '10px 18px', fontWeight: 700, fontSize: '12px',
                letterSpacing: '0.06em', cursor: busy ? 'wait' : 'pointer', fontFamily: 'inherit',
              }}>
              {busy === 'solana' ? 'SIGN IN YOUR SOLANA WALLET…' : busy === 'evm' ? 'SIGN IN YOUR EVM WALLET…'
                : busy ? 'LINKING…' : `LINK ${shortAddr(evm.account)}`}
            </button>
            <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
              Permanent: this wallet can never be moved to another profile.
            </span>
          </div>
        ) : null}
        {error ? <div style={{ fontSize: '12px', color: 'var(--accent-red)' }}>{error}</div> : null}
      </div>
    </div>
  );
}

/**
 * /profile with an EVM wallet and no Solana wallet — the Arc navbar's PROFILE. A profile is a Solana address, so
 * this shows the EVM wallet's own figures and which profile it belongs to, or how to link it to one.
 */
export function EvmOnlyProfile({ evm, solanaButton }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setData(null);
    readLinks(evm.account).then(setData).catch((e) => setError(e.message));
  }, [evm.account]);
  const w = data && data.evm;
  return (
    <main style={{ maxWidth: '900px', margin: '0 auto', padding: '40px 24px' }}>
      <div style={{ fontFamily: 'var(--font-display)', fontSize: '40px', color: 'var(--text-primary)', marginBottom: '4px' }}>
        {shortAddr(evm.account)}
      </div>
      <a href={EXPLORER + evm.account} target="_blank" rel="noreferrer"
        style={{ fontSize: '12px', color: 'var(--text-muted)', fontFamily: 'monospace' }}>{evm.account}</a>

      <div style={{ ...card, marginTop: '24px' }}>
        <div style={label}>THIS EVM WALLET</div>
        {error ? <div style={{ color: 'var(--accent-red)', fontSize: '13px', marginTop: '8px' }}>{error}</div>
          : w ? <EvmStats w={w} /> : <div style={{ color: 'var(--text-muted)', marginTop: '8px' }}>Loading…</div>}
      </div>

      {data ? (
        <div style={{ ...card, marginTop: '16px' }}>
          {data.solana ? (
            <>
              <div style={label}>LINKED TO</div>
              <div style={{ fontFamily: 'var(--font-display)', fontSize: '28px', color: 'var(--accent)', margin: '6px 0' }}>
                {data.username || shortAddr(data.solana)}
              </div>
              <p style={{ fontSize: '13px', color: 'var(--text-secondary)', margin: '0 0 14px' }}>
                Its Seeds count toward that profile. Connect that Solana wallet to see the whole profile.
              </p>
            </>
          ) : (
            <>
              <div style={label}>NOT LINKED TO A PROFILE</div>
              <p style={{ fontSize: '13px', color: 'var(--text-secondary)', margin: '8px 0 14px', lineHeight: 1.6 }}>
                Profiles — username, socials and your airdrop Seeds — belong to a Solana wallet. Connect yours and link this
                wallet on your profile, and its Seeds count toward your airdrop too.
              </p>
            </>
          )}
          {solanaButton}
        </div>
      ) : null}
    </main>
  );
}
