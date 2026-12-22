import HomeRedirect from './HomeRedirect';

// '/' for readers that DON'T run JavaScript: search and AI crawlers, link checkers, judges' fetch tools. Before
// 2026-12 they got an empty page (the redirect below is browser-only). Browsers still go straight to /games: the
// root layout's head script puts class "js" on <html> before the body paints, and `.js .no-js-only` hides this
// block, so it never flashes. Facts here follow the public contracts README; keep them in step with it.

export const metadata = {
  // Only '/' is canonical to '/'. This used to sit in the root layout, so every page without its own
  // canonical (coin pages, EVM game pages, /launch, /airdrop…) told search engines it was a copy of '/'.
  alternates: { canonical: '/' },
};

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'https://thecrazygame.fun';

const CONTRACTS = [
  ['Solana', 'craz6HFVmz7Nuk9nSD6sxH4nbXXKF1bNPjjN3dmG4FJ', 'https://solscan.io/account/craz6HFVmz7Nuk9nSD6sxH4nbXXKF1bNPjjN3dmG4FJ'],
  ['BNB Chain', '0x16EAd97c2616703ab6461097311d198CEDeB3C57', 'https://bscscan.com/address/0x16EAd97c2616703ab6461097311d198CEDeB3C57'],
  ['Arbitrum One', '0x5E79EC50dbDcff83Fc521839f608a2ca2400804B', 'https://arbiscan.io/address/0x5E79EC50dbDcff83Fc521839f608a2ca2400804B'],
  ['Robinhood Chain', '0x2F1b435A46456feDF4D92b1764Bd33329e8fA95e', 'https://robinhoodchain.blockscout.com/address/0x2F1b435A46456feDF4D92b1764Bd33329e8fA95e'],
  ['Base', '0x24F14dC402DB4Ad11BD293ED7707Ba1B82aE4D3F', 'https://basescan.org/address/0x24F14dC402DB4Ad11BD293ED7707Ba1B82aE4D3F'],
  ['HyperEVM', '0x5ce29b227bf832D0C9d9a9CBABa5588FcdDe8974', 'https://hyperevmscan.io/address/0x5ce29b227bf832D0C9d9a9CBABa5588FcdDe8974'],
  ['Arc', '0x5d127e4aA215f86089Edd52D107c3dA83e3519e2', 'https://arc-scan.org/address/0x5d127e4aA215f86089Edd52D107c3dA83e3519e2'],
];

const SUMMARY = 'The wildest multichain betting game: a last-bettor-wins pot game, live on Solana, BNB Chain, Arbitrum One, '
  + 'Robinhood Chain, Base, HyperEVM and Arc.';

const JSON_LD = {
  '@context': 'https://schema.org',
  '@graph': [
    { '@type': 'WebSite', name: 'The Crazy Game', url: SITE_URL, description: SUMMARY },
    {
      '@type': 'WebApplication',
      name: 'The Crazy Game',
      url: `${SITE_URL}/games`,
      applicationCategory: 'GameApplication',
      operatingSystem: 'Web browser, Telegram',
      description: SUMMARY,
      sameAs: ['https://x.com/thecraziestgame', 'https://t.me/thecrazygame_news', 'https://t.me/tcgwalletbot'],
    },
  ],
};

export default function Home() {
  return (
    <>
      <HomeRedirect />
      <main className="no-js-only home-summary">
        <h1>The Crazy Game</h1>
        <p className="home-summary-lead">{SUMMARY}</p>

        <h2>How it works</h2>
        <p>
          Anyone can open a pot on a token. Every bet resets the clock, adds to the pot and pays ROI to the bets
          placed before it. A bet that reaches its ROI target is paid out. When the clock runs out, the last bettor
          takes the pot. Players play each other: nobody takes the other side, and the contract takes a platform fee.
        </p>

        <h2>Play</h2>
        <ul>
          <li><a href="/games">Active games</a>: live pots on every chain. The site needs JavaScript and a wallet.</li>
          <li><a href="https://t.me/tcgwalletbot">@tcgwalletbot</a> on Telegram: a built-in wallet to bet, host games, trade and launch coins, no browser wallet needed.</li>
          <li><a href="/create">Host a game</a>: set the deposit, minimum bet, ROI target, timer and host fee, and earn the host fee on every bet.</li>
          <li><a href="/launch">Launch a coin</a> with its own game.</li>
        </ul>

        <h2>Contracts</h2>
        <p>
          The EVM contract has no owner, no admin functions and no upgrade path: nobody can pause it, change a
          running game or move players&apos; money. Its source:{' '}
          <a href="https://github.com/bittersahumerio/the-crazy-game-contracts">the-crazy-game-contracts</a>.
        </p>
        <ul className="home-summary-contracts">
          {CONTRACTS.map(([chain, addr, url]) => (
            <li key={chain}>{chain}: <a href={url}><code>{addr}</code></a></li>
          ))}
        </ul>

        <h2>More</h2>
        <ul>
          <li><a href="/faq">FAQ</a>: timer modes, ROI target, payouts and Salvador mode.</li>
          <li><a href="/leaderboard">Leaderboard</a>: weekly USDC payouts.</li>
          <li><a href="/roadmap">Roadmap</a>.</li>
          <li>X: <a href="https://x.com/thecraziestgame">@thecraziestgame</a>. Telegram: <a href="https://t.me/thecrazygame_news">news</a> and <a href="https://t.me/thecrazygamebets">live bets</a>.</li>
        </ul>
      </main>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(JSON_LD) }} />
    </>
  );
}
