'use client';
// ─────────────────────────────────────────────────────────────────────────────────────────────
// bnbGame — the BSC CrazyGame contract, from the browser.
//
// The Solana equivalent is lib/program.js. The shapes are deliberately similar so the pages read
// the same way, but two things differ and both are on purpose:
//
//   1. READS COME STRAIGHT FROM THE CHAIN, not from our API. On Solana the games list is served by
//      the backend out of the indexer's Postgres. There is no BNB indexer running on this box yet,
//      and more importantly the point of these pages right now is to TEST THE CONTRACT — putting a
//      second unproven system in front of it would mean debugging both at once. When the indexer
//      lands, only the data hook in each page changes; everything below stays.
//
//   2. EVERY WRITE IS SIMULATED FIRST. viem's writeContract does NOT simulate, so a revert arrives
//      as a mined receipt with status "reverted" and no reason — the wallet shows a generic
//      "transaction may fail" and the user learns nothing. simulateContract decodes the contract's
//      custom errors by name (BelowMinBet, TimerExpired, NotYet...), which is the difference between
//      a usable UI and a wall. It also means a doomed transaction costs no gas.
// ─────────────────────────────────────────────────────────────────────────────────────────────
import { createPublicClient, createWalletClient, custom, http, fallback, formatUnits, parseUnits,
         defineChain, hashDomain, parseSignature, getTypesForEIP712Domain } from 'viem';
import { bsc } from 'viem/chains';
import ABI from './crazyGameAbi.json';

export { ABI };
export const GAME_ADDRESS = process.env.NEXT_PUBLIC_BNB_GAME_ADDRESS || '';
// ⭐⭐ AN ENDPOINT THAT ANSWERS ONE METHOD IS NOT AN ENDPOINT THAT WORKS.
//
// This page originally used bsc-rpc.publicnode.com, chosen because it was the only one of six that
// served eth_getLogs. It does — and it REFUSES eth_getTransactionReceipt outright:
//
//     {"code":-32602,"message":"Archive requests require a personal token."}
//
// Which produced the worst shape of failure available: the user signed an approve, the wallet sent
// it, it MINED — and then waitForTransactionReceipt could not read its receipt, so the UI reported
// "Invalid parameters were provided to the RPC method" over a transaction that had actually
// succeeded. A -32602 also reads as "the caller got it wrong", so the endpoint was the last place
// anyone would look.
//
// These pages never call eth_getLogs; they need eth_call and eth_getTransactionReceipt. The BNB
// dataseeds serve both (and CORS-allow the browser), while capping getLogs ranges — the exact
// opposite trade to publicnode, which is why the indexer and this file want DIFFERENT endpoints.
// Listed rather than singular so one being rate-limited is not an outage.
const RPCS = (process.env.NEXT_PUBLIC_BNB_RPC_URLS || 'https://bsc-dataseed.bnbchain.org,https://bsc-dataseed1.defibit.io,https://bsc-dataseed1.ninicoin.io')
  .split(',').map((u) => u.trim()).filter(Boolean);

export const publicClient = createPublicClient({
  chain: bsc,
  transport: fallback(RPCS.map((u) => http(u))),
  batch: { multicall: true },
});

// ─── more than one chain ─────────────────────────────────────────────────────────────────────
/**
 * ⭐ THE SAME CONTRACT, DEPLOYED TWICE. CrazyGame is one bytecode with different constructor
 * arguments — BSC on 2026-09-15, Arc on 2026-09-16 — so the ABI, the struct readers and every
 * function below are already chain-agnostic. What differs is four values, and they live here.
 *
 * ⚠️ ARC IS NOT A SECOND BNB. Its gas asset IS its ERC-20, one balance seen at 18dp as gas and
 *    6dp as a token, so `wrapped` is USDC and `nativeWrapper` is null: there is nothing to wrap and
 *    a payable call must never be attempted. It also has no VRF, so Insanity is refused at creation.
 *
 * ⛔ NOT rpc.arc-scan.org. Measured 2026-09-16 over three rounds of ten eth_call: 5/10, 8/10, then
 *    fully unreachable — while answering eth_chainId and eth_gasPrice throughout, so guards pass and
 *    reads fail. It is what made a wallet report "the token connection is unstable".
 */
export const arcMainnet = defineChain({
  id: 5042,
  name: 'Arc',
  nativeCurrency: { name: 'USDC', symbol: 'USDC', decimals: 18 },
  rpcUrls: { default: { http: ['https://rpc.mainnet.arc.io'] } },
  blockExplorers: { default: { name: 'Arcscan', url: 'https://arc-scan.org' } },
  // ⛔ WITHOUT THIS, EVERY BATCHED READ ON ARC FAILS SILENTLY. clientFor sets batch.multicall, and
  //    viem needs a Multicall3 ADDRESS for the chain to use it — an undeclared one is not an error,
  //    it is a read that never resolves. The symptom was a create page that listed USDC correctly
  //    and then showed "INITIAL DEPOSIT ()" with an empty symbol, because tokenInfo (a multicall of
  //    name/symbol/decimals) never came back.
  // ✅ VERIFIED DEPLOYED at the canonical address on Arc: 3,808 bytes of code.
  contracts: { multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' } },
});

/**
 * ⭐ ROBINHOOD CHAIN (4663), an Arbitrum chain whose gas is ETH. Shaped like BSC, not Arc: ETH wraps into WETH, so a
 *    game in the chain's own coin takes plain ETH (proved on a mainnet fork, 2026-09-25). No VRF, so no Insanity.
 * ✅ Multicall3 VERIFIED at the canonical address on Robinhood: 3,808 bytes, answers getBlockNumber (2026-09-25).
 */
export const robinhoodChain = defineChain({
  id: 4663,
  name: 'Robinhood Chain',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: ['https://rpc.mainnet.chain.robinhood.com'] } },
  blockExplorers: { default: { name: 'Blockscout', url: 'https://robinhoodchain.blockscout.com' } },
  contracts: { multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' } },
});

/**
 * ⭐ BASE (8453), an OP-Stack chain whose gas is ETH. Shaped like Robinhood: ETH wraps into WETH (Base's 0x4200…0006
 *    predeploy), so a game in the chain's own coin takes plain ETH (proved on a mainnet fork, 2026-10-05). And it HAS
 *    Chainlink VRF v2.5, so Insanity is offered: CreateGame asks the contract (vrfAvailable) rather than this file.
 * ✅ Multicall3 VERIFIED at the canonical address on Base (2026-10-05).
 */
/**
 * ⭐ HYPEREVM (999), Hyperliquid's EVM, whose gas is HYPE. HYPE wraps into WHYPE (0x5555…5555, a WETH9), so a game in the
 *    chain's own coin takes plain HYPE (proved on a mainnet fork, 2026-10-07). Insanity is ON through Pyth Entropy (the
 *    game's "VRF wrapper" is our EntropyVrfAdapter): CreateGame asks the contract (vrfAvailable), not this file.
 * ⚠️ NOT rpc.hyperliquid.xyz/evm: 100 requests a minute per IP. ✅ Multicall3 at the canonical address (viem's hyperEvm).
 */
export const hyperevmChain = defineChain({
  id: 999,
  name: 'HyperEVM',
  // A block a second: viem then polls a receipt every 500 ms instead of its 4 s default (operator, 2026-10-08).
  blockTime: 1000,
  nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
  rpcUrls: { default: { http: ['https://hyperliquid-rpc.publicnode.com'] } },
  blockExplorers: { default: { name: 'HyperEVMScan', url: 'https://hyperevmscan.io' } },
  contracts: { multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' } },
});

export const baseChain = defineChain({
  id: 8453,
  name: 'Base',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: ['https://mainnet.base.org'] } },
  blockExplorers: { default: { name: 'BaseScan', url: 'https://basescan.org' } },
  contracts: { multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' } },
});

/**
 * ⭐ ARBITRUM ONE (42161), whose gas is ETH. Shaped like Base: ETH wraps into WETH (0x82aF…Bab1), so a game in the chain's
 *    own coin takes plain ETH (proved on a mainnet fork, 2026-11-15), and it HAS Chainlink VRF v2.5, so Insanity is
 *    offered: CreateGame asks the contract (vrfAvailable) rather than this file.
 * ✅ Multicall3 at the canonical address (checked 2026-11-15). ~0.25 s blocks, so viem polls a receipt every 500 ms.
 */
export const arbitrumChain = defineChain({
  id: 42161,
  name: 'Arbitrum One',
  blockTime: 250,
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: ['https://arb1.arbitrum.io/rpc'] } },
  blockExplorers: { default: { name: 'Arbiscan', url: 'https://arbiscan.io' } },
  contracts: { multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' } },
});

