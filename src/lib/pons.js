// ─────────────────────────────────────────────────────────────────────────────────────────────
// pons on Robinhood Chain — the launch half, for the website. The coin only (stage 1, "the naked launch"): no game
// is attached here yet, as with TOLLY on Arc before its game was.
//
// ⭐ BUILT FROM REAL LAUNCHES, decoded on Robinhood mainnet 2026-09-25, not from the docs alone:
//    · ONE PAYABLE CALL. The Launch and Buy router takes the launch fee and the dev buy together as value and buys
//      in the same transaction, for a recipient the snipe tax exempts. No approval: the quote is native ETH.
//    · THE ABI WAS PROVED BYTE FOR BYTE: launchAndBuy's selector 0xf85f8e41 matches only with creatorTaxBps a
//      uint16, and six real launches decode cleanly against it.
//    · expectedEconomics PINS THE CURVE: every ETH launch sends the same value, and it is exactly what the factory's
//      previewLaunchEconomics(0, ETH) returns. It is READ, never written down, so a changed config refuses the
//      launch instead of launching on terms nobody checked.
//    · The docs say public launches are whitelisted and the snipe window is 5 s; the chain says anyone may launch
//      (canLaunch) and the window is 3 s (snipeTaxSeconds). The chain wins.
//    · A launch uses 3.67-4.09M gas (six real ones, no L1 data fee on any of them). Robinhood's L1 fee comes and
//      goes and once cost our own contract deploy 2M gas, so the limit is set with room (GAS_HEADROOM).
//
// ⭐ OPERATOR'S TERMS, 2026-09-25: creator tax FIXED at 1% (no field), buyback OFF, and the creator's fees go to
//    the wallet that launches (pons holds them in its Fee Escrow until claimed on pons).
// ⚠️ pons asks integrators to write its name in lowercase and to link back to its app; the page does both.
// ─────────────────────────────────────────────────────────────────────────────────────────────
import { createWalletClient, custom, getAddress, toHex } from 'viem';
import { clientFor, chainOf } from '@/lib/bnbGame';

const CHAIN = 'robinhood';
const ZERO = '0x0000000000000000000000000000000000000000';

// Verified on chain 2026-09-25 (all carry code; the router is what real launches are sent to).
export const PONS = {
  factory: getAddress('0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e'),
  router: getAddress('0xe33E9E479dF8802cb0866d5d05258bEc4cF62948'),
  feeEscrow: getAddress('0xd3AFEB2a57f70eF218Aa82451c51B2fb0416Ac9e'),
  // The only launch config there is: 1B supply, 1% curve fee, 1.68 ETH phantom, graduates at 4.2 ETH.
  configId: 0n,
  pairToken: ZERO,              // native ETH
  creatorTaxBps: 100,           // the operator's fixed 1%
  buybackEnabled: false,
};

/** The coin's page on pons, which the integrator terms ask us to link. */
export const ponsTokenUrl = (token) => 'https://www.ponsfamily.com/launchpad/' + String(token).toLowerCase();

const TOKEN_PARAMS = {
  name: 'params', type: 'tuple',
  components: [
    { name: 'name', type: 'string' },
    { name: 'symbol', type: 'string' },
    { name: 'logo', type: 'string' },
    { name: 'description', type: 'string' },
    { name: 'socials', type: 'tuple', components: [
      { name: 'twitter', type: 'string' },
      { name: 'telegram', type: 'string' },
      { name: 'discord', type: 'string' },
      { name: 'website', type: 'string' },
      { name: 'farcaster', type: 'string' },
    ] },
    { name: 'creatorFeeRecipient', type: 'address' },
    { name: 'creatorTaxBps', type: 'uint16' },
    { name: 'buybackEnabled', type: 'bool' },
    { name: 'expectedEconomics', type: 'bytes32' },
    { name: 'salt', type: 'bytes32' },
  ],
};

