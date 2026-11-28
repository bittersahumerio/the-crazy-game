// ─────────────────────────────────────────────────────────────────────────────────────────────
// lib/evmAccept.js — which coins may HOST a game on an EVM chain. The wallet bot's src/evm-accept.js, same rule and
// same words, so the website and the bot can never disagree about a coin.
//
// ⭐ SOLANA HAS A GATE AND THIS IS ITS EVM FORM. On Solana a token must have mint and freeze authority renounced, with
//    curated USDC let through (the /create panel "WHAT IS ACCEPTED"). An EVM token has no authority fields to read:
//    its powers live in its code, and a scan of code can be fooled. So this goes by ORIGIN (operator, 2026-09-25):
//    · the chain's own coin and its CURATED tokens, read from the game contract's curatedFeeBps, fixed at deployment
//      (BSC: WBNB, USDT. Arc: USDC. Robinhood: WETH, USDG);
//    · coins launched on the chain's pad, asked of the pad: flap (BSC), TOLLY (Arc), pons (Robinhood), Clanker (Base,
//      2026-10-06: a v4 coin is a fixed 100B supply with no mint, pause or blacklist). Their token code
//      was read on chain 2026-09-25: no mint, pause, blacklist or upgrade; flap's owner is its Portal, for migration.
//    Everything else is refused, and a coin that cannot be checked right now is refused as "try again", never let in.
// ⚠️ createGame is open on chain, so this guards the create page. A game made against the contract directly is still
//    listed, flagged (flagFor), because its players need the warning more than anyone.
// ─────────────────────────────────────────────────────────────────────────────────────────────
import { getAddress, parseAbi, encodeFunctionData, keccak256 } from 'viem';
import { chainOf, clientFor } from '@/lib/bnbGame';
import { PORTAL } from '@/lib/flap';
import { TOLLY } from '@/lib/tolly';
import { PONS } from '@/lib/pons';
import { LAUNCHPAD as TCG_LAUNCHPAD } from '@/lib/tcgLaunchpad';
import TCG_LP_ABI from '@/lib/tcgLaunchpadAbi.json';
import { CLANKER } from '@/lib/clanker';

// What each chain says it takes, in words. The CHECK never reads this: it asks the contract and the pad.
const HOSTS = {
  bsc: { coins: 'BNB or USDT', pad: 'flap' },
  arc: { coins: 'USDC, EURC or cirBTC', pad: 'TOLLY' },
  robinhood: { coins: 'ETH or USDG', pad: 'pons' },
  // Base: WETH and USDC are curated; any coin Clanker v4's factory lists is a pad coin (2026-10-06, with /launch/base).
  base: { coins: 'ETH or USDC', pad: 'Clanker' },
  // HyperEVM (2026-10-07): WHYPE and USDT0 are curated. No pad yet: Signal coins join when its launch flow is built.
  hyperevm: { coins: 'HYPE or USDT0', pad: 'Signal' },
  // Arbitrum (2026-11-15): WETH, USDC and ARB are curated. ⭐ THE PAD IS OUR OWN (2026-11-26): a coin TcgLaunchpad
  //    launched (its curve exists there) is a fixed 1B supply with no owner, mint, pause or blacklist (contracts/
  //    TcgToken.sol), and it is priced on its curve for its floors (lib/tcgLaunchpad curveFloor, CreateGame).
  arbitrum: { coins: 'ETH, USDC or ARB', pad: 'The Crazy Game’s launchpad' },
};

const CURATED_ABI = parseAbi(['function curatedFeeBps(address) view returns (uint256)']);
// flap's Portal REVERTS (0xde6137d1) for a token it never launched, which is how CrazyGame.sol tells a flap coin too.
const FLAP_ABI = parseAbi(['function getTokenV5(address)']);
const TOLLY_ABI = parseAbi(['function tokens(address) view returns (address creator, address pool, uint256 lpTokenId)']);
const PONS_ABI = [{
  type: 'function', name: 'getLaunchedToken', stateMutability: 'view', inputs: [{ type: 'address' }],
  outputs: [{ type: 'tuple', components: [
    { name: 'token', type: 'address' }, { name: 'curve', type: 'address' }, { name: 'deployer', type: 'address' },
    { name: 'creatorFeeRecipient', type: 'address' }, { name: 'pairToken', type: 'address' },
    { name: 'graduationThreshold', type: 'uint256' }, { name: 'poolFee', type: 'uint24' }, { name: 'tickSpacing', type: 'int24' },
    { name: 'creatorTaxBps', type: 'uint16' }, { name: 'buybackEnabled', type: 'bool' }, { name: 'phase', type: 'uint8' },
    { name: 'sweptQuote', type: 'uint256' }, { name: 'sweptTokens', type: 'uint256' }, { name: 'sweptAt', type: 'uint256' },
    { name: 'exists', type: 'bool' },
  ] }],
}];
// Clanker v4's factory names the coin back for a coin it deployed, and zeros for anything else.
const CLANKER_ABI = parseAbi(['function deploymentInfoForToken(address) view returns (address token, address hook, address locker)']);
const ZERO = '0x0000000000000000000000000000000000000000';

/** A contract that said no, as opposed to an endpoint that did not answer. Only the first is an answer. */
function isRevert(e) {
  let hit = false;
  if (e && typeof e.walk === 'function') e.walk((x) => { if (x && /Revert/.test(String(x.name))) hit = true; return false; });
  return hit || /revert/i.test(String(e && (e.shortMessage || e.message)));
}

const hostsOf = (key) => HOSTS[key] || { coins: 'the chain’s own coin or its curated tokens', pad: null };

/** "BNB or USDT, or a coin launched on flap". */
export function acceptedText(key) {
  const h = hostsOf(key);
  return h.pad ? `${h.coins}, or a coin launched on ${h.pad}` : h.coins;
}