export const CHAINS = {
  bsc: {
    key: 'bsc',
    // 'BSC', not 'BNB Chain': the banner has said "BSC MAINNET." since this page existed and a
    // refactor is not a licence to reword it. The heading takes the COIN name (BNB) separately.
    label: 'BSC',
    viem: bsc,
    game: GAME_ADDRESS,
    rpcs: RPCS,
    wrapped: process.env.NEXT_PUBLIC_BNB_WRAPPED || '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c',
    nativeWrapper: process.env.NEXT_PUBLIC_BNB_WRAPPED || '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c',
    explorer: 'https://bscscan.com',
    home: '/bnb',
    // ⭐ CONTRACT HISTORY: see chainOf. v4 (0x16EA…3C57, the bounty fix, 2026-10-16) is current. ⚠️ v1's games() is 25 words, not 26 (it predates
    //    the per-game fee): its games are listed from the ledger but cannot be read from the chain with today's ABI.
    earlier: [{ v: 1, game: '0x7dd4b6a2bf20860a25742d6522f1186e5ef38014' }, { v: 2, game: '0x8d955d18d540eec70fe5ac46caf911055b86750d' }, { v: 3, game: '0xec5846ee9b7e2a358b7cc7a663d20ce3937d9303' }],
  },
  arc: {
    key: 'arc',
    label: 'Arc',
    viem: arcMainnet,
    game: process.env.NEXT_PUBLIC_ARC_GAME_ADDRESS || '',
    rpcs: (process.env.NEXT_PUBLIC_ARC_RPC_URLS || 'https://rpc.mainnet.arc.io,https://arc.drpc.org')
      .split(',').map((u) => u.trim()).filter(Boolean),
    wrapped: '0x3600000000000000000000000000000000000000',
    nativeWrapper: null,          // the gas asset IS the ERC-20; nothing to wrap, ever
    // ⛔ AND SO ONE BALANCE PAYS THE STAKE AND THE GAS. Declared rather than inferred from
    //    `wrapped` + `nativeWrapper`; the wallet bot declares the same field (evm.js, nativeToken).
    nativeToken: '0x3600000000000000000000000000000000000000',
    nativeTokenDecimals: 6,
    // Gas a transaction really USES here, measured 2026-09-16 on real Arc receipts, rounded up:
    // createGame 457,774 / 496,910 · placeBet 255,410–262,805 · approve 56,229.
    // launch: a TOLLY createToken, 8,080,869 / 8,083,150 / 8,217,846 (with a dev buy) on real launches.
    gas: { approve: 60000n, bet: 280000n, create: 520000n, launch: 8400000n },
    // ⭐ ARC'S SALVADOR BANDS, REDUCED 2026-09-16 on the operator's numbers (the contract enforces them
    //    from the redeploy that also brought the launch-window opening). In PERCENT, like the form. The
    //    older Arc contract accepts these too: every one sits inside the bands it enforced.
    salvadorBands: { fixed: [0.5, 2], base: [0.5, 1], step: [0.1, 0.2], cap: [1, 2.5] },
    explorer: 'https://arc-scan.org',
    home: '/arc',
    earlier: [{ v: 1, game: '0x5641d66f77dc1e15c0245a1c52575fb57d7d004b' }, { v: 2, game: '0x003912feb558f0dfb687b57020fad10f47c6a27f' }],
    // ⭐ OFFERED ON THE CREATE PAGE WHETHER OR NOT THEY HAVE HOSTED A GAME YET (operator, 2026-09-17: "add Tolly").
    //    TOLLY has a TOLLY/USDC pool at the 1% tier, so a game's fees in it can be sold like any other coin's.
    //    EURC and cirBTC (2026-10-23): listed below, offered on the create page too.
    featured: ['0xbc43ce8dec648ea298c4275559b81d6261c90b67',
      '0xbef5f6d51cb62b58e6a8f77868681825c6fe21c1', '0x171a4217b86a807a64eb94757db6849fb4bdbaa0'],
    // ⭐ CIRCLE'S COINS HOST GAMES TOO (operator, 2026-10-23: EURC and cirBTC, 3% via FeeTiers, minimum bets = USDC's in
    //    dollars, their fees sold to USDC). Same issuer and contract code as Arc's USDC, which the game curates — but the
    //    curated list is fixed at deploy, so they are LISTED here (listedOf): lib/evmAccept takes them, and since the
    //    contract cannot price them (Arc has no DEX price source) their floors come from their own pool (listedFloor).
    //    `fee` is the Uniswap V3 tier of the coin's real USDC pool on v3Factory; each also has a near-empty 1% pool.
    //    Kept in step with the wallet bot (src/evm.js arcmain.hostTokens).
    listed: [
      { address: '0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1', symbol: 'EURC', fee: 500 },     // pool 0x6fd5…bFc1, 6 dp
      { address: '0x171A4217b86A807A64eB94757Db6849fb4bDbAA0', symbol: 'cirBTC', fee: 100 },   // pool 0x8291…dB41, 8 dp
    ],
    v3Factory: '0xf0db7b58379503491d857dB50AC9ece64c653918',   // Uniswap V3 on Arc (a live TOLLY pool's factory())
  },
  robinhood: {
    key: 'robinhood',
    label: 'Robinhood',
    viem: robinhoodChain,
    // ⛔ 0xB0A4…B70f, deployed and verified 2026-09-25. NEVER 0x5641…004B: the first deploy repeated Arc v1's
    //    address (same deployer, same nonce), and the ledger keys games by contract.
    game: process.env.NEXT_PUBLIC_ROBINHOOD_GAME_ADDRESS || '',
    rpcs: (process.env.NEXT_PUBLIC_ROBINHOOD_RPC_URLS || 'https://rpc.mainnet.chain.robinhood.com')
      .split(',').map((u) => u.trim()).filter(Boolean),
    // WETH is both what the contract prices in and what ETH wraps into (wrappedNative == nativeWrapper on chain).
    wrapped: '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73',
    nativeWrapper: '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73',
    // Same bytecode as Arc's contract: createGame 481,557 and a first bet 159,296 on a mainnet fork, so Arc's
    // measured figures are kept. launch: a pons launchAndBuy, 3,667,035-4,086,701 on six real launches, rounded up.
    gas: { approve: 60000n, bet: 280000n, create: 520000n, launch: 4400000n },
    // The same contract as Arc's redeploy, so the same reduced bands. In PERCENT, like the form.
    salvadorBands: { fixed: [0.5, 2], base: [0.5, 1], step: [0.1, 0.2], cap: [1, 2.5] },
    explorer: 'https://robinhoodchain.blockscout.com',
    home: '/robinhood',
    // ⛔ NEVER 0x5641…004B here: that address's games are Arc v1's (see the comment on `game` above).
    earlier: [{ v: 1, game: '0xb0a4c8ef1c583c3380d4a28ca0ae06041dd5b70f' }],
  },
  base: {
    key: 'base',
    label: 'Base',
    viem: baseChain,
    // ⛔ 0xcF19…b8A9, deployed and verified 2026-10-05 from the deployer's nonce 2, so that it is new on every chain we
    //    run (nonce 1 is Arc v1's game): the ledger keys games by contract.
    game: process.env.NEXT_PUBLIC_BASE_GAME_ADDRESS || '',
    // Both answer CORS with *. publicnode first: Base's own endpoint rate-limits bursts.
    rpcs: (process.env.NEXT_PUBLIC_BASE_RPC_URLS || 'https://base-rpc.publicnode.com,https://mainnet.base.org')
      .split(',').map((u) => u.trim()).filter(Boolean),
    // WETH is both what the contract prices in and what ETH wraps into (wrappedNative == nativeWrapper on chain).
    wrapped: '0x4200000000000000000000000000000000000006',
    nativeWrapper: '0x4200000000000000000000000000000000000006',
    // Measured on a Base fork (2026-10-05): createGame in ETH 501,860, a first bet 154,411. launch: a Clanker deployToken,
    // 4,857,334 without a dev buy and 5,318,411 with one (simulated on Base mainnet, 2026-10-06), rounded up.
    gas: { approve: 60000n, bet: 280000n, create: 600000n, launch: 5600000n },
    // The same contract as Arc's and Robinhood's, so the same reduced bands. In PERCENT, like the form.
    salvadorBands: { fixed: [0.5, 2], base: [0.5, 1], step: [0.1, 0.2], cap: [1, 2.5] },
    explorer: 'https://basescan.org',
    home: '/base',
    earlier: [{ v: 1, game: '0xcf194179ae57aed50af88980a58dbfbd41aab8a9' }],
  },
  hyperevm: {
    key: 'hyperevm',
    label: 'HyperEVM',
    viem: hyperevmChain,
    // ⛔ 0xA1e4…6fD4, deployed and verified 2026-10-07 from the deployer's nonce 5, so that it is new on every chain we
    //    run (nonces 1–3 are Arc v1's, Base's and Robinhood's games): the ledger keys games by contract.
    game: process.env.NEXT_PUBLIC_HYPEREVM_GAME_ADDRESS || '',
    // Both answer CORS with *. publicnode first; nanoreth (purroofgroup) second.
    rpcs: (process.env.NEXT_PUBLIC_HYPEREVM_RPC_URLS || 'https://hyperliquid-rpc.publicnode.com,https://rpc.purroofgroup.com')
      .split(',').map((u) => u.trim()).filter(Boolean),
    // WHYPE is both what the contract prices in and what HYPE wraps into (wrappedNative == nativeWrapper on chain).
    wrapped: '0x5555555555555555555555555555555555555555',
    nativeWrapper: '0x5555555555555555555555555555555555555555',
    // Measured on a HyperEVM fork (2026-10-07): createGame in HYPE 501,915, a first bet 154,424. All far under the 3M
    // normal block (only the game's own deployment needed a big block). No launch here yet.
    // launch: a Signal open() simulated from a plain wallet 2026-10-08, 1,121,646; real ones 0.9-1.4M. Rounded up.
    gas: { approve: 60000n, bet: 280000n, create: 600000n, launch: 1500000n },
    // The same contract as Arc's, Robinhood's and Base's, so the same reduced bands. In PERCENT, like the form.
    salvadorBands: { fixed: [0.5, 2], base: [0.5, 1], step: [0.1, 0.2], cap: [1, 2.5] },
    explorer: 'https://hyperevmscan.io',
    home: '/hyperevm',
    earlier: [{ v: 1, game: '0xa1e435bc90ead3c997b949a72873816fcc516fd4' }],
  },
  arbitrum: {
    key: 'arbitrum',
    label: 'Arbitrum',
    viem: arbitrumChain,
    // ⛔ 0x5E79…804B, deployed and verified 2026-11-15 from the deployer's nonce 9 (nonces 1–8 were burned: their addresses
    //    are games and contracts on our other chains): the ledger keys games by contract.
    game: process.env.NEXT_PUBLIC_ARBITRUM_GAME_ADDRESS || '',
    // Both answer CORS (checked 2026-11-15). Arbitrum's own endpoint first; publicnode wants a token past the head.
    rpcs: (process.env.NEXT_PUBLIC_ARBITRUM_RPC_URLS || 'https://arb1.arbitrum.io/rpc,https://arbitrum.drpc.org')
      .split(',').map((u) => u.trim()).filter(Boolean),
    // WETH is both what the contract prices in and what ETH wraps into (wrappedNative == nativeWrapper on chain).
    wrapped: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1',
    nativeWrapper: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1',
    // Measured on an Arbitrum fork (2026-11-15): createGame in ETH 482,384, a first bet 160,308; Arbitrum adds its small
    // L1 share as extra gas units, hence the margin. launch: Clanker deployToken there, 3.97M bare, 4.44-5.6M with a buy.
    gas: { approve: 80000n, bet: 300000n, create: 650000n, launch: 6000000n },
    // The same contract as Base's, so the same reduced bands. In PERCENT, like the form.
    salvadorBands: { fixed: [0.5, 2], base: [0.5, 1], step: [0.1, 0.2], cap: [1, 2.5] },
    explorer: 'https://arbiscan.io',
    home: '/arbitrum',
    earlier: [],
  },
};

