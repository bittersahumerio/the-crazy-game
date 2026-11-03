// ─────────────────────────────────────────────────────────────────────────────────────────────
// /launchpad/base/<action> — the server half of a Clanker launch on Base. /launchpad/robinhood/[action] as it is
// today, adapted to Clanker (every fix it carries kept). Server-side only. Stage 1 (the naked launch, tested live
// 2026-10-06) uses prepare, sent, launched and record; stage 2 (/launch/base with its game) uses all of them.
//
// ⭐ THE COIN'S BOT IS ITS FEE RECIPIENT AND REWARD ADMIN, named in the launch itself, as pons' bot is on Robinhood:
//    minted here by prepare before anything is signed, its key in pending-base/<id>.json until the coin exists, then
//    bots-base/<coin>.json, base-bot's work queue. Its fees reach Clanker's fee locker in WETH and the bot claims them
//    (indexer clanker-market.js).
//
//   POST prepare     issue the launch id and salt, write the website link and the coin's metadata, mint the bot
//   POST sent        the wallet returned the launch hash: remember it, so a closed page can still be recovered
//   POST launched    the launch landed: decoded from the chain, checked against the record, bound to the coin
//   POST tier        write the 4% launch tier for this coin, after proving it came through prepare
//   POST game        the game exists: verified on chain, record it
//   GET  unfinished  ?creator=0x…  launches that have no game yet, so a host can come back to one
//   GET  record      ?id=… or ?token=0x…   one launch record (nothing in it is secret)
//   GET  bot         ?token=0x…   the coin's bot: address, character, policy (NEVER the key)
//   GET  status      is the tier configured, which game contract
//
// ⭐ A LAUNCH ID, NOT THE COIN'S ADDRESS, as on Robinhood: a Clanker coin's address depends on its metadata and salt
//    (measured 2026-10-06: one byte of metadata changed moves the coin), so the record is filed under a launch id and
//    bound to the coin once the launch lands. "This coin's page" links by that id, and the coin page resolves it.
//
// ⛔ THE SALT AND THE METADATA ARE OURS, AND THAT IS THE PROOF. prepare draws the salt and writes the metadata string;
//    `launched` decodes deployToken and requires that salt, that metadata, our context, our fixed terms (the static-fee
//    hook at 1% each way, WETH, Clanker's locker paying in WETH), the recorded creator as sender and token admin, and the
//    recorded fee recipient. A coin that passes was launched through our page and nowhere else.
//
// ⚠️ THE TIER KEY OWNS NOTHING AND CAN BREAK NOTHING: FeeTiers.setFee only (0x05Caf3…, owned by 0xCdD6… on every
//    chain). Read from BASE_TIER_KEY or else ARC_TIER_KEY — never NEXT_PUBLIC_, never logged, never returned.
// ─────────────────────────────────────────────────────────────────────────────────────────────

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {
  createPublicClient, createWalletClient, defineChain, fallback, http, getAddress, toHex, decodeFunctionData, decodeEventLog,
  encodeAbiParameters, decodeAbiParameters,
} from 'viem';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import GAME_ABI from '@/lib/crazyGameAbi.json';
import { readSmallJson, MAX_LOGO_URL } from '@/lib/readSmallJson';
import CLANKER_ABI from '@/lib/clankerAbi.json';

// ── Base, as measured ────────────────────────────────────────────────────────────────────────
// ⚠️ lib/clanker.js and lib/bnbGame.js are client modules; what these routes touch is repeated here deliberately, as in
//    the Arc and Robinhood routes.
const FACTORY = getAddress('0xE85A59c628F7d27878ACeB4bf3b35733630083a9');      // Clanker v4
const HOOK = getAddress('0xb429d62f8f3bFFb98CdB9569533eA23bF0Ba28CC');         // ClankerHookStaticFeeV2
const LOCKER = getAddress('0xffA37784D619F228D8B379d287a4D7282e500762');       // ClankerLpLockerFeeConversion
const DEV_BUY = getAddress('0x1331f0788F9c08C8F38D52c7a1152250A9dE00be');      // ClankerUniv4EthDevBuy
const WETH = getAddress('0x4200000000000000000000000000000000000006');
// Our fixed terms, encoded exactly as lib/clanker.js launches them: 1% each way, fees paid in WETH (preference 1).
const POOL_DATA = encodeAbiParameters(
  [{ type: 'tuple', components: [{ name: 'extension', type: 'address' }, { name: 'extensionData', type: 'bytes' }, { name: 'feeData', type: 'bytes' }] }],
  [{ extension: '0x0000000000000000000000000000000000000000', extensionData: '0x', feeData: encodeAbiParameters([{ type: 'uint24' }, { type: 'uint24' }], [10000, 10000]) }]);
