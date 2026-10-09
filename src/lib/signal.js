// ─────────────────────────────────────────────────────────────────────────────────────────────
// lib/signal.js — launching a coin on Signal's pad (signal.family), HyperEVM (999), straight from the wallet.
//
// ⭐ WHY NOT SIGNAL'S OWN SITE. Its launch tab first asks a MetaMask wallet to switch Hyperliquid's "big blocks" on, a
//    request signed for chain id 1337 that MetaMask refuses (the operator, 2026-10-08, after Signal had already moved
//    0.0227 HYPE into their HyperCore account to activate it). The launch itself needs no big block: 37 real launches
//    decoded on 2026-10-08 used 0.9–1.4M gas and many landed in normal 3M blocks from ordinary wallets. Only Signal's
//    KEEPER needs a big block, to open the pool (~5.5M gas) about a minute later. So this calls the pad directly.
//
// ⭐ THE CALL, decoded from those launches (the pad's source is not published, so nothing here is guessed):
//      open((name, symbol, uri, minOut, burnAsset, creatorMode, quoteAsset, reserved), poolFee)  payable, 0xecb090aa
//    · uri: the coin's metadata as inline JSON (data:application/json;base64,…), the same keys Signal's site writes
//    · minOut: the fewest coins the first buy may get. Signal's own site uses (checked against two launches to the coin)
//        value × supply / (openMcap + value) × (1 − poolFee) × 95%
//    · burnAsset 0, creatorMode 0 ("claim": the launcher keeps its fee share), quoteAsset 0 (paired with HYPE), reserved 0
//    · poolFee 10000 (1%) or 20000 (2%); msg.value = the first buy, escrowed and filled at the opening price when the
//      keeper opens the pool, ahead of anyone — or refunded if it cannot fill
//    It emits Born(token, creator, name, symbol, uri) and Opened(token, creator, firstBuy). The pool is a Project X
//    (Uniswap V3 fork) pool against WHYPE, opened by the keeper's migrate().
// ⚠️ The pad is an upgradeable proxy whose owner can change it at once: every launch is SIMULATED before it is signed.
// ─────────────────────────────────────────────────────────────────────────────────────────────
import { parseAbi, parseAbiParameters, encodeAbiParameters, getAddress, keccak256, toBytes, createWalletClient, custom } from 'viem';
import { clientFor, chainOf } from '@/lib/bnbGame';

export const SIGNAL = {
  pad: getAddress('0x6bfd6c6b7225985d01d4acf02575c2226cc1f531'),
  projectXFactory: getAddress('0xFF7B3E8C00e57ea31477c32A5B52a58Eea47b072'),
  whype: getAddress('0x5555555555555555555555555555555555555555'),
  // Every Signal coin: 1,000,000,000 at 18 dp, all of it in the pool.
  supply: 1_000_000_000n * 10n ** 18n,
  // The live terms are read from Signal's own API (/api/pad/terms, read from the chain there); these are what it said on
  // 2026-10-08, used only if it cannot be reached: an opening market cap of 55.918 HYPE, a 1% pool by default.
  fallback: { openMcapWei: 55_917_986_952_469_710_000n, feeTier: 10000 },
  feeTiers: [10000, 20000],
  site: 'https://signal.family',
};

// ⚠️ 0xecb090aa has no public name (openchain knows only the fee-less open(tuple), 0x0db9ca14, which always takes the
//    default 1% pool). Its arguments are certain — decoded from every launch Signal's own site sent — so the call is
//    built as the selector plus those arguments, byte for byte what the site sends.
const OPEN_WITH_FEE = '0xecb090aa';
const OPEN_PARAMS = parseAbiParameters(
  '(string name, string symbol, string uri, uint256 minOut, address burnAsset, uint8 creatorMode, address quoteAsset, address reserved), uint24');
export const openCalldata = (params, poolFee) => OPEN_WITH_FEE + encodeAbiParameters(OPEN_PARAMS, [params, Number(poolFee)]).slice(2);
const BORN = keccak256(toBytes('Born(address,address,string,string,string)'));
const FACTORY_ABI = parseAbi(['function getPool(address, address, uint24) view returns (address)']);

