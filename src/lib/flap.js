'use client';
// flap.js — build a flap.sh (BNB) launch transaction in the browser.
//
// Everything here was verified against chain, not read off a docs page:
//   * the newTokenV6 tuple round-trips the real $DUSTPAN calldata byte-for-byte
//   * the address derivation reproduces $DUSTPAN's real address from its real salt
// See ~/crazy_game_bnb/indexer/{flap-abi,flap-launch,crack-vanity,verify-flap-roundtrip}.js
//
// ⚠️ The Portal REJECTS any salt whose CREATE2 address does not end in 7777
//    (VanityAddressRequirementNotMet). So a launch must grind one first: ~65k hashes expected.
//    We grind in the BROWSER, in chunks, because a 1-second CPU spin on the shared Express server
//    would block every other request on the box.
import { keccak256, concat, toHex, getAddress, toFunctionSelector, encodeAbiParameters } from 'viem';

export const PORTAL = '0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0';
export const BSC_CHAIN_ID = 56;
const IMPL_BY_VERSION = { 6: '0x024f18294970b5c76c0691b87f138a0317156422' }; // TOKEN_TAXED_V3
const VANITY_SUFFIX = '7777';

// Field ORDER confirmed from the on-chain head layout; TYPES from openchain.xyz.
// Widths are load-bearing: taxDuration/antiFarmerDuration are uint64 (not uint256) and
// permitData/extensionData are bytes (not string). One wrong width changes the selector and the
// call reverts as though the function does not exist.
const FIELDS = [
  ['name','string'],['symbol','string'],['meta','string'],['dexThresh','uint8'],['salt','bytes32'],
  ['migratorType','uint8'],['quoteToken','address'],['quoteAmt','uint256'],['beneficiary','address'],
  ['permitData','bytes'],['extensionID','bytes32'],['extensionData','bytes'],['dexId','uint8'],
  ['lpFeeProfile','uint8'],['buyTaxRate','uint16'],['sellTaxRate','uint16'],['taxDuration','uint64'],
  ['antiFarmerDuration','uint64'],['mktBps','uint16'],['deflationBps','uint16'],['dividendBps','uint16'],
  ['lpBps','uint16'],['minimumShareBalance','uint256'],['dividendToken','address'],
  ['commissionReceiver','address'],['tokenVersion','uint8'],
];
const TUPLE = { type: 'tuple', components: FIELDS.map(([name, type]) => ({ name, type })) };
const SIG = 'newTokenV6((' + FIELDS.map(f => f[1]).join(',') + '))';

export const ERRORS = {
  '0xca4c5b2d': 'VanityAddressRequirementNotMet — the salt did not produce a …7777 address',
  '0x89128f26': 'TokenNotInDEXStatus — that call is post-graduation only',
  '0x91689cc6': 'CallerNotBeneficiary',
  '0xac5f6092': 'FeatureDisabled',
};

const cloneInitCodeHash = (impl) => keccak256(
  '0x3d602d80600a3d3981f3363d3d373d3d3d363d73' + impl.slice(2).toLowerCase() + '5af43d82803e903d91602b57fd5bf3');

export function predictAddress(salt, tokenVersion = 6) {
  const impl = IMPL_BY_VERSION[tokenVersion];
  const h = keccak256(concat(['0xff', PORTAL.toLowerCase(), salt, cloneInitCodeHash(impl)]));
  return '0x' + h.slice(26);
}

// Chunked so the tab stays responsive and can show progress. Yields to the event loop every
// `chunk` attempts; a plain loop would freeze the UI for the whole grind.
export async function grindSalt({ seed = 'tcg', tokenVersion = 6, onProgress, chunk = 4000, maxTries = 4000000 } = {}) {
  for (let i = 0; i < maxTries; i++) {
    const salt = keccak256(toHex(seed + ':' + i));
    if (predictAddress(salt, tokenVersion).endsWith(VANITY_SUFFIX))
      return { salt, address: getAddress(predictAddress(salt, tokenVersion)), tries: i + 1 };
    if (i % chunk === chunk - 1) {
      if (onProgress) onProgress(i + 1);
      await new Promise(r => setTimeout(r, 0));
    }
  }
  throw new Error('no vanity salt found');
}

