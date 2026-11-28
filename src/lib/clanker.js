// ─────────────────────────────────────────────────────────────────────────────────────────────
// Clanker v4 on Base — the launch half, for the website. Stage 1 (the coin alone) was tested live 2026-10-06 (DUSTPAN);
// stage 2 attaches the game: the coin's bot is named its fee recipient and admin, and the minimum bet is priced off the
// coin's own pool (quoteCoinForEth).
//
// ⭐ BUILT FROM REAL LAUNCHES, decoded on Base mainnet 2026-10-06, not from the docs alone:
//    · ONE PAYABLE CALL: Clanker's factory deployToken(DeploymentConfig), value = the dev buy (no launch fee). It
//      returns the coin's address, so a simulation names the coin before the wallet is asked.
//    · 197 of the last 200 launches use the STATIC-FEE hook; clanker.world's own default is 1% each way, which is
//      exactly the operator's fixed 1% (2026-10-05). The hook's fee data, the creator-fee preference (paid in WETH),
//      the anti-sniper module's settings and the dev-buy data were re-encoded here and matched real clanker.world
//      launches BYTE FOR BYTE (scratchpad basex/clankerenc.js).
//    · The liquidity is clanker.world's standard five-position curve from tick -230400, and its anti-sniper fee
//      (ClankerSniperAuctionV2) starts high and decays to nothing over 15 s. The dev buy, inside the launch, is exempt.
//    · A launch uses about 5.75M gas.
//
// ⭐ OPERATOR'S TERMS, 2026-10-05: Clanker, creator fee FIXED at 1% (no field). The fees go to the coin's bot when a
//    game is attached (the wallet that launches, for a coin alone); they reach Clanker's fee locker in WETH, and the
//    recipient claims there.
// ─────────────────────────────────────────────────────────────────────────────────────────────
import { createWalletClient, custom, getAddress, encodeAbiParameters, decodeEventLog, toHex } from 'viem';
import { clientFor, chainOf } from '@/lib/bnbGame';
import CLANKER_ABI from '@/lib/clankerAbi.json';

const ZERO = '0x0000000000000000000000000000000000000000';

// What every chain shares: our terms (the operator's fixed 1%, fees in WETH) and clanker.world's standard curve.
const COMMON = {
  // The operator's fixed 1%, in Uniswap pips, on both sides (the coin in, and WETH in).
  feePips: 10000,
  creatorFeeBps: 100,
  tickIfToken0IsClanker: -230400,
  tickSpacing: 200,
  // clanker.world's standard curve: five positions, as fractions of the supply in bps.
  tickLower: [-230400, -214000, -202000, -155000, -141000],
  tickUpper: [-214000, -155000, -155000, -120000, -120000],
  positionBps: [1000, 5000, 1500, 2000, 500],
  // 1 = Paired: the creator's fees arrive in WETH, not in the coin.
  feePreferencePaired: 1,
  // What a launch says about where it came from; clanker.world writes {"interface":"clanker.world",...}.
  context: JSON.stringify({ interface: 'The Crazy Game', platform: '', messageId: '', id: '' }),
};

/**
 * ⭐ CLANKER v4 PER CHAIN (2026-11-25, with Arbitrum). Every function below takes the chain as its last argument and
 *    defaults to Base, so every caller written before Arbitrum launches on Base exactly as before.
 * ⚠️ THE CHAINS' CLANKERS ARE NOT THE SAME VERSION. Base's static-fee hook is StaticFeeV2, whose pool data wraps the fees
 *    in (extension, extensionData, feeData); Arbitrum's is the earlier static hook, which takes the two fees plain, and its
 *    anti-sniper module (a block delay) takes no data at all, where Base's sniper auction takes three numbers. Both read
 *    off real launches on each chain, and Arbitrum's simulated with exactly these values before any launch (accepted,
 *    5.19M gas, a 0.0065 ETH dev buy).
 */