/**
 * ⭐ CONTRACT HISTORY (operator, 2026-10-11: "ofc #2, and we shall do it for every chain"). A redeploy restarts game ids
 *    at 1, so each chain keeps its EARLIER contracts in `earlier`, numbered for good: a v is part of a public link
 *    (/arc/v2/3). A key 'arc@v2' is that contract — the same chain, RPCs and explorer, another address — so every read
 *    and every claim below reaches it unchanged, and `readOnly` tells a page not to offer a bet. An entry equal to the
 *    chain's current address is skipped, so the contract about to be replaced can be listed before the switch.
 *    Kept in step with the backend (routes/bnb.js EARLIER_CONTRACTS) and the wallet bot (src/evm.js `earlier`).
 */
const earlierOf = (c) => (c.earlier || []).filter((e) => e.game !== String(c.game || '').toLowerCase());
/** A coin this chain LISTS to host games (its `listed` entry: address, symbol, pool fee), or null. */
export const listedOf = (key, token) => {
  const t = String(token || '').toLowerCase();
  return (chainOf(key).listed || []).find((x) => x.address.toLowerCase() === t) || null;
};
export const chainOf = (key) => {
  const m = /^([a-z]+)@v(\d{1,3})$/.exec(String(key || ''));
  if (!m) return CHAINS[key] || CHAINS.bsc;
  const base = CHAINS[m[1]] || CHAINS.bsc;
  const e = earlierOf(base).find((x) => x.v === Number(m[2]));
  return { ...base, game: e ? e.game : '', v: Number(m[2]), readOnly: true };
};

// ⭐ STAGING SHOWS WHAT PRODUCTION HIDES. NEXT_PUBLIC_STAGING=1 on staging only: the mainnet warning banner, and the
//    [TEST] games and the coins that only ever hosted them. Production leaves it unset.
export const STAGING = process.env.NEXT_PUBLIC_STAGING === '1';
const API = process.env.NEXT_PUBLIC_API_URL || '';

/** A [TEST] game, by the name the ledger holds for it — Solana's rule (backend routes/games.js). */
export const isTestName = (name) => /^\s*\[test\]/i.test(String(name || ''));

/** The ledger's names for a chain's games, { [gameId]: name }. {} when the ledger cannot be reached. */
export async function gameNames(key) {
  try {
    const r = await fetch(API + '/api/bnb/games/names?chain=' + encodeURIComponent(key));
    return r.ok ? ((await r.json()).names || {}) : {};
  } catch { return {}; }
}
export const chainKeys = () => Object.keys(CHAINS).filter((k) => CHAINS[k].game);

const _clients = new Map();
/** One client per chain, built once. `bsc` reuses the module's own, unchanged. */
export function clientFor(key = 'bsc') {
  key = String(key).split('@')[0];          // 'arc@v2', an earlier contract, is the same chain: one client per chain
  if (key === 'bsc') return publicClient;
  if (!_clients.has(key)) {
    const c = chainOf(key);
    _clients.set(key, createPublicClient({
      chain: c.viem,
      transport: fallback(c.rpcs.map((u) => http(u))),
      batch: { multicall: true },
    }));
  }
  return _clients.get(key);
}

export const ERC20_ABI = [
  { name: 'name', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
  { name: 'symbol', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
  { name: 'decimals', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] },
  { name: 'balanceOf', type: 'function', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { name: 'allowance', type: 'function', stateMutability: 'view', inputs: [{ type: 'address' }, { type: 'address' }], outputs: [{ type: 'uint256' }] },
  { name: 'approve', type: 'function', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'bool' }] },
];

// ─── struct decoding ─────────────────────────────────────────────────────────────────────────
// ⚠️ BY NAME, FROM THE ABI. Positional destructuring of these structs has broken twice in this
// project — once when Game gained pendingBountyMax, once when PendingSalvation gained baseAtOpen —
// and in a UI the symptom is a plausible wrong number rather than a crash. Regenerate
// crazyGameAbi.json from out/CrazyGame.sol/CrazyGame.json whenever the contract changes.
function reader(fnName, required) {
  const item = ABI.find((x) => x.type === 'function' && x.name === fnName);
  if (!item) throw new Error(fnName + '() is not in the ABI — crazyGameAbi.json is stale');
  const names = item.outputs.map((o) => o.name);
  for (const r of required) {
    if (!names.includes(r)) {
      throw new Error(fnName + '() no longer returns "' + r + '" (it returns ' + names.join(', ') + ') — regenerate crazyGameAbi.json');
    }
  }
  return (tuple) => {
    const out = {};
    for (const r of required) out[r] = tuple[names.indexOf(r)];
    return out;
  };
}

const readGame = reader('games', [
  'host', 'token', 'minBet', 'roiBps', 'hostFeeBps', 'timerMode', 'timerDuration', 'timeIncrement',
  'timerEnd', 'poolBalance', 'reservedBalance', 'activeBetCount', 'betCount', 'lastBettor',
  'isActive', 'jackpotClaimed', 'salvadorMode', 'salvadorBps', 'salvadorStepBps', 'salvadorCapBps',
  'salvadorCount', 'salvationPendingNum', 'salvationLastActivity', 'pendingBountyMax',
  // ⭐ THE FEE THIS GAME CHARGES, which is no longer the same as the contract's. Since the
  // 2026-09-12 deployment the platform fee is per coin — 5% by default, 3% curated, 4% by
  // registry — and createGame snapshots it into the game, so a tier that changes later cannot
  // move a game that is already running. Required here so a stale ABI says so loudly.
  'platformFeeBps',
]);
// ⭐ THE OPENING DELAY, READ WITH ITS OWN ONE-ITEM ABIS. Arc's contract from 2026-09-16 opens every game
//    OPEN_DELAY seconds after creation; BSC's has neither function, so each read is allowFailure / caught
//    and a missing answer means "open at creation". ⛔ opensAt is NOT a field of games(): the contract keeps
//    it in a mapping precisely so games() decodes identically on every deployment.
const OPENS_AT_ABI = [{ type: 'function', name: 'opensAtOf', stateMutability: 'view',
  inputs: [{ name: 'gameId', type: 'uint256' }], outputs: [{ type: 'uint256' }] }];
const OPEN_DELAY_ABI = [{ type: 'function', name: 'OPEN_DELAY', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] }];
const opensAtCall = (gid, key) => ({ address: chainOf(key).game, abi: OPENS_AT_ABI, functionName: 'opensAtOf', args: [gid] });

/**
 * The Salvador bands a chain's contract enforces, in percent: [min, max] per setting. BSC v3 (and Solana)
 * still enforce these defaults; a chain declares its own in CHAINS when its contract differs.
 */
export const SALVADOR_BANDS_DEFAULT = { fixed: [0.5, 3], base: [0.5, 1], step: [0.1, 0.5], cap: [2, 5] };
export const salvadorBandsOf = (key) => chainOf(key).salvadorBands || SALVADOR_BANDS_DEFAULT;