const DEFAULTS = {
  dexThresh: 1, migratorType: 1,
  quoteToken: '0x0000000000000000000000000000000000000000',
  permitData: '0x', extensionID: '0x' + '00'.repeat(32), extensionData: '0x',
  dexId: 0, lpFeeProfile: 0,
  taxDuration: 3153600000n,     // ~100y: permanent unless deliberately time-boxed
  antiFarmerDuration: 2592000n, // 30d, matching flap's own UI
  deflationBps: 0, dividendBps: 0, lpBps: 0,
  minimumShareBalance: 10n ** 18n,
  dividendToken: '0x0000000000000000000000000000000000000000',
  tokenVersion: 6,
};

// `beneficiary` is where mktBps of the tax is PUSHED as native BNB — no claim call. It is fixed at
// launch and cannot be changed afterwards, so this is the field that decides who is fuelled.
export function buildLaunch({ name, symbol, meta, devBuyWei, beneficiary, commissionReceiver, taxBps = 100, mktBps = 10000, salt }) {
  const params = {
    ...DEFAULTS,
    name, symbol, meta, salt,
    quoteAmt: BigInt(devBuyWei || 0),
    beneficiary,
    commissionReceiver: commissionReceiver || '0x0000000000000000000000000000000000000000',
    buyTaxRate: taxBps, sellTaxRate: taxBps, mktBps,
  };
  const data = toFunctionSelector(SIG) + encodeAbiParameters([TUPLE], [params]).slice(2);
  return { to: PORTAL, data, value: params.quoteAmt, params };
}

export function explainRevert(err) {
  const raw = (err && (err.data || (err.error && err.error.data) || err.message)) || '';
  const m = /0x[0-9a-fA-F]{8}/.exec(typeof raw === 'string' ? raw : JSON.stringify(raw));
  if (m && ERRORS[m[0].toLowerCase()]) return ERRORS[m[0].toLowerCase()];
  return (err && err.message) || 'transaction reverted';
}


// ─────────────────────────────────────────────────────────────────────────────────────────────
// What a given amount of native BNB buys of a flap token, right now.
//
// Used at launch to turn a REAL-MONEY min-bet floor into a token amount — mirroring Solana, where
// the host never picks a min bet and KEEPER_MIN_BET_SOL decides it. A min bet in tokens is
// meaningless on its own: the same number is pennies on one coin and a fortune on another.
//
// ⚠️ quoteExactInput is NOT a view function (it is declared nonpayable), so readContract refuses
//    it — simulate instead. Getting that wrong looks exactly like the function not existing.
// ─────────────────────────────────────────────────────────────────────────────────────────────
const QUOTE_ABI = [{
  type: 'function', name: 'quoteExactInput', stateMutability: 'nonpayable',
  inputs: [{ type: 'tuple', name: 'params', components: [
    { name: 'inputToken', type: 'address' },
    { name: 'outputToken', type: 'address' },
    { name: 'inputAmount', type: 'uint256' },
  ] }],
  outputs: [{ name: 'outputAmount', type: 'uint256' }],
}];

export async function quoteBuyTokens(publicClient, token, valueWei) {
  const { result } = await publicClient.simulateContract({
    address: PORTAL, abi: QUOTE_ABI, functionName: 'quoteExactInput',
    args: [{ inputToken: '0x0000000000000000000000000000000000000000', outputToken: token, inputAmount: BigInt(valueWei) }],
  });
  return result;
}