async function onPad(key, pub, token) {
  const ask = async (fn) => { try { return await fn(); } catch (e) { if (isRevert(e)) return false; throw e; } };
  if (key === 'bsc') {
    return ask(async () => {
      const { data } = await pub.call({ to: PORTAL, data: encodeFunctionData({ abi: FLAP_ABI, functionName: 'getTokenV5', args: [token] }) });
      return Boolean(data && data !== '0x');
    });
  }
  if (key === 'arc') {
    return ask(async () => {
      const [creator] = await pub.readContract({ address: TOLLY.pad, abi: TOLLY_ABI, functionName: 'tokens', args: [token] });
      return getAddress(creator) !== ZERO;
    });
  }
  if (key === 'base') {
    return ask(async () => {
      const [t] = await pub.readContract({ address: CLANKER.factory, abi: CLANKER_ABI, functionName: 'deploymentInfoForToken', args: [token] });
      return getAddress(t) === getAddress(token);
    });
  }
  // ⭐ SIGNAL (HyperEVM): every coin its pad (0x6bfd…f531) launches runs the SAME 2,883-byte contract — no owner, no mint,
  //    no pause; it answers pad() with the pad (checked on DUSTPAN, HYPE1, GRR, HTNT, HASHFATS, 2026-10-08). Both are
  //    required: the code hash alone could be any deploy of that template, pad() alone could be any contract's claim.
  //    A new Signal token template fails safe: unchecked until its hash is added here.
  if (key === 'hyperevm') {
    return ask(async () => {
      const code = await pub.getCode({ address: token });
      if (!code || code === '0x' || keccak256(code) !== '0xa87e19785e2ec12e27b54bd0a6671f14d5330e1c548f8e3c22fb9fa2d7e7bcdd') return false;
      const p = await pub.readContract({ address: token, abi: parseAbi(['function pad() view returns (address)']), functionName: 'pad' });
      return getAddress(p) === getAddress('0x6bfd6c6b7225985d01d4acf02575c2226cc1f531');
    });
  }
  // ⭐ OUR LAUNCHPAD (Arbitrum): it keeps a curve for every coin it launched and zeros for anything else.
  if (key === 'arbitrum') {
    return ask(async () => {
      const cv = await pub.readContract({ address: TCG_LAUNCHPAD, abi: TCG_LP_ABI, functionName: 'curveOf', args: [token] });
      return Boolean(cv && BigInt(cv.vToken) > 0n);
    });
  }
  if (key === 'robinhood') {
    return ask(async () => {
      const r = await pub.readContract({ address: getAddress(PONS.factory), abi: PONS_ABI, functionName: 'getLaunchedToken', args: [token] });
      return Boolean(r && r.exists && getAddress(r.token) === token);
    });
  }
  return false;
}

// Permanent facts (curated lists are fixed at deployment; a pad never unlaunches a coin), so kept for the page's life.
const cache = new Map();

/**
 * May `token` host a game on chain `key`?
 * → { ok: true, kind: 'native' | 'curated' | 'pad' }
 * → { ok: false, why, retry }   retry = could not be checked just now (refused anyway, never let in)
 */
export async function acceptance(token, key = 'bsc') {
  let t;
  try { t = getAddress(token); } catch (_) { return { ok: false, why: 'That is not a token address.', retry: false }; }
  const ck = key + ':' + t;
  if (cache.has(ck)) return cache.get(ck);
  const c = chainOf(key);
  const done = (r) => { if (!r.retry) cache.set(ck, r); return r; };
  if ([c.wrapped, c.nativeToken].filter(Boolean).some((a) => getAddress(a) === t)) return done({ ok: true, kind: 'native' });
  // ⭐ LISTED BY US (lib/bnbGame CHAINS.<chain>.listed): Circle's EURC and cirBTC on Arc, 2026-10-23 — the contract's
  //    curated list is fixed at deploy, so the chain config carries them. Answered without a call, like the chain's coin.
  if ((c.listed || []).some((x) => getAddress(x.address) === t)) return done({ ok: true, kind: 'listed' });
  if (!c.game) return done({ ok: false, why: `There is no game on ${c.label} yet.`, retry: false });
  // ⚠️ ASKED UP TO THREE TIMES. Robinhood's public RPC answers 429 in bursts, and the launch page embeds the create
  //    form with its coin preset: there is no address box to retype, so one unlucky read would strand a host who
  //    just launched a coin behind "try again" until they reloaded.
  const pub = clientFor(key);
  for (let attempt = 0; ; attempt++) {
    try {
      const curated = await pub.readContract({ address: getAddress(c.game), abi: CURATED_ABI, functionName: 'curatedFeeBps', args: [t] });
      if (BigInt(curated) > 0n) return done({ ok: true, kind: 'curated' });
      if (await onPad(key, pub, t)) return done({ ok: true, kind: 'pad' });
      break;
    } catch (_) {
      if (attempt >= 2) return { ok: false, retry: true, why: 'This coin could not be checked just now. Try again in a moment.' };
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
  }
  return done({ ok: false, retry: false, why: `Games on ${c.label} are hosted with ${acceptedText(key)}.` });
}

/** For a game already on the board: a warning when its coin would not be accepted, else null. Never throws. */
export async function flagFor(token, key = 'bsc') {
  const a = await acceptance(token, key).catch(() => null);
  if (!a || a.ok || a.retry) return null;
  const pad = hostsOf(key).pad;
  return `This coin is not one ${pad ? 'launched on ' + pad + ' or ' : ''}curated for this chain, so nothing has checked `
    + 'what its owner can do: some coins let the owner mint more, freeze wallets or pause transfers, and that would trap the pot.';
}
