// ─────────────────────────────────────────────────────────────────────────────────────────────
// TOLLY on Arc — the launch half, for the website. The wallet bot's tolly-launch.js is the source;
// this is the part of it a browser signing through MetaMask needs, and nothing else.
//
// ⭐ MEASURED, NOT ASSUMED — real launches on Arc mainnet, 2026-09-16, decoded from their receipts:
//    · THERE IS NO LAUNCH FEE. Two zero-dev-buy launches moved no USDC at all; a 100 USDC dev buy
//      moved exactly 100, creator -> pad -> pool. The approval is the dev buy, to the unit.
//    · A launch uses ~8.1-8.2M gas (8,080,869 / 8,083,150 / 8,217,846 with a dev buy). At launch-day
//      fees that is well over a dollar, and on Arc it comes out of the same USDC as the dev buy.
//    · imageURI is a plain string — live coins use both `ipfs://<cid>` and https URLs.
//
// ⭐ THE ADDRESS IS ASKED OF THE PAD, NOT RECOMPUTED. createToken returns it, so an eth_call answers it
//    exactly. TOLLY derives it with CREATE2 over their own compiler output and then WALKS the salt past
//    taken candidates — reproducing that in JS is how a confident wrong address happens.
// ─────────────────────────────────────────────────────────────────────────────────────────────
import { createWalletClient, custom, encodeFunctionData, decodeFunctionResult, getAddress, toHex, maxUint128, zeroAddress } from 'viem';
import { clientFor, chainOf } from '@/lib/bnbGame';

// Arc mainnet. Verified on chain 2026-09-13 (all carry code) and against this morning's launches.
export const TOLLY = {
  pad: getAddress('0xCAD7ee36Ac193BF2Eddb7B3E2736C5bdB8269C8B'),
  // ⚠️ USDC is Arc's NATIVE asset AND this ERC-20: one balance, 18dp as gas and 6dp here.
  usdc: getAddress('0x3600000000000000000000000000000000000000'),
  usdcDecimals: 6,
  // The anti-snipe cap: for antiSnipeSeconds after launch no wallet may hold more than 3% of supply.
  maxWalletPct: 3,
  // ⭐ WHERE A COIN'S FEES LIVE. The LP NFT is minted to the FeeLocker and stays there forever; fees sit in
  //    the position until locker.collect(tokenId) splits them. Both read off [test] dustpan's launch receipt.
  locker: getAddress('0xE20E4297759597Da75c8998EE76Ec900600aD920'),
  positionManager: getAddress('0x39654A85A4C05127f5Fd6ED22CAeC077A0fB1377'),
  // TOLLY's documented split of the USDC side of the 1% pool fee: 64% creator / 12 holder pot / 10 protocol /
  // 9 buy-and-burn TOLLY / 5 buy-and-burn the coin. Used for an ESTIMATE before collecting only — once
  // collected, the locker's own balance is the answer. Sell-side fees arrive in the coin and are burned.
  creatorShareBps: 6400,
};

export const PAD_ABI = [
  {
    type: 'function', name: 'createToken', stateMutability: 'nonpayable',
    inputs: [
      { name: 'name', type: 'string' },
      { name: 'symbol', type: 'string' },
      {
        name: 'meta', type: 'tuple',
        components: [
          { name: 'imageURI', type: 'string' },
          { name: 'website', type: 'string' },
          { name: 'twitter', type: 'string' },
          { name: 'telegram', type: 'string' },
        ],
      },
      { name: 'salt', type: 'bytes32' },
      { name: 'devBuyQuote', type: 'uint256' },
    ],
    outputs: [{ name: 'token', type: 'address' }],
  },
];

