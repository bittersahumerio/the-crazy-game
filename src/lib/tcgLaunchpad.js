// ─────────────────────────────────────────────────────────────────────────────────────────────
// TcgLaunchpad — TCG's own bonding-curve launchpad on Arbitrum One (contracts/TcgLaunchpad.sol, 2026-11-26), the
// website's side. Arbitrum One has no live launchpad to integrate (Clanker's site dropped it, Printr shut down), so its
// coins launch here: create + the creator's first buy in ONE transaction, then anyone buys and sells on the curve.
//
// ⭐ THE CURVE IS THE MARKET (no graduation in v1): every price here comes from the launchpad's own quoteBuy/quoteSell,
//    which are exact (the fork test checks a trade against its quote). Fees are in ETH: 1% to the coin's fee recipient
//    (its creator, or its game bot), 0.5% to the treasury; they accrue and are claimed with claimFees.
// ⛔ A PER-COIN CAP: a curve holds at most ETH_CAP of real ETH; a buy past it is refused (quoteBuy says so first).
// ─────────────────────────────────────────────────────────────────────────────────────────────
import { createWalletClient, custom, getAddress, decodeEventLog, formatUnits } from 'viem';
import { clientFor, chainOf } from '@/lib/bnbGame';
import LP_ABI from '@/lib/tcgLaunchpadAbi.json';
import TOKEN_ABI from '@/lib/tcgTokenAbi.json';

const CHAIN = 'arbitrum';
/**
 * The launchpad: deployer nonce 11 (2026-11-26), the one with setFeeRecipient, so a coin's game bot can hand the coin's
 * fees to its launcher when the game is over (operator's choice, as on Base).
 * ⚠️ The FIRST launchpad (nonce 10, 0xb9Ea…2BC9) has no such function and holds only the operator's stage-1 test coin
 *    NEWPAD; this site no longer trades it (its page falls back to an ordinary coin's).
 */
export const LAUNCHPAD = getAddress(process.env.NEXT_PUBLIC_ARBITRUM_LAUNCHPAD || '0x86C1c691Aeb35aE338769578B7E177Df94b4DA29');
export const SUPPLY = 1_000_000_000n * 10n ** 18n;
/** The default slippage limit on a trade: 3%. The curve moves only when someone else trades in between. */
export const DEFAULT_SLIPPAGE_BPS = 300n;

const pub = () => clientFor(CHAIN);
const read = (functionName, args = []) => pub().readContract({ address: LAUNCHPAD, abi: LP_ABI, functionName, args });
const less = (x, bps) => (BigInt(x) * (10_000n - BigInt(bps))) / 10_000n;

/** The launchpad's fixed terms, read off the contract (never repeated here). */
export async function terms() {
  const [vEth, vTok, cap, cFee, pFee, treasury] = await Promise.all(
    ['VIRTUAL_ETH', 'VIRTUAL_TOKENS', 'ETH_CAP', 'CREATOR_FEE_BPS', 'PLATFORM_FEE_BPS', 'TREASURY'].map((f) => read(f)));
  return { vEth, vTok, cap, creatorFeeBps: Number(cFee), platformFeeBps: Number(pFee), treasury };
}

/** A coin's curve, or null for a coin this launchpad did not create. */
export async function curveOf(token) {
  const c = await read('curveOf', [getAddress(token)]);
  if (!c || BigInt(c.vToken) === 0n) return null;
  return c;
}
export const isOurs = async (token) => !!(await curveOf(token).catch(() => null));

/** Coins `wei` of ETH buys now (after fees), and whether the cap/supply would allow it. */
export async function quoteBuy(token, wei) {
  const [tokensOut, creatorFee, platformFee, allowed] = await read('quoteBuy', [getAddress(token), BigInt(wei)]);
  return { tokensOut: BigInt(tokensOut), creatorFee: BigInt(creatorFee), platformFee: BigInt(platformFee), allowed };
}
/** ETH that selling `amount` pays now (after fees). */
export async function quoteSell(token, amount) {
  const [ethOut, creatorFee, platformFee] = await read('quoteSell', [getAddress(token), BigInt(amount)]);
  return { ethOut: BigInt(ethOut), creatorFee: BigInt(creatorFee), platformFee: BigInt(platformFee) };
}
/** Coins worth `wei` of ETH at the curve's price, for pricing a game's minimum bet (0n when it cannot be read). */
export async function quoteCoinForEth(token, wei) {
  try { return (await quoteBuy(token, wei)).tokensOut; } catch (_) { return 0n; }
}
export const capLeft = (token) => read('capLeft', [getAddress(token)]).then(BigInt);