/** The pad's live terms: { openMcapWei, feeTier, live }. Never throws: the fallback is Signal's own figure. */
export async function padTerms() {
  try {
    const r = await fetch(SIGNAL.site + '/api/pad/terms', { cache: 'no-store' });
    const j = await r.json();
    if (getAddress(j.pad) !== SIGNAL.pad) throw new Error('Signal moved its pad');
    const mcap = Number(j.open && j.open.mcap_hype);
    if (!(mcap > 1 && mcap < 100000)) throw new Error('no opening market cap');
    return {
      openMcapWei: BigInt(Math.round(mcap * 1e6)) * 10n ** 12n,
      feeTier: SIGNAL.feeTiers.includes(Number(j.open.fee_tier)) ? Number(j.open.fee_tier) : SIGNAL.fallback.feeTier,
      live: true,
    };
  } catch (_) {
    return { ...SIGNAL.fallback, live: false };
  }
}

/** The fewest coins a first buy of `valueWei` may get: Signal's own formula (see the header). 0 with no first buy. */
export function minOutFor(valueWei, poolFee, openMcapWei) {
  const v = BigInt(valueWei || 0n);
  if (v <= 0n) return 0n;
  const atOpen = (v * SIGNAL.supply) / (BigInt(openMcapWei) + v);
  return (atOpen * BigInt(1_000_000 - Number(poolFee)) / 1_000_000n) * 95n / 100n;
}

/** What a first buy should get at the opening price, before the 5% margin: for the form's preview. */
export function firstBuyEstimate(valueWei, poolFee, openMcapWei) {
  const v = BigInt(valueWei || 0n);
  if (v <= 0n) return 0n;
  return ((v * SIGNAL.supply) / (BigInt(openMcapWei) + v)) * BigInt(1_000_000 - Number(poolFee)) / 1_000_000n;
}

/** The metadata Signal's site writes, as an inline data URI. Every key it writes is present, empty when unset. */
export function metadataUri({ name, symbol, description, image, website, twitter, telegram, creator }) {
  const json = JSON.stringify({
    name, symbol, description: description || '', image: image || '',
    website: website || '', external_link: website || '', twitter: twitter || '', telegram: telegram || '',
    creator: creator ? getAddress(creator) : '', burn: null, creator_fees: 'claim',
  });
  const b64 = typeof window === 'undefined'
    ? Buffer.from(json, 'utf8').toString('base64')
    : window.btoa(unescape(encodeURIComponent(json)));
  return 'data:application/json;base64,' + b64;
}

/**
 * Launch: simulate, sign, wait, and read the coin's address off its Born event.
 * → { token, hash, firstBuyWei, minOut }
 */
export async function launchCoin(provider, account, { name, symbol, uri, poolFee, firstBuyWei, openMcapWei, onPredicted, onSent }) {
  const minOut = minOutFor(firstBuyWei, poolFee, openMcapWei);
  const params = {
    name, symbol, uri, minOut,
    burnAsset: '0x0000000000000000000000000000000000000000', creatorMode: 0,
    quoteAsset: '0x0000000000000000000000000000000000000000', reserved: '0x0000000000000000000000000000000000000000',
  };
  if (!provider) throw new Error('Connect a wallet first.');
  const pub = clientFor('hyperevm');
  const wallet = createWalletClient({ account, chain: chainOf('hyperevm').viem, transport: custom(provider) });
  const data = openCalldata(params, poolFee);
  const value = BigInt(firstBuyWei || 0n);
  // Simulated first: a refusal costs nothing and says why, and the pad's owner can change its code at any moment. The
  // pad returns the coin's address, so the page can show it before the wallet is asked.
  const sim = await pub.call({ account, to: SIGNAL.pad, data, value });
  const predicted = sim && sim.data && sim.data.length >= 66 ? getAddress('0x' + sim.data.slice(26, 66)) : null;
  if (onPredicted && predicted) onPredicted(predicted);
  const est = await pub.estimateGas({ account, to: SIGNAL.pad, data, value });
  const hash = await wallet.sendTransaction({ account, to: SIGNAL.pad, data, value, gas: (est * 12n) / 10n });
  if (onSent) { try { await onSent(hash); } catch (_) { /* the launch is what matters */ } }
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== 'success') throw new Error('The launch reverted on chain after simulating clean. Nothing was launched.');
  const born = rc.logs.find((l) => getAddress(l.address) === SIGNAL.pad && l.topics[0] === BORN);
  if (!born) throw new Error('the launch went through but the pad did not report a coin (no Born event) — check the transaction');
  const token = getAddress('0x' + born.topics[1].slice(26));
  return { token, hash: rc.transactionHash, firstBuyWei: BigInt(firstBuyWei || 0n), minOut };
}