/** Seconds between creating a game and it opening on this chain's deployment; 0 where there is no delay. */
export async function openDelayOf(key = 'bsc') {
  if (!chainOf(key).game) return 0;
  try {
    return Number(await clientFor(key).readContract({ address: chainOf(key).game, abi: OPEN_DELAY_ABI, functionName: 'OPEN_DELAY' }));
  } catch (_) { return 0; }
}

const readBet = reader('bets', ['player', 'netAmount', 'roiTarget', 'accumulatedBase', 'cumulativeAtJoin', 'bountyOwed', 'reserved', 'withdrawn', 'salvaged']);

// ─── reads ───────────────────────────────────────────────────────────────────────────────────
// ⚠️ The trailing `key` is what makes this two-chain, and it DEFAULTS — every existing call site
//    passes two arguments and keeps addressing BSC exactly as before.
const at = (functionName, args = [], key = 'bsc') =>
  ({ address: chainOf(key).game, abi: ABI, functionName, args });
const value = (r, d) => (r && r.status === 'success' ? r.result : d);

export async function gameCount(key = 'bsc') {
  return clientFor(key).readContract(at('gameCount', [], key));
}

export async function tokenInfo(address, key = 'bsc') {
  // ⛔ `name` WAS MISSING, so every caller fell back to showing an address. The coin page leads
  // with the coin's identity and had nothing to lead with. allowFailure keeps a token that does not
  // implement name() rendering fine — it just has no name, which is honest.
  const [nm, sym, dec] = await clientFor(key).multicall({
    contracts: [
      { address, abi: ERC20_ABI, functionName: 'name' },
      { address, abi: ERC20_ABI, functionName: 'symbol' },
      { address, abi: ERC20_ABI, functionName: 'decimals' },
    ],
    allowFailure: true,
  });
  return { address, name: value(nm, ''), symbol: value(sym, '???'), decimals: Number(value(dec, 18)) };
}

/** One game's full state plus the CHAIN's current time, which is what every countdown must use. */
export async function loadGame(id, key = 'bsc') {
  const gid = BigInt(id);
  const [block, res] = await Promise.all([
    clientFor(key).getBlock(),
    clientFor(key).multicall({
      contracts: [at('games', [gid], key), at('jackpotOf', [gid], key), at('JACKPOT_DELAY', [], key), at('SALVATION_JACKPOT_EXTRA', [], key), at('platformFeeBps', [], key), opensAtCall(gid, key)],
      allowFailure: true,
    }),
  ]);
  const raw = value(res[0]);
  if (!raw) return null;
  const g = readGame(raw);
  if (!g.token || g.token === '0x0000000000000000000000000000000000000000') return null;
  return {
    ...g,
    id: Number(id),
    jackpot: value(res[1], 0n),
    jackpotDelay: value(res[2], 300n),
    salvationExtra: value(res[3], 0n),
    // The game's own snapshot, with the contract-wide default only as a fallback for a game
    // created before games() carried one.
    platformFeeBps: g.platformFeeBps || value(res[4], 0n),
    opensAt: value(res[5], 0n),
    // ⛔ THE KEY. Without it this read Arc's token from BSC, got nothing, and fell back to
    //    18 decimals — so every amount on the page was 1e12 out.
    token: await tokenInfo(g.token, key),
    now: Number(block.timestamp),
    // ⭐ WHEN this reading was taken, so a caller can extrapolate it forward correctly. Without an
    // anchor the only way to advance a chain timestamp between polls is to add a counter to it —
    // and that counter keeps counting across refreshes, so the clock runs at DOUBLE speed. See the
    // page that consumes it.
    fetchedAt: Date.now(),
  };
}

/**
 * Every bet in a game, with its accrued progress. `matured` mirrors the contract exactly: a bet is
 * claimable the moment accumulatedOf reaches its target.
 */
export async function loadBets(id, betCount, key = 'bsc') {
  const gid = BigInt(id);
  const n = Number(betCount);
  if (!n) return [];
  const [raw, acc] = await Promise.all([
    clientFor(key).multicall({ contracts: Array.from({ length: n }, (_, i) => at('bets', [gid, BigInt(i)], key)), allowFailure: true }),
    clientFor(key).multicall({ contracts: Array.from({ length: n }, (_, i) => at('accumulatedOf', [gid, BigInt(i)], key)), allowFailure: true }),
  ]);
  return raw.map((r, i) => {
    const v = value(r);
    if (!v) return null;
    const bet = { id: i, ...readBet(v), accrued: value(acc[i], 0n) };
    bet.matured = !bet.reserved && bet.accrued >= bet.roiTarget;
    return bet;
  }).filter(Boolean);
}

/** Every game, newest first. ⚠️ Ids start at 1 — createGame does `gameId = ++gameCount`. */
export async function loadGames(key = 'bsc') {
  if (!chainOf(key).game) return [];          // a chain we have not deployed to has no games
  const pub = clientFor(key);
  const count = Number(await gameCount(key));
  if (!count) return [];
  const ids = Array.from({ length: count }, (_, i) => BigInt(i + 1));
  const [block, res, jack, opens] = await Promise.all([
    pub.getBlock(),
    pub.multicall({ contracts: ids.map((i) => at('games', [i], key)), allowFailure: true }),
    pub.multicall({ contracts: ids.map((i) => at('jackpotOf', [i], key)), allowFailure: true }),
    pub.multicall({ contracts: ids.map((i) => opensAtCall(i, key)), allowFailure: true }),
  ]);
  const tokens = new Map();
  const out = [];
  for (let i = 0; i < ids.length; i++) {
    const raw = value(res[i]);
    if (!raw) continue;
    const g = readGame(raw);
    if (!tokens.has(g.token)) tokens.set(g.token, await tokenInfo(g.token, key));
    out.push({ ...g, id: Number(ids[i]), token: tokens.get(g.token), jackpot: value(jack[i], 0n), opensAt: value(opens[i], 0n), now: Number(block.timestamp), chain: key });
  }
  return out.reverse();
}

/**
 * ⭐ ONE COIN'S GAMES ON THE CHAIN'S EARLIER CONTRACTS (contract history, 2026-10-16), from the ledger. loadGames reads
 *    the current contract only, so a coin page fed by it alone lost every game a redeploy left behind. Newest contract
 *    first, each with its `v` (its page is /<chain>/v<N>/<id>) and the fields phaseOf reads, from the indexer's frozen
 *    row. [] for a chain with no earlier contract, or when the ledger cannot be reached.
 */
export async function loadEarlierGamesFor(key, token) {
  if (!earlierOf(chainOf(key)).length) return [];
  try {
    const q = new URLSearchParams({ chain: key, token: String(token), status: 'ended', history: '1', limit: '100' });
    const r = await fetch(API + '/api/bnb/games?' + q);
    if (!r.ok) return [];
    const j = await r.json();
    const big = (v) => (v == null ? 0n : BigInt(String(v).split('.')[0]));
    return (j.games || []).filter((row) => row.v).map((row) => ({
      id: Number(row.game_id), v: Number(row.v), chain: key, now: Number(j.now),
      token: { address: row.token, symbol: '', name: '', decimals: Number(row.token_decimals ?? 18) },
      isActive: row.is_active === true, jackpotClaimed: row.jackpot_claimed === true, lastBettor: row.last_bettor,
      timerEnd: big(row.timer_end), opensAt: big(row.opens_at), poolBalance: big(row.pool_balance), jackpot: big(row.jackpot),
      salvationPendingNum: big(row.salvation_pending_num), salvationLastActivity: big(row.salvation_last_activity),
    }));
  } catch { return []; }
}

export async function allowanceOf(token, owner, key = 'bsc') {
  if (!owner) return 0n;
  return clientFor(key).readContract({ address: token, abi: ERC20_ABI, functionName: 'allowance', args: [owner, chainOf(key).game] });
}
export async function balanceOfToken(token, owner, key = 'bsc') {
  if (!owner) return 0n;
  return clientFor(key).readContract({ address: token, abi: ERC20_ABI, functionName: 'balanceOf', args: [owner] });
}

// ─── writes ──────────────────────────────────────────────────────────────────────────────────
/** Simulate, send, wait. Returns the receipt so a caller refreshes only once it is really done. */
async function submit(provider, account, contract, functionName, args, value, key = 'bsc') {
  if (!provider) throw new Error('Connect a wallet first.');
  const wallet = createWalletClient({ account, chain: chainOf(key).viem, transport: custom(provider) });
  const { request } = await clientFor(key).simulateContract({ account, ...contract, functionName, args, value });
  const hash = await wallet.writeContract(request);
  const receipt = await clientFor(key).waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('The transaction reverted on chain after simulating clean.');
  await caughtUp(key, receipt.blockNumber);
  return receipt;
}

/**
 * ⛔ A RECEIPT IS NOT YET STATE. Base serves a receipt at pre-confirmation, before its block is the endpoint's "latest",
 *    so the next simulation still sees the old chain: 2026-10-06 the operator's first /launch/base game reverted
 *    ERC20InsufficientAllowance (0xfb8f41b2) one step after its approval had mined. Wait (up to 10 s) until the block
 *    the receipt names is the endpoint's latest. Returns at once on chains whose receipts follow their blocks.
 */