export const CLANKER_BY_CHAIN = {
  // Verified on chain 2026-10-06 (all carry code, all named so by Blockscout's verified sources).
  base: {
    ...COMMON,
    chain: 'base', chainId: 8453n, label: 'Base', chartSlug: 'base',
    factory: getAddress('0xE85A59c628F7d27878ACeB4bf3b35733630083a9'),       // Clanker v4
    hook: getAddress('0xb429d62f8f3bFFb98CdB9569533eA23bF0Ba28CC'),          // ClankerHookStaticFeeV2
    locker: getAddress('0xffA37784D619F228D8B379d287a4D7282e500762'),        // ClankerLpLockerFeeConversion
    feeLocker: getAddress('0xF3622742b1E446D92e45E22923Ef11C2fcD55D68'),     // ClankerFeeLocker
    mevModule: getAddress('0xebB25BB797D82CB78E1bc70406b13233c0854413'),     // ClankerSniperAuctionV2
    devBuy: getAddress('0x1331f0788F9c08C8F38D52c7a1152250A9dE00be'),        // ClankerUniv4EthDevBuy
    weth: getAddress('0x4200000000000000000000000000000000000006'),
    v4Quoter: getAddress('0x0d5e0F971ED27FBfF6c2837bf31316121532048D'),
    poolDataKind: 'wrapped',
    // The anti-sniper fee: 666,777 pips at the start, 41,673 at the end, over 15 seconds.
    mev: [666777, 41673, 15n],
  },
  // Verified on chain 2026-11-25: every address carries code; the shape copied from Arbitrum's own launches
  // (0x6000be7f…42e4 static hook, 0xcbbffa71…0100 dev buy) and simulated before use.
  arbitrum: {
    ...COMMON,
    chain: 'arbitrum', chainId: 42161n, label: 'Arbitrum', chartSlug: 'arbitrum',
    factory: getAddress('0xEb9D2A726Edffc887a574dC7f46b3a3638E8E44f'),       // Clanker v4 (deprecated() false)
    hook: getAddress('0xf7aC669593d2D9D01026Fa5B756DD5B4f7aAa8Cc'),          // Clanker static-fee hook (v4.0)
    locker: getAddress('0xffA37784D619F228D8B379d287a4D7282e500762'),        // the same locker as Base's
    feeLocker: getAddress('0x92C0DCbAba17b0F5f3a7537dA82c0F80520e4dF6'),     // ClankerFeeLocker
    mevModule: getAddress('0x4E35277306a83D00E13e8C8A4307C672FA31FC99'),     // block-delay anti-sniper module
    devBuy: getAddress('0x70aDdc06fE89a5cF9E533aea8D025dB06795e492'),        // ETH dev buy (Base's data shape)
    weth: getAddress('0x82aF49447D8a07e3bd95BD0d56f35241523fBab1'),
    v4Quoter: getAddress('0x3972C00f7ed4885e145823eb7C655375d275A1C5'),
    poolDataKind: 'plain',
    mev: null,
  },
};
/** One chain's Clanker. Throws for a chain without one, rather than launching on Base's addresses. */
export function clankerOf(chain = 'base') {
  const c = CLANKER_BY_CHAIN[chain];
  if (!c) throw new Error('No Clanker on ' + chain);
  return c;
}
// ⭐ Base's, under the name every caller before Arbitrum imports.
export const CLANKER = CLANKER_BY_CHAIN.base;

/** The coin's page on Clanker. */
export const clankerTokenUrl = (token) => 'https://www.clanker.world/clanker/' + String(token).toLowerCase();

/** The coin's chart. ⭐ DexScreener lists a Clanker pool by itself; clanker.world shows a coin launched from
 *  another site only after someone pastes its creation tx there (operator, DUSTPAN, 2026-10-06). */
export const chartUrl = (token, chain = 'base') => 'https://dexscreener.com/' + clankerOf(chain).chartSlug + '/' + String(token).toLowerCase();