export const ROUTER_ABI = [{
  type: 'function', name: 'launchAndBuy', stateMutability: 'payable',
  inputs: [
    TOKEN_PARAMS,
    { name: 'launchConfigId', type: 'uint256' },
    { name: 'pairToken', type: 'address' },
    { name: 'quoteIn', type: 'uint256' },
    { name: 'minTokensOut', type: 'uint256' },
    { name: 'recipient', type: 'address' },
    { name: 'snipeTaxExemptions', type: 'address[]' },
  ],
  outputs: [{ name: 'token', type: 'address' }, { name: 'curve', type: 'address' }, { name: 'tokensOut', type: 'uint256' }],
}];

const FACTORY_ABI = [
  // A launch with no dev buy (the router refuses one): selector 0xf35abbcf, decoded from real launches.
  { type: 'function', name: 'launchToken', stateMutability: 'payable',
    inputs: [TOKEN_PARAMS, { name: 'launchConfigId', type: 'uint256' }, { name: 'pairToken', type: 'address' }],
    outputs: [{ name: 'token', type: 'address' }, { name: 'curve', type: 'address' }] },
  { type: 'function', name: 'launchFee', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'previewLaunchEconomics', stateMutability: 'view',
    inputs: [{ type: 'uint256' }, { type: 'address' }], outputs: [{ type: 'bytes32' }] },
  { type: 'function', name: 'getLaunchConfig', stateMutability: 'view', inputs: [{ type: 'uint256' }],
    outputs: [{ type: 'tuple', components: [
      { name: 'supply', type: 'uint256' }, { name: 'curveFeeBps', type: 'uint256' }, { name: 'phantomQuote', type: 'uint256' },
      { name: 'graduationThreshold', type: 'uint256' }, { name: 'poolFee', type: 'uint24' }, { name: 'tickSpacing', type: 'int24' },
      { name: 'enabled', type: 'bool' },
    ] }] },
  { type: 'function', name: 'getLaunchedToken', stateMutability: 'view', inputs: [{ type: 'address' }],
    outputs: [{ type: 'tuple', components: [
      { name: 'token', type: 'address' }, { name: 'curve', type: 'address' }, { name: 'deployer', type: 'address' },
      { name: 'creatorFeeRecipient', type: 'address' }, { name: 'pairToken', type: 'address' },
      { name: 'graduationThreshold', type: 'uint256' }, { name: 'poolFee', type: 'uint24' }, { name: 'tickSpacing', type: 'int24' },
      { name: 'creatorTaxBps', type: 'uint16' }, { name: 'buybackEnabled', type: 'bool' }, { name: 'phase', type: 'uint8' },
      { name: 'sweptQuote', type: 'uint256' }, { name: 'sweptTokens', type: 'uint256' }, { name: 'sweptAt', type: 'uint256' },
      { name: 'exists', type: 'bool' },
    ] }] },
];

/** Gas limit = estimate x 1.4: room for Robinhood's L1 data fee, which only uses what it needs. */
const GAS_HEADROOM_BPS = 14000n;

/** A salt nobody else is using: the coin's CREATE2 address depends on it. */
export function randomSalt() {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return toHex(b);
}

/**
 * ETH as a person types it -> wei, EXACTLY. null for anything that is not an amount.
 * ⛔ No Number() x 1e18: this is somebody's money, and the float path is where it goes subtly wrong.
 */
export function parseEth(text) {
  const s = String(text == null ? '' : text).trim().replace(/[, _]/g, '');
  if (s === '') return 0n;
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  if (frac.length > 18) return null;
  return BigInt(whole) * 10n ** 18n + BigInt((frac + '0'.repeat(18)).slice(0, 18) || '0');
}