async function caughtUp(key, blockNumber) {
  for (let i = 0; i < 20; i++) {
    try { if ((await clientFor(key).getBlockNumber({ cacheTime: 0 })) >= BigInt(blockNumber)) return; } catch (_) { /* ask again */ }
    await new Promise((r) => setTimeout(r, 500));
  }
}

// ⚠️ A FUNCTION, not a constant: which contract depends on the chain now.
const gameFor = (key = 'bsc') => ({ address: chainOf(key).game, abi: ABI });
const erc20 = (address) => ({ address, abi: ERC20_ABI });

/** Approve, then read the allowance back until it shows (up to 15 s): the next step simulates against it. */
export async function approve(provider, account, token, amount, key = 'bsc') {
  const receipt = await submit(provider, account, erc20(token), 'approve', [chainOf(key).game, amount], undefined, key);
  for (let i = 0; i < 30; i++) {
    try { if (BigInt(await allowanceOf(token, account, key)) >= BigInt(amount)) break; } catch (_) { /* ask again */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  return receipt;
}

// ─── the chain's own coin ────────────────────────────────────────────────────────────────────
// ⛔ placeBet is NONPAYABLE: the contract settles in ERC-20, always. So a "BNB game" is a WBNB game,
//    and a wallet holding BNB reads as holding NOTHING — which is exactly what this page did: the
//    approve button said "approve 0" and sat disabled on a game the user had just funded.
// ⭐ The player should never learn any of that. They hold BNB, they bet BNB.
// ⚠️ It costs an extra transaction per bet (wrap, then bet) and that is STRUCTURAL, not a choice:
//    the contract cannot accept native, so something has to turn one into the other. The way to make
//    it one transaction is a payable entry point on the contract — worth having before Base and
//    Arbitrum, where a wrapped-native game is the default rather than a curiosity.
export const WRAPPED_NATIVE =
  (process.env.NEXT_PUBLIC_BNB_WRAPPED || '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c');

const WRAPPED_ABI = [
  { name: 'deposit', type: 'function', stateMutability: 'payable', inputs: [], outputs: [] },
  { name: 'withdraw', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'uint256' }], outputs: [] },
];

export const isWrappedNative = (token, key = 'bsc') =>
  Boolean(token) && String(token).toLowerCase() === String(chainOf(key).wrapped || '').toLowerCase();

/** Wrap and unwrap, both through submit() so they simulate first like every other write here. */
export const wrapNative = (provider, account, amount, key = 'bsc') =>
  submit(provider, account, { address: chainOf(key).nativeWrapper, abi: WRAPPED_ABI }, 'deposit', [], amount, key);
export const unwrapNative = (provider, account, amount, key = 'bsc') =>
  submit(provider, account, { address: chainOf(key).nativeWrapper, abi: WRAPPED_ABI }, 'withdraw', [amount], undefined, key);

/** Gas that has to survive a native bet: the wrap, a first approve, and the bet itself. */
const WRAP_GAS_UNITS = 500000n;

/**
 * What can actually be staked, in TOKEN units — the number every "do you hold enough" must use.
 * For an ordinary coin it is the balance. For the wrapper it is what is already wrapped PLUS the
 * native that could be, less the gas that must survive the transactions it takes.
 */
/**
 * ⛔ HOW MUCH OF THIS TOKEN MUST STAY IN THE WALLET TO PAY FOR USING IT — in the token's own units.
 * Non-zero only where the token IS the chain's native asset (Arc's USDC); 0n everywhere else.
 *
 * It is the NODE'S bound, maxFee x (approve + action x 1.3): a transaction is only accepted when the
 * wallet holds gasLimit x maxFeePerGas, so this is a requirement, not caution. `action` matters — a
 * createGame uses nearly twice a bet's gas, and a reserve sized for a bet would under-reserve it.
 * Rounded UP: rounding down under-reserves by up to one unit, the very failure this prevents.
 */
export async function gasReserveFor(token, key = 'bsc', action = 'bet') {
  const c = chainOf(key);
  if (!c.nativeToken || String(token).toLowerCase() !== String(c.nativeToken).toLowerCase()) return 0n;
  const g = c.gas || {};
  const actionGas = BigInt(g[action] || g.bet || 0n);
  if (actionGas === 0n) return 0n;
  const units = BigInt(g.approve || 0n) + (actionGas * 13n) / 10n;
  const maxFee = await maxFeeOf(key);
  const scale = 10n ** BigInt(Number(c.viem.nativeCurrency.decimals) - Number(c.nativeTokenDecimals));
  return (maxFee * units + scale - 1n) / scale;
}

/** The node's maxFeePerGas, or twice the gas price where the chain gives no EIP-1559 answer. */
async function maxFeeOf(key) {
  try {
    return BigInt((await clientFor(key).estimateFeesPerGas()).maxFeePerGas);
  } catch (_) {
    return BigInt(await clientFor(key).getGasPrice()) * 2n;   // no EIP-1559 answer: be generous
  }
}

/**
 * ⛔ A COIN THAT IS NOT THE GAS COIN STILL NEEDS THE GAS COIN (2026-10-23). On Arc the gas is USDC, so a wallet holding
 * only EURC or cirBTC can sign nothing: not the approve, not the create, not the bet. The page said so only after the
 * wallet refused (CreateGame's parseError: "Not enough USDC in your wallet for gas"). This answers before the click.
 *
 * { need, have } in the native asset's own units (18 dp on Arc) where the chain's gas IS a token (nativeToken) and this
 * coin is not it; null everywhere else. The gas coin itself is held back by gasReserveFor, and on every other chain
 * the gas is the chain's own coin, which the wallet already asks for in its own words. `need` is gasReserveFor's
 * bound for the same action: maxFee x (approve + action x 1.3).
 */
export async function gasCoinNeed(token, owner, key = 'bsc', action = 'bet') {
  const c = chainOf(key);
  if (!c.nativeToken || !token || !owner) return null;
  if (String(token).toLowerCase() === String(c.nativeToken).toLowerCase()) return null;
  const g = c.gas || {};
  const actionGas = BigInt(g[action] || g.bet || 0n);
  if (actionGas === 0n) return null;
  const units = BigInt(g.approve || 0n) + (actionGas * 13n) / 10n;
  const [maxFee, have] = await Promise.all([maxFeeOf(key), clientFor(key).getBalance({ address: owner })]);
  return { need: maxFee * units, have: BigInt(have) };
}

/**
 * A native amount for a sentence: two significant digits below 1, cents above. `up` rounds UP, for what is needed:
 * "about 0.068" must never read as less than the wallet will be asked for.
 */
export function gasCoinText(wei, key = 'bsc', up = false) {
  const n = Number(formatUnits(BigInt(wei), Number(chainOf(key).viem.nativeCurrency.decimals)));
  if (!(n >= 0.0001)) return n > 0 && up ? '0.0001' : '0';   // dust reads as nothing, never as 1.2e-12
  const round = up ? Math.ceil : Math.floor;
  if (n >= 1) return (round(n * 100) / 100).toFixed(2);
  const p = 10 ** (Math.floor(Math.log10(n)) - 1);
  return String(Number((round(n / p) * p).toPrecision(2)));
}

export async function spendableOf(token, owner, key = 'bsc', action = 'bet') {
  const held = await balanceOfToken(token, owner, key);
  // ⛔⛔ `nativeWrapper`, NOT `wrapped`. The question here is "can native BECOME this token", and
  //    only a WETH9-style wrapper can answer yes. On Arc the gas asset and the ERC-20 are ONE
  //    BALANCE at two decimal widths, so adding the native figure to the token figure mixes 18dp
  //    into 6dp and overstates the wallet by 1e12 — it rendered 10.5 USDC as
  //    10,345,128,990,009.55. There is nothing to add because there is nothing to wrap.
  if (!chainOf(key).nativeWrapper || !isWrappedNative(token, key)) {
    // ⛔ On a chain whose gas IS this token, spendable is held LESS the gas to use it. 0n reserve
    //    everywhere else, so BSC reads exactly as it did.
    const reserve = await gasReserveFor(token, key, action);
    return { spendable: held > reserve ? held - reserve : 0n, held, native: 0n, reserve, wraps: false };
  }
  const [native, gasPrice] = await Promise.all([
    clientFor(key).getBalance({ address: owner }),
    clientFor(key).getGasPrice().catch(() => 1000000000n),
  ]);
  const reserve = BigInt(gasPrice) * WRAP_GAS_UNITS;
  const extra = BigInt(native) > reserve ? BigInt(native) - reserve : 0n;
  return { spendable: held + extra, held, native: BigInt(native), reserve, wraps: true };
}

/**
 * Top the wrapper up to `amount` before a bet. Returns null for an ordinary coin and
 * { wrapped: false } when there is already enough — neither costs a transaction.
 */
export async function ensureWrappedFor(provider, account, token, amount, key = 'bsc') {
  // Same rule, same reason: with no wrapper there is no wrapping to do, and attempting a deposit()
  // on an asset that has none is the opaque revert `nativeWrapper = 0` exists to prevent.
  if (!chainOf(key).nativeWrapper || !isWrappedNative(token, key)) return null;
  const held = await balanceOfToken(token, account, key);
  if (held >= BigInt(amount)) return { wrapped: false };
  return { wrapped: true, receipt: await wrapNative(provider, account, BigInt(amount) - held, key) };
}

