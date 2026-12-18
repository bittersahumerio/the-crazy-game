'use client';
// ⚠️ ON EVERY /bnb PAGE, NOT JUST THE FIRST ONE. These pages live on STAGING but talk to BSC
// MAINNET — there is no BNB testnet deployment — so every button here spends real money on a
// hostname whose whole convention is that nothing does. People also arrive on deep links, so a
// warning shown once on the list page would be missed by exactly the person who needed it.
import { shortAddr, GAME_ADDRESS } from '@/lib/bnbGame';

export default function MainnetBanner() {
  // Staging only (2026-12-18, BNB prod port): on the real site BSC mainnet is simply the product, and this
  // banner's "on a staging host" would be false. NEXT_PUBLIC_STAGING is baked in at build time.
  if (process.env.NEXT_PUBLIC_STAGING !== '1') return null;
  return (
    <div style={{
      background: 'var(--status-warn-bg)', border: '1px solid var(--status-warn-fg)',
      padding: '10px 14px', marginBottom: '18px', fontSize: '12px', color: 'var(--status-warn-fg)',
    }}>
      <strong>BSC MAINNET.</strong> Real funds, on a staging host. Contract{' '}
      <a
        href={'https://bscscan.com/address/' + GAME_ADDRESS}
        target="_blank"
        rel="noreferrer"
        style={{ color: 'inherit', textDecoration: 'underline' }}
      >
        {shortAddr(GAME_ADDRESS)}
      </a>
    </div>
  );
}