// ⭐ A COIN'S PICTURE IS A WEB LINK, NOT ipfs://. Our first live launch (DUSTPAN, 2026-10-06) wrote ipfs://bafy… and
//    clanker.world showed no picture at all; its own launches write https Pinata gateway links. Same bytes, same CID.
export const IMAGE_GATEWAY = 'https://gateway.pinata.cloud/ipfs/';
/** A CID (or an ipfs:// link) -> the https link a coin should carry. */
export const webImage = (cidOrUri) => IMAGE_GATEWAY + String(cidOrUri).replace(/^ipfs:\/\//i, '');

const POOL_DATA = [{ type: 'tuple', components: [{ name: 'extension', type: 'address' }, { name: 'extensionData', type: 'bytes' }, { name: 'feeData', type: 'bytes' }] }];
const FEE_DATA = [{ type: 'uint24' }, { type: 'uint24' }];
const LOCKER_DATA = [{ type: 'tuple', components: [{ name: 'feePreference', type: 'uint8[]' }] }];
const MEV_DATA = [{ type: 'uint24' }, { type: 'uint24' }, { type: 'uint256' }];
const DEV_BUY_DATA = [
  { type: 'tuple', components: [{ type: 'address' }, { type: 'address' }, { type: 'uint24' }, { type: 'int24' }, { type: 'address' }] },
  { type: 'uint128' }, { type: 'address' }];

/** A salt nobody else is using: the coin's address depends on it. */
export function randomSalt() {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return toHex(b);
}

/** ETH as a person types it -> wei, EXACTLY (no float). null for anything that is not an amount. */
export function parseEth(text) {
  const s = String(text == null ? '' : text).trim().replace(/[, _]/g, '');
  if (s === '') return 0n;
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  if (frac.length > 18) return null;
  return BigInt(whole) * 10n ** 18n + BigInt((frac + '0'.repeat(18)).slice(0, 18) || '0');
}

/** One link, or nothing — the same rule as /launch/arc and /launch/robinhood. */
export function oneLink(raw) {
  const v = String(raw || '').trim();
  if (!v) return true;
  if (v.length > 200) return false;
  if (/https?:\/\//i.test(v.slice(1))) return false;
  try {
    const u = new URL(v);
    return (u.protocol === 'https:' || u.protocol === 'http:') && /\.[a-z]{2,}$/i.test(u.hostname);
  } catch (_) {
    return false;
  }
}

/**
 * The metadata string a Clanker coin carries, in clanker.world's own shape. The coin's address depends on every byte
 * of it, so the launch record (/launchpad/base/prepare) builds it and the page launches exactly what it returned.
 */
export function metadataOf({ description, socials }) {
  const urls = [];
  if (socials && socials.website) urls.push({ platform: 'website', url: socials.website });
  if (socials && socials.twitter) urls.push({ platform: 'x', url: socials.twitter });
  if (socials && socials.telegram) urls.push({ platform: 'telegram', url: socials.telegram });
  return JSON.stringify({ description: description || '', socialMediaUrls: urls, auditUrls: [] });
}

/**
 * The deployToken argument for a launch. `feeRecipient` is the creator for a coin alone, the coin's bot when a game is
 * attached.
 * ⭐ THE RECIPIENT IS ALSO THE REWARD ADMIN: Clanker lets only a reward's admin move it (locker.updateRewardRecipient /
 *    updateRewardAdmin, Unauthorized() 0x82b42900 for anyone else, simulated 2026-10-06). With the bot as both, nobody
 *    can steer the fees away from the game while it plays, and the bot hands both to the creator when it retires
 *    (base-sweep), exactly as Robinhood's pons bot hands over its fee recipient.
 */
export function deploymentConfig({ creator, name, symbol, salt, image, metadata, feeRecipient, devBuyWei, chain = 'base' }) {
  const C = clankerOf(chain);
  const devBuy = BigInt(devBuyWei || 0n);
  const feeData = encodeAbiParameters(FEE_DATA, [C.feePips, C.feePips]);
  return {
    tokenConfig: {
      tokenAdmin: getAddress(creator), name, symbol, salt, image, metadata, context: C.context, originatingChainId: C.chainId,
    },
    poolConfig: {
      hook: C.hook, pairedToken: C.weth,
      tickIfToken0IsClanker: C.tickIfToken0IsClanker, tickSpacing: C.tickSpacing,
      // Base's StaticFeeV2 wants the fees wrapped; Arbitrum's earlier static hook takes them plain (see CLANKER_BY_CHAIN).
      poolData: C.poolDataKind === 'plain'
        ? feeData
        : encodeAbiParameters(POOL_DATA, [{ extension: ZERO, extensionData: '0x', feeData }]),
    },
    lockerConfig: {
      locker: C.locker,
      rewardAdmins: [getAddress(feeRecipient || creator)],
      rewardRecipients: [getAddress(feeRecipient || creator)],
      rewardBps: [10000],
      tickLower: C.tickLower, tickUpper: C.tickUpper, positionBps: C.positionBps,
      lockerData: encodeAbiParameters(LOCKER_DATA, [{ feePreference: [C.feePreferencePaired] }]),
    },
    mevModuleConfig: { mevModule: C.mevModule, mevModuleData: C.mev ? encodeAbiParameters(MEV_DATA, C.mev) : '0x' },
    // The dev buy is an extension: plain ETH in the launch, coins straight to the creator, exempt from the sniper fee.
    extensionConfigs: devBuy > 0n ? [{
      extension: C.devBuy, msgValue: devBuy, extensionBps: 0,
      extensionData: encodeAbiParameters(DEV_BUY_DATA, [[ZERO, ZERO, 0, 0, ZERO], 0n, getAddress(creator)]),
    }] : [],
  };
}

/** Gas limit = estimate x 1.3: Base's L1 data fee is paid in ETH beside the gas, so only execution needs room; Arbitrum
 *  puts its L1 share into the estimate itself, so the same margin covers it. */
const GAS_HEADROOM_BPS = 13000n;

/**
 * Launch the coin, in one transaction.
 * ⛔ SIMULATED BEFORE THE WALLET IS ASKED, which also names the coin (deployToken returns its address); a launch that
 *    would revert costs nothing and says why.
 * ⚠️ THE ADDRESS DEPENDS ON THE METADATA AND THE SALT, so both come from the launch record (/launchpad/base/prepare)
 *    and the call is exactly the record's.
 * ⛔ AND CHECKED AFTER: the coin must come out of Clanker's own TokenCreated event at the simulated address, and
 *    Clanker must list it with our hook and locker. What the dev buy got is read from the coin's own Transfer.
 */
export async function launchCoin(provider, account, { name, symbol, image, metadata, salt, feeRecipient, devBuyWei, onPredicted, onSent, chain = 'base' }) {
  if (!provider) throw new Error('Connect a wallet first.');
  const C = clankerOf(chain);
  const pub = clientFor(chain);
  const devBuy = BigInt(devBuyWei || 0n);
  const config = deploymentConfig({ creator: account, name, symbol, salt, image, metadata, feeRecipient, devBuyWei: devBuy, chain });
  const call = { address: C.factory, abi: CLANKER_ABI, functionName: 'deployToken', args: [config], value: devBuy, account };
  const { request, result } = await pub.simulateContract(call);
  const token = getAddress(result);
  if (onPredicted) onPredicted(token);
  const est = await pub.estimateContractGas(call);
  const wallet = createWalletClient({ account, chain: chainOf(chain).viem, transport: custom(provider) });
  const hash = await wallet.writeContract({ ...request, gas: (est * GAS_HEADROOM_BPS) / 10000n });
  // ⭐ The hash, the moment the wallet returns it: a page closed before the receipt can still be recovered.
  if (onSent) { try { await onSent(hash); } catch (_) { /* recovery aid only */ } }
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('The launch reverted on chain after simulating clean.');
  let created = null;
  let tokensOut = 0n;
  for (const l of receipt.logs) {
    if (getAddress(l.address) === C.factory) {
      try {
        const ev = decodeEventLog({ abi: CLANKER_ABI, data: l.data, topics: l.topics });
        if (ev.eventName === 'TokenCreated') created = getAddress(ev.args.tokenAddress);
      } catch (_) { /* another factory event */ }
    } else if (getAddress(l.address) === token && l.topics[0] === TRANSFER && l.topics[2] && getAddress('0x' + l.topics[2].slice(26)) === getAddress(account)) {
      tokensOut += BigInt(l.data);
    }
  }
  if (created !== token) throw new Error('The launch went through, but Clanker announced a different coin than the simulation named. Check it on the explorer before relying on it.');
  const info = await deploymentInfo(token, chain).catch(() => null);
  const known = !!(info && getAddress(info.hook) === C.hook && getAddress(info.locker) === C.locker);
  return { token, tokensOut, hash, receipt, known, gasUsed: receipt.gasUsed };
}

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

/** Clanker's record of a coin: { token, hook, locker }, all zero for a coin Clanker did not deploy. */
export async function deploymentInfo(token, chain = 'base') {
  const [t, hook, locker] = await clientFor(chain).readContract({
    address: clankerOf(chain).factory, abi: CLANKER_ABI, functionName: 'deploymentInfoForToken', args: [getAddress(token)] });
  return { token: t, hook, locker, exists: getAddress(t) !== ZERO };
}

const TOKEN_ABI = [{
  type: 'function', name: 'allData', stateMutability: 'view', inputs: [],
  outputs: [{ name: 'originalAdmin', type: 'address' }, { name: 'admin', type: 'address' }, { name: 'image', type: 'string' },
    { name: 'metadata', type: 'string' }, { name: 'context', type: 'string' }],
}, { type: 'function', name: 'updateImage', stateMutability: 'nonpayable', inputs: [{ name: 'image_', type: 'string' }], outputs: [] }];

/** What the creator wrote into a Clanker coin (image, description, links), from the coin itself. */
export async function coinInfo(token, chain = 'base') {
  const [originalAdmin, admin, image, metadata] = await clientFor(chain).readContract({
    address: getAddress(token), abi: TOKEN_ABI, functionName: 'allData' });
  let meta = {};
  try { meta = JSON.parse(metadata || '{}'); } catch (_) { /* free text from another launcher */ }
  const urls = Array.isArray(meta.socialMediaUrls) ? meta.socialMediaUrls : [];
  const pick = (p) => (urls.find((u) => u && String(u.platform).toLowerCase() === p) || {}).url || '';
  return {
    originalAdmin, admin, image, description: typeof meta.description === 'string' ? meta.description : '',
    socials: { website: pick('website'), twitter: pick('x') || pick('twitter'), telegram: pick('telegram') },
  };
}

// ── creator fees: the locker COLLECTS from the pool into the fee locker, the recipient CLAIMS from there ──────────────
const LOCKER_ABI = [
  { type: 'function', name: 'collectRewards', stateMutability: 'nonpayable', inputs: [{ type: 'address' }], outputs: [] },
];
const FEE_LOCKER_ABI = [
  { type: 'function', name: 'availableFees', stateMutability: 'view', inputs: [{ type: 'address' }, { type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'claim', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'address' }], outputs: [] },
];

/** WETH (and any of the coin itself) waiting in Clanker's fee locker for `owner`. */
export async function claimable(owner, token, chain = 'base') {
  const C = clankerOf(chain);
  const pub = clientFor(chain);
  const [weth, coin] = await Promise.all([
    pub.readContract({ address: C.feeLocker, abi: FEE_LOCKER_ABI, functionName: 'availableFees', args: [getAddress(owner), C.weth] }),
    pub.readContract({ address: C.feeLocker, abi: FEE_LOCKER_ABI, functionName: 'availableFees', args: [getAddress(owner), getAddress(token)] }),
  ]);
  return { weth: BigInt(weth), coin: BigInt(coin) };
}

async function send(provider, account, call, chain = 'base') {
  if (!provider) throw new Error('Connect a wallet first.');
  const pub = clientFor(chain);
  const { request } = await pub.simulateContract({ ...call, account });
  const wallet = createWalletClient({ account, chain: chainOf(chain).viem, transport: custom(provider) });
  const hash = await wallet.writeContract(request);
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('The transaction reverted on chain after simulating clean.');
  return { hash };
}

/** Move a coin's earned fees out of its pool into the fee locker (anyone may; it simulates first). */
export const collectFees = (provider, account, token, chain = 'base') =>
  send(provider, account, { address: clankerOf(chain).locker, abi: LOCKER_ABI, functionName: 'collectRewards', args: [getAddress(token)] }, chain);

/** Pay a recipient's fees out of the fee locker, in `currency` (WETH, or the coin). */
export const claimFees = (provider, account, owner, currency, chain = 'base') =>
  send(provider, account, { address: clankerOf(chain).feeLocker, abi: FEE_LOCKER_ABI, functionName: 'claim', args: [getAddress(owner), getAddress(currency)] }, chain);

/** The coin's admin points its picture somewhere else (Clanker lets only the admin; it simulates first). */
export const updateImage = (provider, account, token, image, chain = 'base') =>
  send(provider, account, { address: getAddress(token), abi: TOKEN_ABI, functionName: 'updateImage', args: [String(image)] }, chain);

const REWARDS_ABI = [{
  type: 'function', name: 'tokenRewards', stateMutability: 'view', inputs: [{ type: 'address' }],
  outputs: [{ type: 'tuple', components: [
    { name: 'token', type: 'address' },
    { name: 'poolKey', type: 'tuple', components: [
      { name: 'currency0', type: 'address' }, { name: 'currency1', type: 'address' }, { name: 'fee', type: 'uint24' },
      { name: 'tickSpacing', type: 'int24' }, { name: 'hooks', type: 'address' }] },
    { name: 'positionId', type: 'uint256' }, { name: 'numPositions', type: 'uint256' },
    { name: 'rewardBps', type: 'uint16[]' }, { name: 'rewardAdmins', type: 'address[]' }, { name: 'rewardRecipients', type: 'address[]' },
  ] }],
}];

// ── the game half: pricing the minimum bet, funding the bot ──────────────────────────────────────────────────────
// Uniswap's V4Quoter of each chain (clankerOf(chain).v4Quoter; Base's is the wallet bot's evm.js base venue). It answers
// by reverting, so it is simulated.
const POOL_KEY = [
  { name: 'currency0', type: 'address' }, { name: 'currency1', type: 'address' },
  { name: 'fee', type: 'uint24' }, { name: 'tickSpacing', type: 'int24' }, { name: 'hooks', type: 'address' },
];
const QUOTER_ABI = [{
  type: 'function', name: 'quoteExactInputSingle', stateMutability: 'nonpayable',
  inputs: [{ name: 'params', type: 'tuple', components: [
    { name: 'poolKey', type: 'tuple', components: POOL_KEY },
    { name: 'zeroForOne', type: 'bool' }, { name: 'exactAmount', type: 'uint128' }, { name: 'hookData', type: 'bytes' },
  ] }],
  outputs: [{ name: 'amountOut', type: 'uint256' }, { name: 'gasEstimate', type: 'uint256' }],
}];

/**
 * Coins that `wei` of ETH buys in the coin's own Clanker pool, after its fees: the quoter runs the hook, so the 1%
 * (and, in a coin's first 15 seconds, the anti-sniper fee) is already off. 0n when the pool cannot be read.
 * ⭐ The pool key comes from Clanker's locker, the record of the pool it created, never rebuilt from constants.
 */
export async function quoteCoinForEth(token, wei, chain = 'base') {
  try {
    const C = clankerOf(chain);
    const { poolKey } = await rewardsOf(token, chain);
    const zeroForOne = getAddress(poolKey.currency0) === C.weth;
    if (!zeroForOne && getAddress(poolKey.currency1) !== C.weth) return 0n;
    const { result } = await clientFor(chain).simulateContract({
      address: C.v4Quoter, abi: QUOTER_ABI, functionName: 'quoteExactInputSingle',
      args: [{ poolKey, zeroForOne, exactAmount: BigInt(wei), hookData: '0x' }],
    });
    return BigInt(result[0]);
  } catch (_) { return 0n; }
}

/** Plain ETH to an address (the coin's bot: its seed and fuel). */
export async function sendEth(provider, account, to, wei, chain = 'base') {
  if (!provider) throw new Error('Connect a wallet first.');
  const pub = clientFor(chain);
  const wallet = createWalletClient({ account, chain: chainOf(chain).viem, transport: custom(provider) });
  const hash = await wallet.sendTransaction({ to: getAddress(to), value: BigInt(wei) });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('The transfer reverted on chain.');
  return { hash, receipt };
}

/** Who a coin's creator fees go to, from Clanker's locker (works for any coin it locks, ours or not). */
export async function rewardsOf(token, chain = 'base') {
  const r = await clientFor(chain).readContract({ address: clankerOf(chain).locker, abi: REWARDS_ABI, functionName: 'tokenRewards', args: [getAddress(token)] });
  return { recipients: r.rewardRecipients, admins: r.rewardAdmins, bps: r.rewardBps.map(Number), poolKey: r.poolKey };
}