/**
 * ⛔ THE CHAIN CANNOT FLOOR ITS OWN WRAPPER, and answers that it has no opinion.
 *
 * minBetFloorFor prices a token by quoting [wrappedNative, token] on the DEX, which for the wrapper
 * degenerates to [WBNB, WBNB]: no pair, no price. Verified against the live deployment, all three:
 *
 *     minBetFloorFor(WBNB, false)  -> 0, false
 *     minBetFloorFor(WBNB, true)   -> 0, false
 *     insanityPoolFloorFor(WBNB)   -> 0, false
 *
 * So a native game had NO MINIMUM BET AND NO POOL FLOOR, which the operator ruled out in one line:
 * "we can't have no-floor rule." The wrapper IS the native asset, so the contract's own native
 * constants apply directly, and we take the LARGER of those and the operator's number — this can
 * only ever be stricter than the chain, never looser.
 *
 * ⚠️ THE SAME SUBSTITUTION LIVES IN THE BOT, src/bnbgame.js floorsFor(). Change both or neither.
 *    It is the ninth place the same premise has had to be fixed.
 */
export const NATIVE_MIN_BET_WEI = BigInt(process.env.NEXT_PUBLIC_BNB_NATIVE_MIN_BET_WEI || '500000000000000');

async function nativeConst(fnName, key = 'bsc') {
  // ⛔ at() defaults to BSC's address, so without the key this pointed the RIGHT client at the
  //    WRONG chain's contract — a read that fails into the catch and answers a confident 0n.
  return clientFor(key).readContract(at(fnName, [], key)).then(BigInt).catch(() => 0n);
}

/** The min bet this token really has to clear, in TOKEN units. Same shape for every token. */
const V3_FACTORY_ABI = [{ type: 'function', name: 'getPool', stateMutability: 'view',
  inputs: [{ type: 'address' }, { type: 'address' }, { type: 'uint24' }], outputs: [{ type: 'address' }] }];
const V3_POOL_ABI = [
  { type: 'function', name: 'slot0', stateMutability: 'view', inputs: [], outputs: [
    { name: 'sqrtPriceX96', type: 'uint160' }, { name: 'tick', type: 'int24' }, { name: 'observationIndex', type: 'uint16' },
    { name: 'observationCardinality', type: 'uint16' }, { name: 'observationCardinalityNext', type: 'uint16' },
    { name: 'feeProtocol', type: 'uint8' }, { name: 'unlocked', type: 'bool' } ] },
  { type: 'function', name: 'token0', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
];
const FLOOR_CONSTANTS_ABI = ['MIN_BET_NATIVE', 'MIN_BET_NATIVE_INSANITY', 'INSANITY_MIN_POOL_NATIVE'].map((name) => (
  { type: 'function', name, stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] }));

/**
 * ⭐ A LISTED COIN'S FLOORS (EURC, cirBTC on Arc, 2026-10-23). The contract cannot price the coin, so it enforces none;
 *    ours are the contract's own floors in dollars (Arc's constants are already USDC's 6-dp units) converted at the coin's
 *    own Uniswap V3 pool — its listed tier, never the near-empty 1% pool — net of the pool fee: the same number the wallet
 *    bot uses. { normal, insanity, insanityPool } as whole-coin strings, the shape CreateGame's pricedFloor takes; null
 *    for a coin that is not listed or a pool that cannot be read. A spot price: Arc has no V3 quoter.
 */
export async function listedFloor(token, key = 'bsc') {
  const host = listedOf(key, token);
  const c = chainOf(key);
  if (!host || !c.v3Factory || !c.wrapped || !c.game) return null;
  const pub = clientFor(key);
  const pool = await pub.readContract({ address: c.v3Factory, abi: V3_FACTORY_ABI, functionName: 'getPool', args: [host.address, c.wrapped, host.fee] });
  if (/^0x0+$/i.test(pool)) return null;
  const one = (functionName) => pub.readContract({ address: c.game, abi: FLOOR_CONSTANTS_ABI, functionName }).then(BigInt).catch(() => 0n);
  const [slot0, token0, mn, mi, mp, info] = await Promise.all([
    pub.readContract({ address: pool, abi: V3_POOL_ABI, functionName: 'slot0' }),
    pub.readContract({ address: pool, abi: V3_POOL_ABI, functionName: 'token0' }),
    one('MIN_BET_NATIVE'), one('MIN_BET_NATIVE_INSANITY'), one('INSANITY_MIN_POOL_NATIVE'),
    tokenInfo(host.address, key),
  ]);
  const sqrt = BigInt(slot0[0]);
  if (sqrt <= 0n) return null;
  const usdcIs0 = String(token0).toLowerCase() === c.wrapped.toLowerCase();
  const Q192 = 2n ** 192n;
  const out = (amt) => {
    const net = (amt * BigInt(1_000_000 - host.fee)) / 1_000_000n;
    return usdcIs0 ? (net * sqrt * sqrt) / Q192 : (net * Q192) / (sqrt * sqrt);
  };
  const s = (x) => (x > 0n ? formatUnits(x, info.decimals) : null);
  const normal = out(mn);
  if (normal <= 0n) return null;
  return { normal: s(normal), insanity: s(out(mi)), insanityPool: s(out(mp)) };
}

export async function minBetFloor(token, insanity, key = 'bsc') {
  const [wei, priced] = await clientFor(key).readContract(at('minBetFloorFor', [token, insanity], key));
  if (!isWrappedNative(token, key) || priced) {
    return { tokens: BigInt(wei), priced: Boolean(priced), native: false };
  }
  const chain = await nativeConst(insanity ? 'MIN_BET_NATIVE_INSANITY' : 'MIN_BET_NATIVE', key);
  const ours = insanity ? NATIVE_MIN_BET_WEI * 2n : NATIVE_MIN_BET_WEI;
  return { tokens: ours > chain ? ours : chain, priced: true, native: true };
}

/** And the pool an Insanity game needs, which the contract enforces for every token but this one. */
export async function insanityPoolFloor(token, key = 'bsc') {
  const [wei, priced] = await clientFor(key).readContract(at('insanityPoolFloorFor', [token], key));
  if (!isWrappedNative(token, key) || priced) {
    return { tokens: BigInt(wei), priced: Boolean(priced), native: false };
  }
  const chain = await nativeConst('INSANITY_MIN_POOL_NATIVE', key);
  return { tokens: chain, priced: chain > 0n, native: true };
}

/**
 * What THIS coin pays. Since the 2026-09-12 deployment the platform fee is PER TOKEN — 5% by
 * default, 4% by registry, 3% curated — so platformFeeBps() is the chain-wide DEFAULT and not what
 * the host is about to be charged. Measured on the live contract: platformFeeBps() 500, but
 * feeForToken(WBNB) 300 and feeForToken(AAAAA) 400. Quoting the default told a BNB host 5% on a
 * game the contract charges 3%, on the one screen where the host decides.
 */
/**
 * ⛔ CAN THIS CHAIN ROLL A DIE? Insanity is Salvador mode 3, and createGame REVERTS with BadParams
 * when vrfWrapper is address(0) (CrazyGame.sol:684). Arc's is zero. Returns null if the read itself
 * failed, which callers must treat as "unknown", never as "no".
 */
export async function vrfAvailable(key = 'bsc') {
  if (!chainOf(key).game) return null;
  try {
    const a = await clientFor(key).readContract({ ...gameFor(key), functionName: 'vrfWrapper' });
    return /[1-9a-f]/i.test(String(a).slice(2));
  } catch (_) {
    return null;
  }
}

export async function feeBpsFor(token, key = 'bsc') {
  const fee = await clientFor(key).readContract(at('feeForToken', [token], key)).catch(() => null);
  if (fee != null) return Number(fee);
  return Number(await clientFor(key).readContract(at('platformFeeBps', [], key)));
}

/**
 * What the wrapper is CALLED. Nobody holds "WBNB": they hold BNB, and the wrapper is plumbing they
 * should never have to learn. viem's chain definition names the coin, so this cannot drift from the
 * chain the pages actually talk to. Takes a tokenInfo object or a bare address.
 */
export const NATIVE_SYMBOL = bsc.nativeCurrency.symbol;
export function symbolOf(token, key = 'bsc') {
  const address = token && typeof token === 'object' ? token.address : token;
  const c = chainOf(key);
  // ⚠️ Per chain: the wrapper is WBNB on BSC and USDC on Arc, and each answers to its own coin's
  //    name. Nobody holds "WBNB", and on Arc the ERC-20 and the gas asset are the same money.
  if (address && c.wrapped && String(address).toLowerCase() === String(c.wrapped).toLowerCase()) {
    return c.viem.nativeCurrency.symbol;
  }
  return (token && typeof token === 'object' ? token.symbol : '') || '';
}