/** What a launch costs and on which terms, from the factory itself. */
export async function launchTerms() {
  const pub = clientFor(CHAIN);
  const [fee, economics, config] = await Promise.all([
    pub.readContract({ address: PONS.factory, abi: FACTORY_ABI, functionName: 'launchFee' }),
    pub.readContract({ address: PONS.factory, abi: FACTORY_ABI, functionName: 'previewLaunchEconomics', args: [PONS.configId, PONS.pairToken] }),
    pub.readContract({ address: PONS.factory, abi: FACTORY_ABI, functionName: 'getLaunchConfig', args: [PONS.configId] }),
  ]);
  return { fee: BigInt(fee), economics, config };
}

/**
 * Tokens a dev buy gets on a brand-new curve: the curve's own maths (fee and creator tax off the input, then
 * constant product against the phantom reserve), for the preview only. The launch itself uses the router's answer.
 */
export function devBuyTokens(devBuyWei, config) {
  const d = BigInt(devBuyWei || 0n);
  if (d <= 0n || !config) return 0n;
  const fee = (d * BigInt(config.curveFeeBps)) / 10000n;
  const tax = (d * BigInt(PONS.creatorTaxBps)) / 10000n;
  const net = d - fee - tax;
  return (BigInt(config.supply) * net) / (BigInt(config.phantomQuote) + net);
}

export function tokenParams({ name, symbol, logo, description, socials, creator, feeRecipient, economics, salt }) {
  return {
    name, symbol, logo, description: description || '',
    socials: {
      twitter: (socials && socials.twitter) || '',
      telegram: (socials && socials.telegram) || '',
      discord: '',
      website: (socials && socials.website) || '',
      farcaster: '',
    },
    // The launching wallet, or for a launch with a game the coin's own bot (/launchpad/robinhood prepare mints it).
    creatorFeeRecipient: getAddress(feeRecipient || creator),
    creatorTaxBps: PONS.creatorTaxBps,
    buybackEnabled: PONS.buybackEnabled,
    expectedEconomics: economics,
    salt,
  };
}

/**
 * One link, or nothing — the same rule as /launch/arc (lib/tolly.js oneLink, d7d9278): a pasted string holding two
 * links glued together is refused, because a coin's links are written into it permanently.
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

/**
 * Launch the coin, in one transaction.
 * ⭐ TWO DOORS, BECAUSE THE ROUTER REFUSES AN EMPTY BUY: launchAndBuy with no dev buy reverts ZeroAmount()
 *    (measured 2026-09-25), so a launch without one goes through the factory's own launchToken, value = the fee.
 * ⛔ SIMULATED BEFORE THE WALLET IS ASKED: once to learn the coin's address and exactly what the dev buy gets, and
 *    with a dev buy once more with 99% of that as the minimum (the curve is born in this transaction, so nothing can
 *    trade ahead of it; the 1% only absorbs rounding). A launch that would revert costs nothing and says why.
 * ⚠️ THE ADDRESS DEPENDS ON THE METADATA AND THE SALT (measured: the same salt with a different website gives a
 *    different coin), so `salt` comes from the launch record (/launchpad/robinhood/prepare) and the params are
 *    exactly the record's.
 * ⛔ AND CHECKED AFTER: the factory must know the coin, with this wallet as its creator fee recipient.
 */