// ─────────────────────────────────────────────────────────────────────────────────────────────
// WHAT A COIN IS WORTH. Built on quoteBuyTokens above, because a flap coin in its CURVE phase has
// no DEX pair to read a price from — the single fact that also made 2,426 fee sales fail before
// the seller learned to route through the curve.
//
// ⭐ THE QUOTE SIZE IS 0.001 BNB, AND IT IS MEASURED, NOT GUESSED. Implied price for one live coin:
//       0.0001 BNB  5.7435e-9        0.01 BNB  5.7525e-9  (+0.16%)
//       0.001  BNB  5.7443e-9        0.1  BNB  5.8344e-9  (+1.6%)
//    0.001 sits where price impact is still noise and the numbers are far from rounding. Quoting
//    large enough to move the curve would report the buyer's own slippage as the coin's price.
//
// ⚠️ THIS IS THE CURVE PRICE, BEFORE THE TOKEN'S OWN TRANSFER TAX. Every flap token is a tax token
//    by construction, so a buyer receives about 1% less than the quote — the indexer's flap-curve.js
//    measures the balance delta rather than trusting a quote for exactly that reason. For a
//    DISPLAYED price the pre-tax curve figure is the right one; the tax is a cost of the trade.
// ─────────────────────────────────────────────────────────────────────────────────────────────

const PROBE_WEI = 1_000_000_000_000_000n;      // 0.001 BNB — see the measurement above

const SUPPLY_ABI = [
  { name: 'totalSupply', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
];
// 0 = still on the bonding curve, 2 = migrated. Informational: both price through the same Portal.
const STATE_ABI = [
  { name: 'state', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] },
];

// Chainlink BNB/USD, the same feed the indexer uses (bsc.js:37) — description() is "BNB / USD", 8dp.
const CHAINLINK_BNB_USD = '0x0567F2323251f0Aab15c8dFb1967E4e8A7D42aeE';
const FEED_ABI = [
  { name: 'decimals', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] },
  { name: 'latestRoundData', type: 'function', stateMutability: 'view', inputs: [], outputs: [
    { name: 'roundId', type: 'uint80' }, { name: 'answer', type: 'int256' },
    { name: 'startedAt', type: 'uint256' }, { name: 'updatedAt', type: 'uint256' },
    { name: 'answeredInRound', type: 'uint80' },
  ] },
];
// ⛔ The indexer REFUSES a price older than this outright, because it is about to trade on it. A
// page is not trading, so it degrades instead: BNB figures stay and USD disappears. What it must
// never do is present a stale number as a current one.
const MAX_PRICE_AGE_S = 3600;

/** BNB in USD, or null when the feed is stale or unreadable. */
export async function bnbUsd(publicClient) {
  try {
    const [dec, round] = await Promise.all([
      publicClient.readContract({ address: CHAINLINK_BNB_USD, abi: FEED_ABI, functionName: 'decimals' }),
      publicClient.readContract({ address: CHAINLINK_BNB_USD, abi: FEED_ABI, functionName: 'latestRoundData' }),
    ]);
    const answer = BigInt(round[1]);
    if (answer <= 0n) return null;
    if (Math.floor(Date.now() / 1000) - Number(round[3]) > MAX_PRICE_AGE_S) return null;
    return Number(answer) / 10 ** Number(dec);
  } catch (_) {
    return null;
  }
}

/**
 * Everything the coin page needs to price a coin, in one round of reads.
 *
 * ⚠️ Floats, deliberately: these are DISPLAY values at ~1e-9 scale and never size a transaction.
 * Anything that moves money stays in BigInt, in the indexer.
 */
export async function coinMarket(publicClient, token) {
  const [out, usd, supply, state] = await Promise.all([
    quoteBuyTokens(publicClient, token, PROBE_WEI).catch(() => null),
    bnbUsd(publicClient),
    publicClient.readContract({ address: token, abi: SUPPLY_ABI, functionName: 'totalSupply' }).catch(() => null),
    publicClient.readContract({ address: token, abi: STATE_ABI, functionName: 'state' }).catch(() => null),
  ]);

  const priceBnb = out != null && BigInt(out) > 0n ? Number(PROBE_WEI) / Number(out) : null;
  const supplyTokens = supply == null ? null : Number(supply) / 1e18;
  const mcapBnb = priceBnb != null && supplyTokens != null ? priceBnb * supplyTokens : null;

  return {
    priceBnb,
    priceUsd: priceBnb != null && usd != null ? priceBnb * usd : null,
    mcapBnb,
    mcapUsd: mcapBnb != null && usd != null ? mcapBnb * usd : null,
    supply: supplyTokens,
    onCurve: state == null ? null : Number(state) === 0,
  };
}