const LOCKER_DATA = encodeAbiParameters([{ type: 'tuple', components: [{ name: 'feePreference', type: 'uint8[]' }] }], [{ feePreference: [1] }]);
const CONTEXT = JSON.stringify({ interface: 'The Crazy Game', platform: '', messageId: '', id: '' });
const DEV_BUY_DATA = [{ type: 'tuple', components: [{ type: 'address' }, { type: 'address' }, { type: 'uint24' }, { type: 'int24' }, { type: 'address' }] }, { type: 'uint128' }, { type: 'address' }];
const FEE_TIERS = getAddress('0x05Caf3C40c45589d369319c89D353E72722A56a5');
const LAUNCH_TIER_BPS = 400;       // between the 5% default and WETH/USDC's curated 3%
const GAME = process.env.NEXT_PUBLIC_BASE_GAME_ADDRESS ? getAddress(process.env.NEXT_PUBLIC_BASE_GAME_ADDRESS) : null;

const RPCS = (process.env.NEXT_PUBLIC_BASE_RPC_URLS || 'https://base-rpc.publicnode.com,https://mainnet.base.org')
  .split(',').map((u) => u.trim()).filter(Boolean);
const baseChain = defineChain({
  id: 8453, name: 'Base', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: RPCS } },
});
const pub = createPublicClient({ chain: baseChain, transport: fallback(RPCS.map((u) => http(u))) });
// How long a launch or game receipt is waited for before the call reports it could not be verified.
const RECEIPT_WAIT_MS = 30_000;

const INDEXER = path.join(os.homedir(), 'crazy_game_bnb', 'indexer');
const RECORDS = process.env.BASE_LAUNCH_RECORDS || path.join(INDEXER, 'launches-base');
// ⛔ The coin bots' work queue (stage 2): a key lands here only once its coin exists.
const BOTS = process.env.BASE_BOT_KEYSTORE || path.join(INDEXER, 'bots-base');
const PENDING_BOTS = path.join(path.dirname(BOTS), 'pending-base');
const SITE = (process.env.NEXT_PUBLIC_SITE_URL || 'https://thecrazygame.fun').replace(/\/+$/, '');

/** The metadata string a Clanker coin carries, in clanker.world's shape (lib/clanker.js metadataOf, the same bytes). */
function metadataOf({ description, socials }) {
  const urls = [];
  if (socials.website) urls.push({ platform: 'website', url: socials.website });
  if (socials.twitter) urls.push({ platform: 'x', url: socials.twitter });
  if (socials.telegram) urls.push({ platform: 'telegram', url: socials.telegram });
  return JSON.stringify({ description: description || '', socialMediaUrls: urls, auditUrls: [] });
}

const FACTORY_VIEW_ABI = [{
  type: 'function', name: 'deploymentInfoForToken', stateMutability: 'view', inputs: [{ type: 'address' }],
  outputs: [{ name: 'token', type: 'address' }, { name: 'hook', type: 'address' }, { name: 'locker', type: 'address' }],
}];

const TIERS_ABI = [
  { type: 'function', name: 'setFee', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [] },
  { type: 'function', name: 'feeFor', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'owner', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
];

const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const TX_RE = /^0x[0-9a-fA-F]{64}$/;
const ID_RE = /^[0-9a-f]{12}$/;
const bad = (msg, status = 400) => Response.json({ error: msg }, { status });

// ── records: <id>.json, and token-<coin>.json pointing back at the id once the coin exists ───────────────────────
const fileFor = (id) => path.join(RECORDS, id + '.json');
const tokenFile = (token) => path.join(RECORDS, 'token-' + String(token).toLowerCase() + '.json');

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}
const readRecord = (id) => (ID_RE.test(String(id)) ? readJson(fileFor(id)) : null);
function recordOfToken(token) {
  const ptr = readJson(tokenFile(token));
  return ptr && ptr.id ? readRecord(ptr.id) : null;
}