/**
 * The tokens the create page can offer, newest-money first.
 *
 * ⛔ Solana has an ONBOARDING REGISTRY to read (getSelectableTokens); BSC deliberately has none —
 *    any BEP-20 works, which is why this page took a pasted address in the first place. So the
 *    platform's universe here is derived rather than stored: the chain's own coin, which is offered
 *    ALWAYS because anyone holding gas holds it, plus every token that has actually hosted a game
 *    on this contract. Pasting still works for everything else; the list just removes the step for
 *    the cases that matter.
 *
 * `spendable` is the wrapper-aware figure from spendableOf, so BNB does not read as zero in a
 * wallet full of BNB — the bug this whole native path exists to kill.
 */
export async function listableTokens(owner, key = 'bsc') {
  const count = Number(await gameCount(key).catch(() => 0));
  const ids = Array.from({ length: count }, (_, i) => BigInt(i + 1));
  const [played, names] = await Promise.all([
    ids.length
      ? clientFor(key).multicall({ contracts: ids.map((i) => at('games', [i], key)), allowFailure: true })
      : [],
    STAGING ? {} : gameNames(key),
  ]);
  const seen = new Map();
  played.forEach((r, i) => {
    const raw = value(r);
    if (!raw) return;
    // ⚠️ A coin that only ever hosted [TEST] games is a test coin: production does not offer it.
    if (!STAGING && isTestName(names[String(ids[i])])) return;
    const t = readGame(raw).token;
    if (t) seen.set(String(t).toLowerCase(), t);
  });
  const c = chainOf(key);
  const wrapped = c.wrapped;
  const featured = (c.featured || []).filter((a) => String(a).toLowerCase() !== String(wrapped).toLowerCase());
  for (const a of [wrapped, ...featured]) seen.delete(String(a).toLowerCase());
  const addrs = [wrapped, ...featured, ...seen.values()];
  const rows = await Promise.all(addrs.map(async (address) => {
    const info = await tokenInfo(address, key).catch(() => ({ address, name: '', symbol: '???', decimals: 18 }));
    const s = owner ? await spendableOf(address, owner, key).catch(() => null) : null;
    return { ...info, address, spendable: s ? s.spendable : null, isNative: isWrappedNative(address, key) };
  }));
  // The coin stays pinned at the top, then the chain's featured tokens; the rest fall in behind them by what
  // the wallet actually holds, so a token you own is never below one you don't.
  const pinned = 1 + featured.length;
  const rest = rows.slice(pinned).sort((a, b) => {
    const x = a.spendable || 0n, y = b.spendable || 0n;
    return y > x ? 1 : y < x ? -1 : 0;
  });
  return [...rows.slice(0, pinned), ...rest];
}

/**
 * ⭐ `value` IS THE WHOLE NATIVE PATH. Pass it and the contract wraps what it was sent and bets in
 * ONE transaction with no allowance at all; omit it and this is the ERC-20 bet it always was.
 * The contract requires msg.value to equal `amount` exactly — too much would strand the remainder
 * with no owner, too little would fund the bet from money belonging to other games.
 */
export const placeBet = (provider, account, gameId, amount, value, key = 'bsc') =>
  submit(provider, account, gameFor(key), 'placeBet', [BigInt(gameId), amount], value, key);

/** Permissionless, and it PAYS OUT — reserveRoi transfers the ROI straight to the bet's player. */
export const reserveRoi = (provider, account, gameId, betId, key = 'bsc') =>
  submit(provider, account, gameFor(key), 'reserveRoi', [BigInt(gameId), BigInt(betId)], undefined, key);

export const claimJackpot = (provider, account, gameId, key = 'bsc') =>
  submit(provider, account, gameFor(key), 'claimJackpot', [BigInt(gameId)], undefined, key);

export const claimBounty = (provider, account, gameId, betId, key = 'bsc') =>
  submit(provider, account, gameFor(key), 'claimBounty', [BigInt(gameId), BigInt(betId)], undefined, key);

/** Same for hosting: `value` hosts in the chain's own coin, in one transaction. */
export const createGame = (provider, account, args, value, key = 'bsc') =>
  submit(provider, account, gameFor(key), 'createGame', args, value, key);

/**
 * ⭐ THE FUNCTION THAT ACTUALLY PAYS A SALVADOR BOUNTY. `reserveRoi` settles a matured bet and
 * creates NO bounty — the first version of these pages only ever called that one, so a game with
 * Salvador switched on paid no saviour anything and showed nothing about it.
 *
 * ⭐ IT STILL WORKS ON AN ALREADY-PAID BET. The contract decouples the two deliberately: whoever
 * reserved first used to destroy the saviour's bounty forever, including our own indexer doing
 * routine bookkeeping. So a bet paid by the plain path can still have its salvation claimed
 * afterwards — `y.salvaged` is the flag, not `y.reserved`.
 *
 * ⛔ BUT ONLY WHILE THE TIMER RUNS. `block.timestamp >= timerEnd` reverts TimerExpired, because a
 * bounty opened after play stopped is priced against a pot no further bet can dilute — audit
 * finding #7, measured at 8,391 bps of a pot moved after the game was already decided. The ROI
 * itself is never at risk; only the bounty closes with the game, and it closes permanently.
 */
export const reserveRoiWithSalvation = (provider, account, gameId, betId, saviourBetId, fee = 0n, key = 'bsc') =>
  submit(provider, account, gameFor(key), 'reserveRoiWithSalvation',
         [BigInt(gameId), BigInt(betId), BigInt(saviourBetId)], fee, key);

const VRF_WRAPPER_ABI = [{
  name: 'calculateRequestPriceNative', type: 'function', stateMutability: 'view',
  inputs: [{ type: 'uint32' }, { type: 'uint32' }], outputs: [{ type: 'uint256' }],
}];

/**
 * What a mode-3 salvation costs to open. Modes 1 and 2 are free — the contract refunds anything
 * sent by mistake. Quoted with headroom because the wrapper's price moves with gas between the
 * quote and the send, and an underpaid request is refused outright.
 */
export async function salvationFee(salvadorMode, key = 'bsc') {
  if (Number(salvadorMode) !== 3) return 0n;
  const wrapper = await clientFor(key).readContract({ ...gameFor(key), functionName: 'vrfWrapper' });
  const [gasLimit, words] = await Promise.all([
    clientFor(key).readContract({ ...gameFor(key), functionName: 'VRF_CALLBACK_GAS' }),
    clientFor(key).readContract({ ...gameFor(key), functionName: 'VRF_NUM_WORDS' }).catch(() => 1),
  ]);
  // [2026-08-24] THE QUOTE MUST CARRY A GAS PRICE, OR IT IS ALWAYS ZERO.
  // calculateRequestPriceNative derives the fee from tx.gasprice, and eth_call defaults that to 0.
  // Without gasPrice this returned 0, 130% of 0 is 0, and every salvation went out with value 0 --
  // which _openSalvation rejects with InsufficientFee() at the real gas price. AND THE FAILURE IS
  // INVISIBLE TO A SIMULATION: the simulate quotes 0 as well, so msg.value 0 >= fee 0 passes and the
  // transaction reverts only once it is on chain. That is what 'reverted after simulating clean' was.
  const gasPrice = await clientFor(key).getGasPrice();
  const price = await clientFor(key).readContract({
    address: wrapper, abi: VRF_WRAPPER_ABI, functionName: 'calculateRequestPriceNative',
    args: [Number(gasLimit), Number(words)], gasPrice,
  });
  if (price === 0n) throw new Error('VRF fee quoted as zero - refusing to send a salvation that would revert on chain');
  // The headroom is not politeness: the fee is gas-derived, so a gas-price rise between quoting and
  // inclusion raises it too. Overpayment is returned by _refund(), so the buffer costs nothing.
  return (price * 130n) / 100n;
}

/**
 * The saviour of a matured bet, or null. MIRRORS THE CONTRACT'S TRIPLE EXACTLY — it does not search
 * on chain, it VERIFIES, so naming the wrong bet is a revert rather than a wrong payment:
 *   saviourBetId > betId · bets[s].cumulativeAtJoin >= threshold · bets[s-1].cumulativeAtJoin < threshold
 *
 * ⚠️ threshold does NOT subtract accumulatedBase. That field is written by reserveRoi, so it is
 * zero on an unpaid bet and non-zero on a paid one — subtracting it would name a different saviour
 * for the same bet depending on whether it had been paid yet, and the contract would reject it.
 * This is the exact divergence the 2026-08-15 audit found in maturityThresholdOf.
 */
/**
 * The bet that pushed `y` past its target, if there is one — the raw relationship, with no guards.
 *
 * ⭐ It holds AFTER the salvation is paid too, which is exactly when a page with no indexer behind
 *    it needs to ask: "who saved whom" is the one thing the chain can still answer about a
 *    salvation that has already settled.
 */
export function saviourAt(bets, y) {
  if (!y) return null;
  const threshold = y.cumulativeAtJoin + y.roiTarget;
  const s = bets.find((b) => b.id > y.id && b.cumulativeAtJoin >= threshold);
  if (!s) return null;
  const prev = bets[s.id - 1];
  if (!prev || prev.cumulativeAtJoin >= threshold) return null;
  return s;
}

/** The saviour of a bet NOT yet salvaged — i.e. a bounty still there to be claimed. */
export function saviourFor(bets, y) {
  if (!y || y.salvaged) return null;
  return saviourAt(bets, y);
}