const ERC20_ABI = [
  { type: 'function', name: 'transfer', stateMutability: 'nonpayable',
    inputs: [{ name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'allowance', stateMutability: 'view',
    inputs: [{ type: 'address' }, { type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'approve', stateMutability: 'nonpayable',
    inputs: [{ name: 'spender', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [{ type: 'bool' }] },
];

const PAD_TOKENS_ABI = [
  { type: 'function', name: 'tokens', stateMutability: 'view', inputs: [{ name: 'token', type: 'address' }],
    outputs: [{ name: 'creator', type: 'address' }, { name: 'pool', type: 'address' }, { name: 'lpTokenId', type: 'uint256' }] },
];

// Only the four functions measured in use on this locker. Nothing guessed at is called.
const LOCKER_ABI = [
  { type: 'function', name: 'collect', stateMutability: 'nonpayable', inputs: [{ name: 'tokenId', type: 'uint256' }], outputs: [] },
  { type: 'function', name: 'claim', stateMutability: 'nonpayable', inputs: [{ name: 'asset', type: 'address' }], outputs: [] },
  { type: 'function', name: 'claimable', stateMutability: 'view', inputs: [{ type: 'address' }, { type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'payoutOf', stateMutability: 'view', inputs: [{ name: 'creator', type: 'address' }], outputs: [{ type: 'address' }] },
  // ⛔ ONE ARGUMENT, NO COIN: keyed on msg.sender, so it re-points EVERY coin this creator launched.
  { type: 'function', name: 'setPayout', stateMutability: 'nonpayable', inputs: [{ name: 'to', type: 'address' }], outputs: [] },
];

const NPM_ABI = [
  { type: 'function', name: 'positions', stateMutability: 'view', inputs: [{ type: 'uint256' }], outputs: [
    { name: 'nonce', type: 'uint96' }, { name: 'operator', type: 'address' }, { name: 'token0', type: 'address' },
    { name: 'token1', type: 'address' }, { name: 'fee', type: 'uint24' }, { name: 'tickLower', type: 'int24' },
    { name: 'tickUpper', type: 'int24' }, { name: 'liquidity', type: 'uint128' },
    { name: 'feeGrowthInside0LastX128', type: 'uint256' }, { name: 'feeGrowthInside1LastX128', type: 'uint256' },
    { name: 'tokensOwed0', type: 'uint128' }, { name: 'tokensOwed1', type: 'uint128' } ] },
  { type: 'function', name: 'collect', stateMutability: 'payable', inputs: [{ name: 'params', type: 'tuple', components: [
    { name: 'tokenId', type: 'uint256' }, { name: 'recipient', type: 'address' },
    { name: 'amount0Max', type: 'uint128' }, { name: 'amount1Max', type: 'uint128' } ] }],
    outputs: [{ name: 'amount0', type: 'uint256' }, { name: 'amount1', type: 'uint256' }] },
];

// Who "a stranger" is for a permissionless estimate. Never sent anything; only ever the `from` of an eth_call.
const STRANGER = getAddress('0x000000000000000000000000000000000000dEaD');

const TOKEN_ABI = [
  { type: 'function', name: 'antiSnipeDeadline', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
];

/**
 * The coin's page on TOLLY. ⚠️ Their search does not match addresses, so without this link a freshly
 * launched coin is hard to find at all. Lowercase: the form confirmed working on [test] dustpan.
 */
export const tollyTokenUrl = (token) => 'https://tollylabs.com/token/' + String(token).toLowerCase();

/**
 * Is this ONE link, and a real one? Coin metadata cannot be changed after launch, so a bad link here is
 * permanent. ⛔ Refuses a second scheme inside the value: the first website launch went out with two
 * x.com links glued together, because "starts with https:// and has no spaces" is true of both at once.
 */
export function oneLink(raw) {
  const v = String(raw || '').trim();
  if (!v) return true;
  if (v.length > 200) return false;
  if (/https?:\/\//i.test(v.slice(1))) return false;              // a second scheme anywhere after the start
  try {
    const u = new URL(v);
    return (u.protocol === 'https:' || u.protocol === 'http:') && /\.[a-z]{2,}$/i.test(u.hostname);
  } catch (_) {
    return false;
  }
}

/** A salt nobody else is using. The pad hashes it with msg.sender, so it only has to be unpredictable. */
export function randomSalt() {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return toHex(b);
}

export const metaTuple = (m = {}) => ({
  imageURI: m.imageURI || '',
  website: m.website || '',
  twitter: m.twitter || '',
  telegram: m.telegram || '',
});

/**
 * Whole USDC as a person types it -> 6dp base units, EXACTLY. null for anything that is not an amount.
 * ⛔ No Number() x 10**6: this is somebody's money, and the float path is where it goes subtly wrong.
 */
export function parseUsdc(text) {
  const s = String(text == null ? '' : text).trim().replace(/[, _]/g, '');
  if (s === '') return 0n;
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  if (frac.length > TOLLY.usdcDecimals) return null;
  return BigInt(whole) * 10n ** BigInt(TOLLY.usdcDecimals)
    + BigInt((frac + '0'.repeat(TOLLY.usdcDecimals)).slice(0, TOLLY.usdcDecimals) || '0');
}

/**
 * The address this launch will deploy at. An eth_call: free, and changes nothing.
 * ⚠️ With devBuyQuote = 0 ON PURPOSE — the address depends on (sender, salt, name, symbol) and not on the
 *    dev buy, and a zero dev buy needs no balance or allowance, so it answers for any wallet.
 * ⭐ NOR ON THE METADATA. Measured 2026-09-16: the same address with an empty website, a website containing
 *    that address, and a different image and twitter. That is what lets a launch link to its own coin page.
 */
export async function predictToken({ creator, name, symbol, meta, salt }) {
  const { data } = await clientFor('arc').call({
    account: getAddress(creator),
    to: TOLLY.pad,
    data: encodeFunctionData({ abi: PAD_ABI, functionName: 'createToken', args: [name, symbol, metaTuple(meta), salt, 0n] }),
  });
  return getAddress(decodeFunctionResult({ abi: PAD_ABI, functionName: 'createToken', data }));
}

export async function padAllowance(owner) {
  return BigInt(await clientFor('arc').readContract({
    address: TOLLY.usdc, abi: ERC20_ABI, functionName: 'allowance', args: [getAddress(owner), TOLLY.pad] }));
}

/** Simulate, sign, wait — the same shape as every other write on the EVM pages. */
async function send(provider, account, call) {
  if (!provider) throw new Error('Connect a wallet first.');
  const pub = clientFor('arc');
  const wallet = createWalletClient({ account, chain: chainOf('arc').viem, transport: custom(provider) });
  const { request, result } = await pub.simulateContract({ account, ...call });
  const hash = await wallet.writeContract(request);
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('The transaction reverted on chain after simulating clean.');
  return { hash, receipt, result };
}

/** The dev buy is pulled with transferFrom, so the pad needs an allowance for exactly that much first. */
export function approvePad(provider, account, amount) {
  return send(provider, account, {
    address: TOLLY.usdc, abi: ERC20_ABI, functionName: 'approve', args: [TOLLY.pad, BigInt(amount)] });
}

/**
 * Launch. Non-payable: on Arc the money moves as the ERC-20, never as value.
 * ⛔ THE SIMULATION'S ADDRESS MUST MATCH THE PREDICTION, checked BEFORE the wallet is asked to sign. If the
 *    pad's salt walk moved it — a taken candidate, a pool that appeared since — the page would announce
 *    an address that does not exist.
 */
export async function launchToken(provider, account, { name, symbol, meta, salt, devBuyQuote, expect }) {
  if (!provider) throw new Error('Connect a wallet first.');
  const pub = clientFor('arc');
  const call = {
    address: TOLLY.pad, abi: PAD_ABI, functionName: 'createToken',
    args: [name, symbol, metaTuple(meta), salt, BigInt(devBuyQuote || 0)],
  };
  const { request, result } = await pub.simulateContract({ account, ...call });
  if (expect && getAddress(result) !== getAddress(expect)) {
    throw new Error('The launch would deploy at a different address than predicted, so nothing was sent. Press launch again.');
  }
  const wallet = createWalletClient({ account, chain: chainOf('arc').viem, transport: custom(provider) });
  const hash = await wallet.writeContract(request);
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('The launch reverted on chain after simulating clean.');
  return { token: getAddress(result), hash, receipt };
}

const POOL_ABI = [
  { type: 'function', name: 'slot0', stateMutability: 'view', inputs: [], outputs: [
    { name: 'sqrtPriceX96', type: 'uint160' }, { name: 'tick', type: 'int24' }, { name: 'observationIndex', type: 'uint16' },
    { name: 'observationCardinality', type: 'uint16' }, { name: 'observationCardinalityNext', type: 'uint16' },
    { name: 'feeProtocol', type: 'uint8' }, { name: 'unlocked', type: 'bool' } ] },
  { type: 'function', name: 'token0', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
];

/**
 * How many of the coin `amount6` USDC buys at the pool's current price, net of TOLLY's 1% tier.
 * ⭐ THE LAUNCH'S MIN BET: 0.27 USDC worth at the launch price, as /launch/bnb prices its floor at launch.
 * ⚠️ A SPOT price (Arc has no V3 quoter): an upper bound on what a buy of that size would get, which only
 *    makes the minimum bet slightly larger in USDC terms — the safe direction for a floor.
 */
export async function quoteCoinForUsdc(token, amount6) {
  const pub = clientFor('arc');
  const [, pool] = await pub.readContract({ address: TOLLY.pad, abi: PAD_TOKENS_ABI, functionName: 'tokens', args: [getAddress(token)] });
  if (getAddress(pool) === zeroAddress) return 0n;
  const [slot0, token0] = await Promise.all([
    pub.readContract({ address: getAddress(pool), abi: POOL_ABI, functionName: 'slot0' }),
    pub.readContract({ address: getAddress(pool), abi: POOL_ABI, functionName: 'token0' }),
  ]);
  const sqrt = BigInt(slot0[0]);
  if (sqrt <= 0n) return 0n;
  const Q192 = 2n ** 192n;
  const net = (BigInt(amount6) * 990000n) / 1000000n;          // the 1% tier is 10000 in Uniswap units
  return getAddress(token0) === TOLLY.usdc ? (net * sqrt * sqrt) / Q192 : (net * Q192) / (sqrt * sqrt);
}

/** When the anti-snipe cap lifts, read from the TOKEN — the pad's window is an immutable per deployment. */
export async function antiSnipeDeadline(token) {
  return Number(await clientFor('arc').readContract({
    address: getAddress(token), abi: TOKEN_ABI, functionName: 'antiSnipeDeadline' }));
}

/**
 * A coin's fee position, read without changing anything.
 *
 * ⭐ UNCOLLECTED FEES ARE EXACT, not estimated: a static NonfungiblePositionManager.collect FROM THE OWNER (the
 *    locker) runs the real fee accounting and returns what a real collect would move. On [test] dustpan that
 *    was 0.164999 USDC against 16.5 USDC bought — 1%, to the unit.
 * ⚠️ `claimableUsdc` is shown, never trusted to gate anything: see canClaim.
 * @returns null when the address is not a TOLLY coin.
 */
export async function coinFees(token, viewer) {
  const pub = clientFor('arc');
  const t = getAddress(token);
  const [creator, pool, lpTokenId] = await pub.readContract({
    address: TOLLY.pad, abi: PAD_TOKENS_ABI, functionName: 'tokens', args: [t] });
  if (getAddress(creator) === zeroAddress) return null;
  const pos = await pub.readContract({
    address: TOLLY.positionManager, abi: NPM_ABI, functionName: 'positions', args: [lpTokenId] });
  const usdcIs0 = getAddress(pos[2]) === TOLLY.usdc;
  const { result } = await pub.simulateContract({
    account: TOLLY.locker, address: TOLLY.positionManager, abi: NPM_ABI, functionName: 'collect',
    args: [{ tokenId: lpTokenId, recipient: TOLLY.locker, amount0Max: maxUint128, amount1Max: maxUint128 }] });
  const uncollectedUsdc = BigInt(usdcIs0 ? result[0] : result[1]);
  const uncollectedCoin = BigInt(usdcIs0 ? result[1] : result[0]);
  const [payout, claimableUsdc] = await Promise.all([
    pub.readContract({ address: TOLLY.locker, abi: LOCKER_ABI, functionName: 'payoutOf', args: [getAddress(creator)] })
      .catch(() => zeroAddress),
    viewer
      ? pub.readContract({ address: TOLLY.locker, abi: LOCKER_ABI, functionName: 'claimable', args: [getAddress(viewer), TOLLY.usdc] })
          .then(BigInt).catch(() => null)
      : Promise.resolve(null),
  ]);
  return {
    creator: getAddress(creator), pool: getAddress(pool), lpTokenId: BigInt(lpTokenId),
    uncollectedUsdc, uncollectedCoin,
    creatorShareEstimate: (uncollectedUsdc * BigInt(TOLLY.creatorShareBps)) / 10000n,
    payout: getAddress(payout),
    claimableUsdc,
  };
}

/** Gas for a collect, estimated as a stranger — it is permissionless, so who asks does not change it. */
export async function collectGas(lpTokenId) {
  return BigInt(await clientFor('arc').estimateContractGas({
    account: STRANGER, address: TOLLY.locker, abi: LOCKER_ABI, functionName: 'collect', args: [BigInt(lpTokenId)] }));
}

/**
 * ⛔ CAN THIS WALLET CLAIM RIGHT NOW — answered by simulating the claim, not by the claimable() view, whose
 *    argument order could not be confirmed while there was nothing to claim. Returns the gas when it can.
 */
export async function canClaim(account) {
  if (!account) return null;
  try {
    const pub = clientFor('arc');
    const call = { account: getAddress(account), address: TOLLY.locker, abi: LOCKER_ABI, functionName: 'claim', args: [TOLLY.usdc] };
    await pub.simulateContract(call);
    return BigInt(await pub.estimateContractGas(call));
  } catch (_) {
    return null;
  }
}

/** Permissionless: splits the position's fees; the creator's share lands in their claimable balance. */
export function collectFees(provider, account, lpTokenId) {
  return send(provider, account, {
    address: TOLLY.locker, abi: LOCKER_ABI, functionName: 'collect', args: [BigInt(lpTokenId)] });
}

/** From the creator: pays out their USDC balance on the locker. */
export function claimFees(provider, account) {
  return send(provider, account, {
    address: TOLLY.locker, abi: LOCKER_ABI, functionName: 'claim', args: [TOLLY.usdc] });
}

/** Where this creator's TOLLY fees are pushed on collect, or the zero address if they are claimed instead. */
export async function payoutOfCreator(creator) {
  return getAddress(await clientFor('arc').readContract({
    address: TOLLY.locker, abi: LOCKER_ABI, functionName: 'payoutOf', args: [getAddress(creator)] }));
}

/**
 * ⛔ POINT THIS CREATOR'S FEES AT THEIR ROUTER — for every coin they launched, not just this one. TOLLY
 *    keys the payout on the sender and nothing else. The router attributes each collect to its coin and
 *    sends anything it did not launch back to the creator.
 */
export function setPayout(provider, account, to) {
  return send(provider, account, {
    address: TOLLY.locker, abi: LOCKER_ABI, functionName: 'setPayout', args: [getAddress(to)] });
}

/** USDC through its ERC-20 view (6dp) — the same money as Arc's native balance. */
export function sendUsdc(provider, account, to, amount6) {
  return send(provider, account, {
    address: TOLLY.usdc, abi: ERC20_ABI, functionName: 'transfer', args: [getAddress(to), BigInt(amount6)] });
}