/** Atomic: a record half-written by a crash would be a launch nobody can resume. Temp file, then rename. */
function writeJson(file, obj, dir = RECORDS) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** The coin's bot, public fields only. ⛔ The key is never read into a response: fields are listed, not spread. */
function botOf(token) {
  for (const dir of [BOTS, path.join(path.dirname(BOTS), 'retired-base')]) {
    const e = readJson(path.join(dir, String(token).toLowerCase() + '.json'));
    if (e && e.address) return { address: e.address, bot: e.bot || null, winningsPolicy: e.winningsPolicy || null, createdAt: e.createdAt || null };
  }
  return null;
}

const publicView = (r) => ({
  id: r.id, token: r.token || null, creator: r.creator, name: r.name, symbol: r.symbol, logo: r.logo,
  description: r.description || '', socials: r.socials, websiteMode: r.websiteMode, withGame: !!r.withGame,
  bot: r.bot || null, status: r.status, launchTx: r.launchTx || null, tierBps: r.tierBps || null, gameId: r.gameId || null,
  preparedAt: r.preparedAt, launchedAt: r.launchedAt || null,
});

// ⚠️ Reachable without a browser secret, like /launchpad/arc: cap the rate.
const HITS = [];
function limited(max = 12, windowMs = 60_000) {
  const now = Date.now();
  while (HITS.length && now - HITS[0] > windowMs) HITS.shift();
  if (HITS.length >= max) return true;
  HITS.push(now);
  return false;
}