const FLOOR_ABI = ['MIN_BET_NATIVE', 'MIN_BET_NATIVE_INSANITY', 'INSANITY_MIN_POOL_NATIVE'].map((name) => (
  { type: 'function', name, stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] }));
/**
 * ⭐ A LAUNCHPAD COIN'S FLOORS, for the create form (CreateGame pricedFloor's shape: whole-coin strings). The game
 *    contract cannot price a curve coin, so it enforces none: ours are the contract's own ETH floors (MIN_BET_NATIVE,
 *    the Insanity ones) converted at the curve's own quote — what that much ETH buys now, after the curve's fees. null
 *    for a coin that is not on the launchpad, or a curve that cannot be read.
 */
export async function curveFloor(token) {
  const game = chainOf(CHAIN).game;
  if (!game || !(await curveOf(token).catch(() => null))) return null;
  const one = (functionName) => pub().readContract({ address: game, abi: FLOOR_ABI, functionName }).then(BigInt).catch(() => 0n);
  const [mn, mi, mp] = await Promise.all([one('MIN_BET_NATIVE'), one('MIN_BET_NATIVE_INSANITY'), one('INSANITY_MIN_POOL_NATIVE')]);
  const [n, i, p] = await Promise.all([mn, mi, mp].map((w) => (w > 0n ? quoteCoinForEth(token, w) : 0n)));
  const s = (x) => (x > 0n ? formatUnits(x, 18) : null);
  return n > 0n ? { normal: s(n), insanity: s(i), insanityPool: s(p) } : null;
}
export const feesOwed = (who) => read('feesOwed', [getAddress(who)]).then(BigInt);

/** What the creator wrote into the coin (picture, description, links), from the coin itself. */
export async function coinInfo(token) {
  const t = getAddress(token);
  const [image, metadata, creator] = await Promise.all(['image', 'metadata', 'creator'].map((functionName) =>
    pub().readContract({ address: t, abi: TOKEN_ABI, functionName })));
  let meta = {};
  try { meta = JSON.parse(metadata || '{}'); } catch (_) { /* free text */ }
  const urls = Array.isArray(meta.socialMediaUrls) ? meta.socialMediaUrls : [];
  const pick = (p) => (urls.find((u) => u && String(u.platform).toLowerCase() === p) || {}).url || '';
  return {
    creator, image, description: typeof meta.description === 'string' ? meta.description : '',
    socials: { website: pick('website'), twitter: pick('x') || pick('twitter'), telegram: pick('telegram') },
  };
}

async function send(provider, account, call) {
  if (!provider) throw new Error('Connect a wallet first.');
  const { request, result } = await pub().simulateContract({ ...call, account });
  const wallet = createWalletClient({ account, chain: chainOf(CHAIN).viem, transport: custom(provider) });
  const hash = await wallet.writeContract(request);
  const receipt = await pub().waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('The transaction reverted on chain after simulating clean.');
  return { hash, receipt, result };
}

/**
 * Launch a coin: create + the creator's first buy, in ONE transaction. Simulated first, which names the coin before the
 * wallet is asked. `feeRecipient` = the coin's game bot (stage 2) or the creator (a coin alone).
 * ⛔ CHECKED AFTER: the coin is read off the launchpad's own Created event, and must match the simulation.
 */