/** The coin's Project X pool against WHYPE, once the keeper has opened it; null before. */
export async function poolOf(token, poolFee) {
  const p = await clientFor('hyperevm').readContract({
    address: SIGNAL.projectXFactory, abi: FACTORY_ABI, functionName: 'getPool', args: [getAddress(token), SIGNAL.whype, Number(poolFee)],
  });
  return /^0x0{40}$/i.test(p) ? null : getAddress(p);
}

export const signalTokenUrl = (token) => SIGNAL.site + '/t/' + String(token).toLowerCase();

// ── stage 2: the game's floors are priced in the coin's own pool, and the coin's bot is funded in plain HYPE ──────
// Project X's QuoterV2 (a Uniswap V3 QuoterV2; 1 WHYPE → 90.8 USDT0 checked 2026-10-07). The contract cannot price a
// Signal coin (no V2 pair) and enforces no floor on one, so the page prices them, as /launch/base does off Clanker's pool.
const QUOTER = getAddress('0x239F11a7A3E08f2B8110D4CA9F6B95d4c8865258');
const QUOTER_ABI = [{
  type: 'function', name: 'quoteExactInputSingle', stateMutability: 'nonpayable',
  inputs: [{ name: 'params', type: 'tuple', components: [
    { name: 'tokenIn', type: 'address' }, { name: 'tokenOut', type: 'address' }, { name: 'amountIn', type: 'uint256' },
    { name: 'fee', type: 'uint24' }, { name: 'sqrtPriceLimitX96', type: 'uint160' },
  ] }],
  outputs: [{ name: 'amountOut', type: 'uint256' }, { name: 'sqrtPriceX96After', type: 'uint160' },
    { name: 'initializedTicksCrossed', type: 'uint32' }, { name: 'gasEstimate', type: 'uint256' }],
}];

/** How many of the coin `wei` of HYPE buys in its Signal pool right now (0n when it cannot be priced). */
export async function quoteCoinForHype(token, wei, poolFee = 10000) {
  try {
    const { result } = await clientFor('hyperevm').simulateContract({
      address: QUOTER, abi: QUOTER_ABI, functionName: 'quoteExactInputSingle',
      args: [{ tokenIn: SIGNAL.whype, tokenOut: getAddress(token), amountIn: BigInt(wei), fee: Number(poolFee), sqrtPriceLimitX96: 0n }],
    });
    return BigInt(result[0]);
  } catch (_) {
    return 0n;
  }
}

/** A plain HYPE transfer from the connected wallet (funding the coin's bot). Waits for the receipt. */
export async function sendNative(provider, account, to, wei) {
  if (!provider) throw new Error('Connect a wallet first.');
  const wallet = createWalletClient({ account, chain: chainOf('hyperevm').viem, transport: custom(provider) });
  const hash = await wallet.sendTransaction({ account, to: getAddress(to), value: BigInt(wei) });
  const rc = await clientFor('hyperevm').waitForTransactionReceipt({ hash });
  if (rc.status !== 'success') throw new Error('The transfer reverted on chain.');
  return rc;
}