/** The same rule as the page's oneLink: one full link, or nothing. */
function oneLink(raw) {
  const v = String(raw || '').trim();
  if (!v) return true;
  if (v.length > 200 || /https?:\/\//i.test(v.slice(1))) return false;
  try {
    const u = new URL(v);
    return (u.protocol === 'https:' || u.protocol === 'http:') && /\.[a-z]{2,}$/i.test(u.hostname);
  } catch (_) { return false; }
}

// ── actions ──────────────────────────────────────────────────────────────────────────────────
async function prepare(body) {
  if (limited()) return bad('too many launches being prepared — wait a minute', 429);
  const creator = String(body.creator || '');
  const name = String(body.name || '').trim();
  const symbol = String(body.symbol || '').trim();
  const logo = String(body.logo || '');
  const s = body.socials || {};
  if (!ADDR_RE.test(creator)) return bad('creator must be an address');
  // ⛔ 3-30: the coin's name becomes its game's name, and the ledger refuses one outside that range.
  if (name.length < 3 || name.length > 30) return bad('name must be 3-30 characters');
  if (symbol.length < 1 || symbol.length > 10) return bad('symbol must be 1-10 characters');
  if (logo.length > MAX_LOGO_URL) return bad('logo link is too long');
  if (!/^(ipfs:\/\/|https:\/\/)\S+$/.test(logo)) return bad('logo must be ipfs:// or https://');
  const description = String(body.description || '').trim();
  if (description.length > 500) return bad('description must be 500 characters or fewer');
  const websiteMode = ['none', 'coin', 'custom'].includes(body.websiteMode) ? body.websiteMode : 'none';
  const socials = { twitter: String(s.twitter || '').trim(), telegram: String(s.telegram || '').trim(), website: '' };
  if (websiteMode === 'custom') socials.website = String(s.website || '').trim();
  for (const k of ['twitter', 'telegram', 'website']) if (!oneLink(socials[k])) return bad(k + ' must be one full link');
  // ⚠️ Whitelisted, not trusted: they decide how the coin's bot spends money. Anything else falls back to the defaults.
  const withGame = body.withGame === true;
  const botChar = ['asap', 'stall', 'never'].includes(body.bot) ? body.bot : 'stall';
  const winningsPolicy = ['burn', 'pay_host', 'reinvest'].includes(body.winningsPolicy) ? body.winningsPolicy : 'pay_host';

  let id;
  for (let i = 0; i < 5 && (!id || readRecord(id)); i++) id = crypto.randomBytes(6).toString('hex');
  if (readRecord(id)) return bad('could not issue a launch id — try again', 500);
  // ⭐ "THIS COIN'S PAGE", keyed on the launch id: the coin's address is not known until its metadata is final.
  if (websiteMode === 'coin') socials.website = SITE + '/base/coin/' + id;

  // ⭐ The coin's bot, before anything is signed: it is the creator fee recipient named in the launch.
  let bot = null;
  if (withGame) {
    fs.mkdirSync(PENDING_BOTS, { recursive: true, mode: 0o700 });
    const key = generatePrivateKey();
    const account = privateKeyToAccount(key);
    // 0600 at creation and 'wx', as /launchpad/bnb-bot writes every coin bot's key.
    fs.writeFileSync(path.join(PENDING_BOTS, id + '.json'), JSON.stringify({
      launchId: id, chain: 'base', address: account.address, key, bot: botChar, winningsPolicy,
      createdAt: new Date().toISOString(),
    }, null, 2), { mode: 0o600, flag: 'wx' });
    bot = account.address;
  }

  const salt = toHex(crypto.randomBytes(32));
  // ⭐ The exact metadata the coin will carry: its address depends on every byte, so the page launches this string.
  const metadata = metadataOf({ description, socials });
  const rec = {
    id, chain: 'base', creator: getAddress(creator), name, symbol, logo, description, socials, metadata, websiteMode, salt,
    withGame, bot, botChar: withGame ? botChar : null, winningsPolicy: withGame ? winningsPolicy : null,
    status: 'prepared', preparedAt: new Date().toISOString(),
  };
  writeJson(fileFor(id), rec);
  // What the page must launch, exactly: the address depends on every byte of it.
  return Response.json({ id, salt, socials, description, metadata, feeRecipient: bot || getAddress(creator) });
}

/** The wallet returned the launch's hash: kept, so a page closed before the receipt can still be recovered. */
async function sent(body) {
  const id = String(body.id || '');
  const txHash = String(body.txHash || '');
  if (!ID_RE.test(id) || !TX_RE.test(txHash)) return bad('id and txHash are required');
  const rec = readRecord(id);
  if (!rec) return bad('no launch was prepared with that id', 404);
  if (rec.status === 'prepared' && !rec.launchTx) { rec.launchTx = txHash; writeJson(fileFor(id), rec); }
  return Response.json({ ok: true });
}

/**
 * Verify a launch transaction against its record and bind the record to the coin. { ok, error, status } — never throws
 * for a mismatch, so `unfinished` can use it on records whose page was closed.
 */
async function verifyAndBind(rec, txHash, waitMs = RECEIPT_WAIT_MS) {
  // ⚠️ WAITED FOR, not read once: the caller has just seen this transaction mined on ITS endpoint, and ours can be a
  //    block behind or rate-limited for a moment (2026-09-25: the wallet bot's first launch had its game record fail
  //    that way, and a retry a minute later went straight through). `unfinished` passes a short wait: its records are
  //    old, and one whose launch never mined must not hold the whole list.
  const rc = await pub.waitForTransactionReceipt({ hash: txHash, timeout: waitMs });
  const tx = await pub.getTransaction({ hash: txHash });
  if (rc.status !== 'success') return { error: 'that launch transaction did not succeed', status: 409 };
  if (getAddress(tx.from) !== getAddress(rec.creator)) return { error: 'that transaction was not sent by the recorded creator', status: 409 };
  if (getAddress(tx.to) !== FACTORY) return { error: 'that transaction is not a Clanker launch', status: 409 };
  let cfg;
  try {
    const d = decodeFunctionData({ abi: CLANKER_ABI, data: tx.input });
    if (d.functionName !== 'deployToken') throw new Error('not deployToken');
    cfg = d.args[0];
  } catch (_) { return { error: 'that transaction is not a Clanker launch', status: 409 }; }
  const recipient = getAddress(rec.withGame ? rec.bot : rec.creator);
  const tc = cfg.tokenConfig, pc = cfg.poolConfig, lc = cfg.lockerConfig;
  // ⛔ THE PROOF: our salt and metadata, exactly what the record holds, and our fixed terms.
  const same = tc.salt === rec.salt && tc.name === rec.name && tc.symbol === rec.symbol && tc.image === rec.logo
    && tc.metadata === rec.metadata && tc.context === CONTEXT && getAddress(tc.tokenAdmin) === getAddress(rec.creator)
    && BigInt(tc.originatingChainId) === 8453n
    && getAddress(pc.hook) === HOOK && getAddress(pc.pairedToken) === WETH && pc.poolData === POOL_DATA
    && getAddress(lc.locker) === LOCKER && lc.lockerData === LOCKER_DATA
    && lc.rewardRecipients.length === 1 && getAddress(lc.rewardRecipients[0]) === recipient
    // ⭐ The recipient is its own reward admin (lib/clanker deploymentConfig): the bot while a game plays, so nobody can
    //    steer the fees away from it; base-sweep hands both to the creator when the bot retires.
    && lc.rewardAdmins.length === 1 && getAddress(lc.rewardAdmins[0]) === recipient
    && lc.rewardBps.length === 1 && Number(lc.rewardBps[0]) === 10000
    // Extensions: none, or the dev buy alone, paying the creator. No vault, no airdrop, nothing taking supply.
    && cfg.extensionConfigs.every((e) => {
      if (getAddress(e.extension) !== DEV_BUY || Number(e.extensionBps) !== 0) return false;
      try { return getAddress(decodeAbiParameters(DEV_BUY_DATA, e.extensionData)[2]) === getAddress(rec.creator); } catch (_) { return false; }
    });
  if (!same) return { error: 'that launch does not match the prepared record', status: 409 };

  let token = null;
  for (const l of rc.logs) {
    if (getAddress(l.address) !== FACTORY) continue;
    try {
      const ev = decodeEventLog({ abi: CLANKER_ABI, data: l.data, topics: l.topics });
      if (ev.eventName === 'TokenCreated') token = getAddress(ev.args.tokenAddress);
    } catch (_) { /* another factory event */ }
  }
  if (!token) return { error: 'no TokenCreated in that transaction', status: 409 };
  // ⚠️ Read back until it shows: Base serves a receipt before its block is the endpoint's latest (2026-10-06), so the
  //    factory can still answer zeros for a coin it has just deployed.
  let di = null;
  for (let i = 0; i < 12; i++) {
    di = await pub.readContract({ address: FACTORY, abi: FACTORY_VIEW_ABI, functionName: 'deploymentInfoForToken', args: [token] }).catch(() => null);
    if (di && getAddress(di[0]) === token) break;
    await new Promise((r) => setTimeout(r, 750));
  }
  if (!di || getAddress(di[0]) !== token || getAddress(di[1]) !== HOOK || getAddress(di[2]) !== LOCKER) {
    return { error: 'Clanker does not list that coin with our hook and locker', status: 409 };
  }

  if (rec.token && rec.token !== token.toLowerCase()) return { error: 'this launch record is already bound to another coin', status: 409 };

  Object.assign(rec, {
    token: token.toLowerCase(), status: rec.status === 'prepared' ? 'launched' : rec.status,
    launchTx: txHash, launchedAt: rec.launchedAt || new Date().toISOString(),
  });
  writeJson(fileFor(rec.id), rec);
  writeJson(tokenFile(token), { id: rec.id });

  // ⭐ The coin exists: its bot's key moves into the runner's work queue, named by the coin as the runner expects.
  if (rec.withGame) {
    const pending = path.join(PENDING_BOTS, rec.id + '.json');
    const dest = path.join(BOTS, token.toLowerCase() + '.json');
    const e = readJson(pending);
    if (e && !fs.existsSync(dest)) {
      fs.mkdirSync(BOTS, { recursive: true, mode: 0o700 });
      const { launchId, ...rest } = e;
      fs.writeFileSync(dest, JSON.stringify({ token: token.toLowerCase(), ...rest, launchId }, null, 2), { mode: 0o600, flag: 'wx' });
      fs.unlinkSync(pending);
    }
  }
  return { ok: true };
}

async function launched(body) {
  const id = String(body.id || '');
  const txHash = String(body.txHash || '');
  if (!ID_RE.test(id) || !TX_RE.test(txHash)) return bad('id and txHash are required');
  const rec = readRecord(id);
  if (!rec) return bad('no launch was prepared with that id', 404);
  const v = await verifyAndBind(rec, txHash);
  if (!v.ok) return bad(v.error, v.status || 409);
  return Response.json(publicView(readRecord(id)));
}

const TIERING = new Set();   // one setFee per coin in flight; a second request waits for the answer instead of paying twice

async function tier(body) {
  const token = String(body.token || '');
  if (!ADDR_RE.test(token)) return bad('token is required');
  const rec = recordOfToken(token);
  // ⛔ THE PROOF: a record bound to this coin by `launched`, which checked our salt and terms on chain.
  if (!rec || !rec.token || rec.token !== token.toLowerCase()) return bad('this coin was not launched through our page, so it does not get the launch tier', 403);

  const current = Number(await pub.readContract({ address: FEE_TIERS, abi: TIERS_ABI, functionName: 'feeFor', args: [getAddress(token)] }));
  if (current === LAUNCH_TIER_BPS) {
    if (rec.tierBps !== LAUNCH_TIER_BPS) { rec.tierBps = LAUNCH_TIER_BPS; writeJson(fileFor(rec.id), rec); }
    return Response.json({ ok: true, bps: LAUNCH_TIER_BPS, already: true });
  }
  const key = process.env.BASE_TIER_KEY || process.env.ARC_TIER_KEY || '';
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) return bad('the 4% launch tier is not configured on this server yet (BASE_TIER_KEY)', 503);
  const account = privateKeyToAccount(key);
  const owner = getAddress(await pub.readContract({ address: FEE_TIERS, abi: TIERS_ABI, functionName: 'owner' }));
  if (owner !== account.address) return bad('the tier key on this server does not own the fee registry, so it cannot set the tier', 503);

  const k = token.toLowerCase();
  if (TIERING.has(k)) return bad('the tier for this coin is already being written — try again in a moment', 409);
  TIERING.add(k);
  try {
    const wallet = createWalletClient({ account, chain: baseChain, transport: fallback(RPCS.map((u) => http(u))) });
    const { request } = await pub.simulateContract({
      account, address: FEE_TIERS, abi: TIERS_ABI, functionName: 'setFee', args: [getAddress(token), BigInt(LAUNCH_TIER_BPS)] });
    const hash = await wallet.writeContract(request);
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 90_000 });
    if (r.status !== 'success') return bad('the tier transaction reverted', 502);
    // ⚠️ READ BACK UNTIL IT SHOWS (<= 15 s): Base serves the receipt before its block is the endpoint's latest, so the first
    //    read can still say 500 — 2026-10-06 the wallet launch of [test] base234 was told "the tier was not recorded" for a tier
    //    that landed 20 s before its game (game #3 charges 4%).
    let after = 0;
    for (let i = 0; i < 30; i++) {
      after = Number(await pub.readContract({ address: FEE_TIERS, abi: TIERS_ABI, functionName: 'feeFor', args: [getAddress(token)] }).catch(() => 0));
      if (after === LAUNCH_TIER_BPS) break;
      await new Promise((res) => setTimeout(res, 500));
    }
    if (after !== LAUNCH_TIER_BPS) return bad(`the registry reads ${after} after writing ${LAUNCH_TIER_BPS}`, 502);
    const fresh = recordOfToken(token) || rec;
    fresh.tierBps = LAUNCH_TIER_BPS; fresh.tierTx = hash;
    writeJson(fileFor(fresh.id), fresh);
    return Response.json({ ok: true, bps: LAUNCH_TIER_BPS, tx: hash });
  } finally {
    TIERING.delete(k);
  }
}