export async function launchOnCurve(provider, account, {
  name, symbol, image, metadata, feeRecipient, devBuyWei, slippageBps = DEFAULT_SLIPPAGE_BPS, onPredicted, onSent,
}) {
  if (!provider) throw new Error('Connect a wallet first.');
  const devBuy = BigInt(devBuyWei || 0n);
  const recipient = feeRecipient ? getAddress(feeRecipient) : getAddress(account);
  // A fresh curve's quote, for the slippage floor: simulate once with no floor to learn the coins out.
  const base = { address: LAUNCHPAD, abi: LP_ABI, functionName: 'create', value: devBuy, account };
  const probe = await pub().simulateContract({ ...base, args: [name, symbol, image || '', metadata || '', recipient, 0n] });
  const [predicted, expectedOut] = probe.result;
  if (onPredicted) onPredicted(getAddress(predicted));
  const call = { ...base, args: [name, symbol, image || '', metadata || '', recipient, less(expectedOut, slippageBps)] };
  const { request } = await pub().simulateContract(call);
  const wallet = createWalletClient({ account, chain: chainOf(CHAIN).viem, transport: custom(provider) });
  const hash = await wallet.writeContract(request);
  if (onSent) { try { await onSent(hash); } catch (_) { /* recovery aid only */ } }
  const receipt = await pub().waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('The launch reverted on chain after simulating clean.');
  let token = null;
  let tokensOut = 0n;
  for (const l of receipt.logs) {
    if (getAddress(l.address) !== LAUNCHPAD) continue;
    try {
      const ev = decodeEventLog({ abi: LP_ABI, data: l.data, topics: l.topics });
      if (ev.eventName === 'Created') token = getAddress(ev.args.token);
      if (ev.eventName === 'Trade' && ev.args.isBuy) tokensOut += BigInt(ev.args.tokenAmount);
    } catch (_) { /* FeesClaimed */ }
  }
  if (!token) throw new Error('The launch went through, but the launchpad announced no coin. Check it on the explorer before relying on it.');
  return { token, tokensOut, hash, receipt, known: token === getAddress(predicted), gasUsed: receipt.gasUsed };
}

/** Buy `token` with `wei` of ETH, refusing more than `slippageBps` worse than the quote. */
export async function buyCoin(provider, account, token, wei, slippageBps = DEFAULT_SLIPPAGE_BPS) {
  const q = await quoteBuy(token, wei);
  if (!q.allowed) throw new Error('This buy would pass the coin’s cap, or buys nothing. Try a smaller amount.');
  return send(provider, account, {
    address: LAUNCHPAD, abi: LP_ABI, functionName: 'buy', args: [getAddress(token), less(q.tokensOut, slippageBps)], value: BigInt(wei),
  });
}

/** Sell `amount` of `token` back to the curve (no approval needed), refusing more than `slippageBps` worse than the quote. */
export async function sellCoin(provider, account, token, amount, slippageBps = DEFAULT_SLIPPAGE_BPS) {
  const q = await quoteSell(token, amount);
  return send(provider, account, {
    address: LAUNCHPAD, abi: LP_ABI, functionName: 'sell', args: [getAddress(token), BigInt(amount), less(q.ethOut, slippageBps)],
  });
}

/** Pay `recipient` its accrued fees (anyone may send it; the ETH goes only to the recipient). */
export const claimFees = (provider, account, recipient) =>
  send(provider, account, { address: LAUNCHPAD, abi: LP_ABI, functionName: 'claimFees', args: [getAddress(recipient)] });

/** The coin's chart: DexScreener does not list a curve, so it is the coin's own page on Arbiscan. */
export const explorerTokenUrl = (token) => 'https://arbiscan.io/token/' + String(token).toLowerCase();

/**
 * The name of the contract error behind a failed call ('CapReached', 'Slippage', …), or ''.
 * ⚠️ viem's shortMessage never names a custom error ('The contract function "buy" reverted.'): the name is only on a
 *    nested cause's data (the game page learned this 2026-11-25, c7a4b94).
 */
export function errorNameOf(e) {
  try {
    const hit = e && typeof e.walk === 'function' ? e.walk((x) => x && x.data && x.data.errorName) : null;
    return (hit && hit.data && hit.data.errorName) || '';
  } catch (_) { return ''; }
}

/** The launchpad's Trade event in a receipt: what really changed hands (eth = paid in for a buy, paid out for a sale). */
export function tradeOf(receipt) {
  for (const l of (receipt && receipt.logs) || []) {
    if (getAddress(l.address) !== LAUNCHPAD) continue;
    try {
      const ev = decodeEventLog({ abi: LP_ABI, data: l.data, topics: l.topics });
      if (ev.eventName === 'Trade') return { isBuy: ev.args.isBuy, eth: BigInt(ev.args.ethAmount), tokens: BigInt(ev.args.tokenAmount) };
    } catch (_) { /* another event */ }
  }
  return null;
}

/** The curve's market cap and spot price in ETH wei: price = vEth / vToken per coin, the cap is that for the 1B supply. */
export function marketOf(curve) {
  if (!curve) return null;
  const vEth = BigInt(curve.vEth), vTok = BigInt(curve.vToken);
  return { mcapWei: (vEth * SUPPLY) / vTok, perMillionWei: (vEth * 1_000_000n * 10n ** 18n) / vTok };
}