// ─── EIP-2612 permit ─────────────────────────────────────────────────────────────────────────
/**
 * Can this token be bet with in ONE signature, and if so under what EIP-712 domain?
 *
 * ⛔ DO NOT DETECT BY `nonces()` ALONE. Measured on BSC 2026-08-19: CAKE exposes `nonces()` (it uses
 * one for vote delegation) but has no `DOMAIN_SEPARATOR`. A detector checking only nonces declares
 * CAKE permit-capable, builds a signature, and the transaction reverts.
 *
 * ⭐ AND DO NOT ASSUME version '1'. Rather than guess the domain and hope, this CONSTRUCTS candidate
 * domains and checks each against the token's own DOMAIN_SEPARATOR. If none matches we cannot
 * produce a signature the token will accept, so we say no and the caller uses the approve path. A
 * wrong domain produces a signature that looks fine, costs gas, and fails on chain.
 *
 * Returns the domain to sign under, or null.
 */
const permitCache = new Map();

// ⚠️ viem's hashDomain needs the TYPES as well as the domain. Called as hashDomain({ domain }) it
// throws on types.EIP712Domain — which the first version of this file did, inside a try, so every
// token silently came back "no permit". It failed safe and it never worked. Verified against a real
// token before trusting it again.
const domainHash = (domain) =>
  hashDomain({ domain, types: { EIP712Domain: getTypesForEIP712Domain({ domain }) } });

export async function permitDomainFor(token, key = 'bsc') {
  // ⚠️ KEYED BY CHAIN TOO. A domain is chain-specific (chainId is IN it), so caching by address
  //    alone would hand one chain's domain to another for any address that exists on both.
  const ck = key + ':' + token;
  if (permitCache.has(ck)) return permitCache.get(ck);
  let domain = null;
  try {
    const onchain = await clientFor(key).readContract({ address: token, abi: PERMIT_ABI, functionName: 'DOMAIN_SEPARATOR' });

    // ⭐ ASK BEFORE GUESSING. EIP-5267's eip712Domain() states the exact fields; our launchpad
    // tokens implement it. Guessing name/version is the fallback, not the plan.
    try {
      const d = await clientFor(key).readContract({ address: token, abi: PERMIT_ABI, functionName: 'eip712Domain' });
      const cand = { name: d[1], version: d[2], chainId: Number(d[3]), verifyingContract: d[4] };
      if (domainHash(cand) === onchain) domain = cand;
    } catch { /* no EIP-5267, fall through to reconstruction */ }

    if (!domain) {
      const name = await clientFor(key).readContract({ address: token, abi: PERMIT_ABI, functionName: 'name' });
      for (const version of ['1', '2']) {
        const cand = { name, version, chainId: chainOf(key).viem.id, verifyingContract: token };
        if (domainHash(cand) === onchain) { domain = cand; break; }
      }
    }
  } catch { domain = null; }   // no DOMAIN_SEPARATOR at all -> not a permit token
  permitCache.set(ck, domain);
  return domain;
}

const PERMIT_ABI = [
  { name: 'name', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
  { name: 'eip712Domain', type: 'function', stateMutability: 'view', inputs: [], outputs: [
    { type: 'bytes1' }, { type: 'string' }, { type: 'string' }, { type: 'uint256' },
    { type: 'address' }, { type: 'bytes32' }, { type: 'uint256[]' }] },
  { name: 'DOMAIN_SEPARATOR', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'bytes32' }] },
  { name: 'nonces', type: 'function', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
];

const PERMIT_TYPES = {
  Permit: [
    { name: 'owner', type: 'address' },
    { name: 'spender', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
};

/**
 * Bet in ONE transaction on a permit token: an off-chain signature instead of an approve.
 * ⚠️ The signature is gasless but it is still a wallet prompt. The saving is one TRANSACTION, not
 * one interaction — worth being accurate about, since the one-time blanket approval is what
 * actually removes prompts for tokens like USDT that have no permit at all.
 */
export async function placeBetWithPermit(provider, account, gameId, amount, token, domain, key = 'bsc') {
  const wallet = createWalletClient({ account, chain: chainOf(key).viem, transport: custom(provider) });
  const nonce = await clientFor(key).readContract({ address: token, abi: PERMIT_ABI, functionName: 'nonces', args: [account] });
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);

  const signature = await wallet.signTypedData({
    account, domain, types: PERMIT_TYPES, primaryType: 'Permit',
    // ⛔⛔ THE SPENDER IS THIS CHAIN'S CONTRACT. It was the bare BSC constant, so an Arc permit
    //    named the BSC game as spender; the signature then did not match the permit the Arc game
    //    made, permit() reverted into placeBetWithPermit's catch, and the bet died on the pull with
    //    "ERC20: transfer amount exceeds allowance". It MUST equal the address that calls permit.
    message: { owner: account, spender: chainOf(key).game, value: amount, nonce, deadline },
  });
  const { r, s, v, yParity } = parseSignature(signature);
  // Some wallets return yParity rather than v; the contract wants v.
  const vv = v !== undefined ? Number(v) : Number(yParity) + 27;

  return submit(provider, account, gameFor(key), 'placeBetWithPermit',
    [BigInt(gameId), amount, deadline, vv, r, s], undefined, key);
}

// ─── formatting ──────────────────────────────────────────────────────────────────────────────
export function fmt(v, decimals, maxFrac = 2) {
  if (v === undefined || v === null) return '—';
  const parts = formatUnits(v, decimals).split('.');
  const grouped = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const all = (parts[1] || '').replace(/0+$/, '');
  let frac = all.slice(0, maxFrac);
  // ⚠️ A NATIVE GAME'S NUMBERS ARE SMALL, and two decimal places are wrong for them. Two places
  //    is right for a memecoin holding millions of units and useless for BNB.
  //
  // 🩸 I FIXED HALF OF THIS AND SHIPPED THE OTHER HALF. The first version only rescued amounts
  //    that would render as NOTHING — a 0.001 min bet showing "0.00". But the worse case renders as
  //    something, and therefore gets believed: game #1's pot of 0.014197194 displayed as "0.01" in
  //    the jackpot, on the claim button and in the pool, and bet #0's ROI TARGET of 0.01455 showed
  //    as "0.01", IDENTICAL TO ITS OWN STAKE of 0.0097. The operator read the page, did the
  //    arithmetic, and reported that the jackpot maths did not check out. It did; the page lied.
  //    "Is it zero" was never the question — the question is whether the digits shown carry the
  //    information, and below 1 a fixed two of them never do.
  //
  // ⭐ So: SIGNIFICANT figures, not decimal places, once the whole part is zero. Count past the
  //    leading zeros and keep four real digits, which reads the same whether the amount is 0.0142
  //    or 0.000141. Anything at or above 1 keeps `maxFrac` exactly as before, so every existing
  //    caller — pots of millions, 35,786.89 — is untouched.
  if (parts[0] === '0' && all) {
    const leadingZeros = all.length - all.replace(/^0+/, '').length;
    frac = all.slice(0, leadingZeros + 4);
  }
  return frac ? grouped + '.' + frac : grouped;
}
export const parse = (s, decimals) => parseUnits(String(s || '0'), decimals);
export const pct = (b) => (Number(b) / 100).toFixed(Number(b) % 100 ? 2 : 0) + '%';
export const shortAddr = (a) => (a && a !== '0x0000000000000000000000000000000000000000' ? a.slice(0, 6) + '…' + a.slice(-4) : '—');

export function countdown(secs) {
  const s = Math.max(0, Math.floor(Number(secs)));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), q = s % 60;
  if (h) return h + 'h ' + String(m).padStart(2, '0') + 'm';
  if (m) return m + 'm ' + String(q).padStart(2, '0') + 's';
  return q + 's';
}

export const SALVADOR_MODES = ['off', 'fixed rate', 'progressive', 'Insanity'];

/**
 * What the game is waiting for. Kept in ONE place because three pages ask the same question, and a
 * countdown that disagrees with the contract is worse than no countdown at all.
 */
export function phaseOf(g, now) {
  const t = now === undefined ? g.now : now;
  const end = Number(g.timerEnd);
  const claimAt = end + Number(g.jackpotDelay || 300n);
  if (g.jackpotClaimed) return { key: 'finished', label: 'FINISHED', detail: 'jackpot already claimed' };
  if (!g.isActive) return { key: 'finished', label: 'INACTIVE', detail: '' };
  // ⭐ Created, pot in, but not taking bets yet: the deployment's OPEN_DELAY. The timer runs from here.
  const opens = Number(g.opensAt || 0n);
  if (t < opens) return { key: 'opening', label: 'OPENS SOON', detail: 'betting opens in ' + countdown(opens - t) };
  if (t < end) return { key: 'running', label: 'RUNNING', detail: countdown(end - t) + ' left' };
  if (t < claimAt) return { key: 'cooldown', label: 'TIMER OUT', detail: 'jackpot unlocks in ' + countdown(claimAt - t) };
  if (g.salvationPendingNum > 0n && t < Number(g.salvationLastActivity) + Number(g.salvationExtra || 0n)) {
    return { key: 'held', label: 'HELD', detail: g.salvationPendingNum + ' salvation(s) still rolling' };
  }
  return { key: 'claimable', label: 'JACKPOT CLAIMABLE', detail: 'by ' + shortAddr(g.lastBettor) };
}