async function game(body) {
  const token = String(body.token || '');
  const txHash = String(body.txHash || '');
  if (!ADDR_RE.test(token) || !TX_RE.test(txHash)) return bad('token and txHash are required');
  if (!GAME) return bad('no Base game contract is configured on this server', 503);
  const rec = recordOfToken(token);
  if (!rec) return bad('no launch record for that coin', 404);
  // ⚠️ Waited for, as in verifyAndBind: a game recorded seconds after it was mined can still be a block ahead of us.
  const rc = await pub.waitForTransactionReceipt({ hash: txHash, timeout: RECEIPT_WAIT_MS });
  if (rc.status !== 'success') return bad('that game transaction did not succeed', 409);
  // ⭐ The game's id and coin come from its own GameCreated event, not from the request.
  for (const l of rc.logs) {
    if (getAddress(l.address) !== GAME) continue;
    try {
      const ev = decodeEventLog({ abi: GAME_ABI, data: l.data, topics: l.topics });
      if (ev.eventName !== 'GameCreated') continue;
      if (getAddress(ev.args.token) !== getAddress(token)) return bad('that game plays a different coin', 409);
      if (getAddress(ev.args.host) !== getAddress(rec.creator)) return bad('that game was hosted by someone else', 409);
      Object.assign(rec, { status: 'game', gameId: String(ev.args.gameId), gameTx: txHash, gameAt: new Date().toISOString() });
      writeJson(fileFor(rec.id), rec);
      return Response.json(publicView(rec));
    } catch (_) { /* another event from the game contract */ }
  }
  return bad('no GameCreated in that transaction', 409);
}