export async function launchCoin(provider, account, { name, symbol, logo, description, socials, devBuyWei, terms, salt, feeRecipient, onPredicted, onSent }) {
  if (!provider) throw new Error('Connect a wallet first.');
  const pub = clientFor(CHAIN);
  const t = terms || await launchTerms();
  const devBuy = BigInt(devBuyWei || 0n);
  const params = tokenParams({ name, symbol, logo, description, socials, creator: account, feeRecipient, economics: t.economics, salt: salt || randomSalt() });
  const call = devBuy > 0n
    ? (minOut) => ({
      address: PONS.router, abi: ROUTER_ABI, functionName: 'launchAndBuy', account,
      args: [params, PONS.configId, PONS.pairToken, devBuy, minOut, getAddress(account), []],
      value: t.fee + devBuy,
    })
    : () => ({
      address: PONS.factory, abi: FACTORY_ABI, functionName: 'launchToken', account,
      args: [params, PONS.configId, PONS.pairToken],
      value: t.fee,
    });
  const first = await pub.simulateContract(call(0n));
  const [token, curve] = first.result;
  const tokensOut = devBuy > 0n ? BigInt(first.result[2]) : 0n;
  if (onPredicted) onPredicted(getAddress(token));
  const minOut = devBuy > 0n ? (tokensOut * 99n) / 100n : 0n;
  const { request, result } = devBuy > 0n ? await pub.simulateContract(call(minOut)) : first;
  if (getAddress(result[0]) !== getAddress(token)) {
    throw new Error('The launch would deploy at a different address than the first check said, so nothing was sent. Press launch again.');
  }
  const est = await pub.estimateContractGas(call(minOut));
  const wallet = createWalletClient({ account, chain: chainOf(CHAIN).viem, transport: custom(provider) });
  const hash = await wallet.writeContract({ ...request, gas: (est * GAS_HEADROOM_BPS) / 10000n });
  // ⭐ The hash, the moment the wallet returns it: a page closed before the receipt can still be recovered.
  if (onSent) { try { await onSent(hash); } catch (_) { /* recovery aid only */ } }
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('The launch reverted on chain after simulating clean.');
  const rec = await launchedToken(token).catch(() => null);
  const known = !!(rec && rec.exists && getAddress(rec.creatorFeeRecipient) === getAddress(feeRecipient || account));
  return { token: getAddress(token), curve: getAddress(curve), tokensOut, hash, receipt, known, gasUsed: receipt.gasUsed };
}

/** pons' own record of a coin: its curve, creator fee recipient, creator tax, phase. */
export async function launchedToken(token) {
  return clientFor(CHAIN).readContract({ address: PONS.factory, abi: FACTORY_ABI, functionName: 'getLaunchedToken', args: [getAddress(token)] });
}

const TOKEN_INFO_ABI = [{
  type: 'function', name: 'getTokenInfo', stateMutability: 'view', inputs: [],
  outputs: [{ name: 'deployer', type: 'address' }, { name: 'logo', type: 'string' }, { name: 'description', type: 'string' },
    { name: 'socials', type: 'tuple', components: [
      { name: 'twitter', type: 'string' }, { name: 'telegram', type: 'string' }, { name: 'discord', type: 'string' },
      { name: 'website', type: 'string' }, { name: 'farcaster', type: 'string' },
    ] }],
}];

/** What the creator wrote into a pons coin at launch (logo, description, links), from the coin itself. */
export async function coinInfo(token) {
  const [deployer, logo, description, socials] = await clientFor(CHAIN).readContract({
    address: getAddress(token), abi: TOKEN_INFO_ABI, functionName: 'getTokenInfo' });
  return { deployer, logo, description, socials };
}

// ── creator fees ─────────────────────────────────────────────────────────────────────────────────────────────
// ⭐ MEASURED ON A LIVE CURVE, 2026-09-25: a trade's fees stay ON THE CURVE until pons sweeps them into its Fee Escrow.
//    sweepFees() is restricted to pons' own feeSweepOperator (read from the meme hook; any other caller reverts
//    0x8d42130c), so a creator never sweeps: pons does, and the creator claims from the escrow. Of the 1% trading fee
//    pons keeps protocolFeeShareBps (3000 = 30%), so the creator's share is 70%; the creator tax is all theirs.
const CURVE_FEE_ABI = [
  { type: 'function', name: 'creatorTaxBalance', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'protocolFeeShareBps', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
];

/** A curve's creator tax not yet swept, and pons' cut of the trading fee (bps). */
export async function curveFees(curve) {
  const pub = clientFor(CHAIN);
  const [taxWaiting, protocolShareBps] = await Promise.all([
    pub.readContract({ address: getAddress(curve), abi: CURVE_FEE_ABI, functionName: 'creatorTaxBalance' }),
    pub.readContract({ address: getAddress(curve), abi: CURVE_FEE_ABI, functionName: 'protocolFeeShareBps' }),
  ]);
  return { taxWaiting: BigInt(taxWaiting), protocolShareBps: Number(protocolShareBps) };
}

// ── pons holds swept fees in its Fee Escrow, per RECIPIENT, until that recipient claims ─────────────────────────
const ESCROW_ABI = [
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'claim', stateMutability: 'nonpayable', inputs: [], outputs: [{ type: 'uint256' }] },
];