async function unfinished(url) {
  const creator = String(url.searchParams.get('creator') || '');
  if (!ADDR_RE.test(creator)) return bad('creator must be an address');
  let files = [];
  try { files = fs.readdirSync(RECORDS).filter((f) => /^[0-9a-f]{12}\.json$/.test(f)); } catch (_) { return Response.json({ launches: [] }); }
  const out = [];
  const dayAgo = Date.now() - 86_400_000;
  for (const f of files) {
    const rec = readJson(path.join(RECORDS, f));
    // An abandoned launch (its game never wanted: the bot retired, its fees and ETH handed back) is not unfinished.
    if (!rec || getAddress(rec.creator) !== getAddress(creator) || rec.status === 'game' || rec.status === 'abandoned' || !rec.withGame) continue;
    // ⚠️ A page closed right after signing never reports `launched`. A recent prepared record whose hash was kept
    //    (`sent`) is verified against the chain here, so that launch still comes back instead of being stranded.
    if (rec.status === 'prepared') {
      if (!rec.launchTx || Date.parse(rec.preparedAt) < dayAgo) continue;
      try {
        const v = await verifyAndBind(rec, rec.launchTx, 4_000);
        if (!v.ok) continue;
      } catch (_) { continue; }
    }
    out.push(publicView(readJson(path.join(RECORDS, f))));
  }
  out.sort((a, b) => String(b.launchedAt || '').localeCompare(String(a.launchedAt || '')));
  return Response.json({ launches: out });
}

const POSTS = { prepare, sent, launched, tier, game };

export async function POST(req, ctx) {
  const { action } = await ctx.params;
  const fn = POSTS[action];
  if (!fn) return bad('unknown action', 404);
  const read = await readSmallJson(req);   // ⛔ refused before it is parsed or stored: see lib/readSmallJson
  if (read.error) return bad(read.error, read.status);
  const body = read.body;
  try {
    return await fn(body || {});
  } catch (e) {
    return bad(String(e.shortMessage || e.message || e).split('\n')[0], 502);
  }
}

export async function GET(req, ctx) {
  const { action } = await ctx.params;
  const url = new URL(req.url);
  try {
    if (action === 'unfinished') return await unfinished(url);
    if (action === 'record') {
      const id = String(url.searchParams.get('id') || '');
      const token = String(url.searchParams.get('token') || '');
      const rec = ID_RE.test(id) ? readRecord(id) : ADDR_RE.test(token) ? recordOfToken(token) : undefined;
      if (rec === undefined) return bad('id or token is required');
      return rec ? Response.json(publicView(rec)) : bad('no launch record for that', 404);
    }
    if (action === 'bot') {
      const token = String(url.searchParams.get('token') || '');
      if (!ADDR_RE.test(token)) return bad('token is required');
      return Response.json(botOf(token) || { address: null });
    }
    if (action === 'status') {
      return Response.json({ tierConfigured: /^0x[0-9a-fA-F]{64}$/.test(process.env.BASE_TIER_KEY || process.env.ARC_TIER_KEY || ''), game: GAME, tierBps: LAUNCH_TIER_BPS });
    }
    return bad('unknown action', 404);
  } catch (e) {
    return bad(String(e.shortMessage || e.message || e).split('\n')[0], 502);
  }
}