/** ETH waiting in pons' Fee Escrow for this address, across every coin it is the creator fee recipient of. */
export async function escrowBalance(address) {
  return BigInt(await clientFor(CHAIN).readContract({ address: PONS.feeEscrow, abi: ESCROW_ABI, functionName: 'balanceOf', args: [getAddress(address)] }));
}

/** Claim it: simulated first, then signed. Returns the amount the escrow paid. */
export async function claimEscrow(provider, account) {
  if (!provider) throw new Error('Connect a wallet first.');
  const pub = clientFor(CHAIN);
  const { request, result } = await pub.simulateContract({ address: PONS.feeEscrow, abi: ESCROW_ABI, functionName: 'claim', account });
  const wallet = createWalletClient({ account, chain: chainOf(CHAIN).viem, transport: custom(provider) });
  const hash = await wallet.writeContract(request);
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('The claim reverted on chain after simulating clean.');
  return { hash, amount: BigInt(result) };
}

// ── stage 2: the game on the coin ────────────────────────────────────────────────────────────────────────────────
const CURVE_PRICE_ABI = [
  { type: 'function', name: 'getReserves', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }, { type: 'uint256' }] },
  { type: 'function', name: 'feeBps', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'creatorTaxBps', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
];

/**
 * How many of the coin `wei` of ETH buys at the curve's current price, net of the curve's fee and creator tax.
 * ⭐ THE LAUNCH'S MIN BET: the contract's MIN_BET_NATIVE (0.00024 ETH) worth at the launch price, as /launch/arc prices
 *    0.27 USDC at the pool's (lib/tolly.js quoteCoinForUsdc). The contract cannot price a pons curve coin, so the page
 *    does. A SPOT price, net of the curve's cuts: an upper bound on what a buy of that size gets, which only makes the
 *    minimum slightly larger in ETH terms — the safe direction for a floor.
 * 0n when the coin is not on a pons curve (graduated, or not pons).
 */
export async function quoteCoinForEth(token, wei) {
  const rec = await launchedToken(token).catch(() => null);
  if (!rec || !rec.exists || Number(rec.phase) !== 0) return 0n;
  const pub = clientFor(CHAIN);
  const c = { address: getAddress(rec.curve), abi: CURVE_PRICE_ABI };
  const [[qR, tR], feeBps, taxBps] = await Promise.all([
    pub.readContract({ ...c, functionName: 'getReserves' }),
    pub.readContract({ ...c, functionName: 'feeBps' }),
    pub.readContract({ ...c, functionName: 'creatorTaxBps' }),
  ]);
  if (BigInt(qR) <= 0n) return 0n;
  const net = (BigInt(wei) * (10000n - BigInt(feeBps) - BigInt(taxBps))) / 10000n;
  return (net * BigInt(tR)) / BigInt(qR);
}

/** Plain ETH to an address (the coin's bot: its seed and fuel). Estimated, not a flat 21,000: Robinhood is Arbitrum gas. */
export async function sendEth(provider, account, to, wei) {
  if (!provider) throw new Error('Connect a wallet first.');
  const pub = clientFor(CHAIN);
  const wallet = createWalletClient({ account, chain: chainOf(CHAIN).viem, transport: custom(provider) });
  const hash = await wallet.sendTransaction({ to: getAddress(to), value: BigInt(wei) });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('The transfer reverted on chain.');
  return { hash, receipt };
}
