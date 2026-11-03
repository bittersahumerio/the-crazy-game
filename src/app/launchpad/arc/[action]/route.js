// ─────────────────────────────────────────────────────────────────────────────────────────────
// /launchpad/arc/<action> — the server half of an Arc launch that ends in a game. Server-side only.
//
//   POST prepare     issue the launch salt and PREDICT the coin, and write the launch record
//   POST launched    the launch landed: verified on chain, record the anti-snipe deadline
//   POST tier        write the 4% launch tier for this coin, after proving it came through prepare
//   POST game        the game exists: verified on chain, record it
//   GET  unfinished  ?creator=0x…  launches that have no game yet, so a host can come back to one
//   GET  record      ?token=0x…    one launch record (nothing in it is secret)
//
// ⭐ WHY HERE AND NOT THE BACKEND. The backend has no EVM library, and this server already does EVM key
//    work beside this file (/launchpad/bnb-bot mints coin bots into ~/crazy_game_bnb/indexer/bots-arc).
//    The records live next to that keystore, so the Arc bot runner reads the launch and the bot's key
//    from the same place.
//
// ⛔⛔ THE 4% TIER IS GRANTED ON PROOF, NOT ON REQUEST. Any TOLLY coin asking for it would get it otherwise.
//     `prepare` draws the salt HERE and predicts the coin's address from (creator, name, symbol, meta,
//     salt) BEFORE anything is signed, and the record is filed under that predicted address. A coin at
//     that address, created by that creator, could only have been launched with that salt — so `tier`
//     needs nothing re-derived: the file existing, and the pad naming the same creator, is the proof.
//     (Re-predicting after launch would not work anyway: the pad walks the salt past taken addresses.)
//
// ⚠️ THE TIER KEY OWNS NOTHING AND CAN BREAK NOTHING. It can call FeeTiers.setFee, and CrazyGame clamps
//    whatever the registry says into [300, 500) and snapshots it into each game at creation. The worst a
//    stolen copy does is discount a game that does not exist yet. It is read from ARC_TIER_KEY in this
//    server's environment — never NEXT_PUBLIC_, never logged, never returned.
// ─────────────────────────────────────────────────────────────────────────────────────────────
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {
  createPublicClient, createWalletClient, defineChain, fallback, http, getAddress, toHex,
  encodeFunctionData, decodeFunctionResult, decodeEventLog, zeroAddress,
} from 'viem';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import GAME_ABI from '@/lib/crazyGameAbi.json';
import { readSmallJson, MAX_LOGO_URL } from '@/lib/readSmallJson';

// ── Arc, as measured ─────────────────────────────────────────────────────────────────────────
// ⚠️ lib/bnbGame.js and lib/tolly.js are client modules; the addresses are repeated here deliberately and
//    kept to exactly what these routes touch. They are Arc mainnet constants, verified on chain.
const PAD = getAddress('0xCAD7ee36Ac193BF2Eddb7B3E2736C5bdB8269C8B');
const FEE_TIERS = getAddress('0x05Caf3C40c45589d369319c89D353E72722A56a5');
const LAUNCH_TIER_BPS = 400;   // between the 5% default and USDC's curated 3%
const GAME = process.env.NEXT_PUBLIC_ARC_GAME_ADDRESS ? getAddress(process.env.NEXT_PUBLIC_ARC_GAME_ADDRESS) : null;

const RPCS = (process.env.NEXT_PUBLIC_ARC_RPC_URLS || 'https://rpc.mainnet.arc.io,https://arc.drpc.org')
  .split(',').map((u) => u.trim()).filter(Boolean);
const arc = defineChain({
  id: 5042, name: 'Arc', nativeCurrency: { name: 'USDC', symbol: 'USDC', decimals: 18 },
  rpcUrls: { default: { http: RPCS } },
});
const pub = createPublicClient({ chain: arc, transport: fallback(RPCS.map((u) => http(u))) });

const RECORDS = process.env.ARC_LAUNCH_RECORDS
  || path.join(os.homedir(), 'crazy_game_bnb', 'indexer', 'launches-arc');
const BOTS = process.env.ARC_BOT_KEYSTORE
  || path.join(os.homedir(), 'crazy_game_bnb', 'indexer', 'bots-arc');
// ⛔ NOT inside bots-arc: that directory is the bot runner's work queue of COINS.
const ROUTERS = process.env.ARC_ROUTER_KEYSTORE
  || path.join(os.homedir(), 'crazy_game_bnb', 'indexer', 'routers-arc');
const LOCKER = getAddress('0xE20E4297759597Da75c8998EE76Ec900600aD920');
const LOCKER_ABI = [{ type: 'function', name: 'payoutOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'address' }] }];

const PAD_ABI = [
  { type: 'function', name: 'createToken', stateMutability: 'nonpayable',
    inputs: [{ name: 'name', type: 'string' }, { name: 'symbol', type: 'string' },
      { name: 'meta', type: 'tuple', components: [{ name: 'imageURI', type: 'string' }, { name: 'website', type: 'string' },
        { name: 'twitter', type: 'string' }, { name: 'telegram', type: 'string' }] },
      { name: 'salt', type: 'bytes32' }, { name: 'devBuyQuote', type: 'uint256' }],
    outputs: [{ name: 'token', type: 'address' }] },
  { type: 'function', name: 'tokens', stateMutability: 'view', inputs: [{ type: 'address' }],
    outputs: [{ name: 'creator', type: 'address' }, { name: 'pool', type: 'address' }, { name: 'lpTokenId', type: 'uint256' }] },
];
const TOKEN_ABI = [{ type: 'function', name: 'antiSnipeDeadline', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] }];
const TIERS_ABI = [
  { type: 'function', name: 'setFee', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [] },
  { type: 'function', name: 'feeFor', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'owner', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
];

const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const TX_RE = /^0x[0-9a-fA-F]{64}$/;
const bad = (msg, status = 400) => Response.json({ error: msg }, { status });

// ── records ──────────────────────────────────────────────────────────────────────────────────
const fileFor = (token) => path.join(RECORDS, String(token).toLowerCase() + '.json');

function readRecord(token) {
  try { return JSON.parse(fs.readFileSync(fileFor(token), 'utf8')); } catch (_) { return null; }
}

/** Atomic: a record half-written by a crash would be a launch nobody can resume. Temp file, then rename. */
function writeRecord(rec) {
  fs.mkdirSync(RECORDS, { recursive: true, mode: 0o700 });
  const file = fileFor(rec.token);
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(rec, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** The bot's ADDRESS, if one was minted for this coin. Never the key. */
function botAddressOf(token) {
  for (const dir of [BOTS, path.join(path.dirname(BOTS), 'retired-arc')]) {
    try {
      const e = JSON.parse(fs.readFileSync(path.join(dir, String(token).toLowerCase() + '.json'), 'utf8'));
      if (e && e.address) return e.address;
    } catch (_) { /* not there */ }
  }
  return null;
}

const publicView = (r) => ({
  token: r.token, creator: r.creator, name: r.name, symbol: r.symbol, imageURI: (r.meta && r.meta.imageURI) || '',
  description: r.description || '',
  status: r.status, deadline: r.deadline || null, launchTx: r.launchTx || null,
  tierBps: r.tierBps || null, gameId: r.gameId || null, bot: botAddressOf(r.token),
  preparedAt: r.preparedAt, launchedAt: r.launchedAt || null,
});

// ⚠️ Reachable without a browser secret, like /launchpad/bnb-bot, and prepare costs an RPC call and a
//    file. Same answer as that route: cap the rate.
const HITS = [];
function limited(max = 12, windowMs = 60_000) {
  const now = Date.now();
  while (HITS.length && now - HITS[0] > windowMs) HITS.shift();
  if (HITS.length >= max) return true;
  HITS.push(now);
  return false;
}

// ── on-chain proof ───────────────────────────────────────────────────────────────────────────
async function creatorOnChain(token) {
  const [creator] = await pub.readContract({ address: PAD, abi: PAD_ABI, functionName: 'tokens', args: [getAddress(token)] });
  return getAddress(creator) === zeroAddress ? null : getAddress(creator);
}

function recordsOfCreator(creator) {
  let files = [];
  try { files = fs.readdirSync(RECORDS).filter((f) => f.endsWith('.json')); } catch (_) { return []; }
  const out = [];
  for (const f of files) {
    try {
      const r = JSON.parse(fs.readFileSync(path.join(RECORDS, f), 'utf8'));
      if (r && getAddress(r.creator) === getAddress(creator)) out.push(r);
    } catch (_) { /* skip */ }
  }
  return out;
}

/** The creator's router ADDRESS, if one exists. Never the key. */
function routerOf(creator) {
  try {
    const e = JSON.parse(fs.readFileSync(path.join(ROUTERS, String(creator).toLowerCase() + '.json'), 'utf8'));
    return e && e.address ? e.address : null;
  } catch (_) { return null; }
}

// ── actions ──────────────────────────────────────────────────────────────────────────────────
async function prepare(body) {
  if (limited()) return bad('too many launches being prepared — wait a minute', 429);
  const creator = String(body.creator || '');
  const name = String(body.name || '').trim();
  const symbol = String(body.symbol || '').trim();
  const m = body.meta || {};
  if (!ADDR_RE.test(creator)) return bad('creator must be an address');
  // ⛔ 3-30: the coin's name becomes its game's name, and the ledger refuses one outside that range.
  if (name.length < 3 || name.length > 30) return bad('name must be 3-30 characters');
  if (symbol.length < 1 || symbol.length > 10) return bad('symbol must be 1-10 characters');
  const meta = {
    imageURI: String(m.imageURI || ''), website: String(m.website || ''),
    twitter: String(m.twitter || ''), telegram: String(m.telegram || ''),
  };
  if (meta.imageURI.length > MAX_LOGO_URL) return bad('imageURI link is too long');
  if (!/^(ipfs:\/\/|https:\/\/)\S+$/.test(meta.imageURI)) return bad('imageURI must be ipfs:// or https://');
  for (const k of ['website', 'twitter', 'telegram']) if (meta[k].length > 200) return bad(k + ' is too long');
  // ⚠️ TOLLY stores no description, so it lives in this record and on our coin and game pages. Solana's limit.
  const description = String(body.description || '').trim();
  if (description.length > 500) return bad('description must be 500 characters or fewer');

  const salt = toHex(crypto.randomBytes(32));
  const { data } = await pub.call({
    account: getAddress(creator), to: PAD,
    data: encodeFunctionData({ abi: PAD_ABI, functionName: 'createToken', args: [name, symbol, meta, salt, 0n] }),
  });
  const token = getAddress(decodeFunctionResult({ abi: PAD_ABI, functionName: 'createToken', data })).toLowerCase();
  if (readRecord(token)) return bad('that address already has a launch record — prepare again', 409);
  // ⭐ "THIS COIN'S PAGE": written here because only now is the address known. The address does not depend on
  //    the metadata (measured 2026-09-16), so adding the link cannot move it; the page re-predicts to confirm.
  if (body.websiteMode === 'coin') {
    meta.website = (process.env.NEXT_PUBLIC_SITE_URL || 'https://thecrazygame.fun').replace(/\/+$/, '') + '/arc/coin/' + token;
  }

  // withGame: a deliberately coin-only launch is not a launch "missing its game", so unfinished skips it.
  const rec = { token, chain: 'arc', creator: getAddress(creator), name, symbol, description, meta, salt, withGame: body.withGame !== false, status: 'prepared', preparedAt: new Date().toISOString() };
  writeRecord(rec);
  // The final metadata goes back, so the page launches exactly what the record holds.
  return Response.json({ token: getAddress(token), salt, meta });
}

async function launched(body) {
  const token = String(body.token || '');
  const txHash = String(body.txHash || '');
  if (!ADDR_RE.test(token) || !TX_RE.test(txHash)) return bad('token and txHash are required');
  const rec = readRecord(token);
  if (!rec) return bad('no launch was prepared for that coin', 404);

  const [rc, tx] = await Promise.all([pub.getTransactionReceipt({ hash: txHash }), pub.getTransaction({ hash: txHash })]);
  if (rc.status !== 'success') return bad('that launch transaction did not succeed', 409);
  if (getAddress(tx.from) !== getAddress(rec.creator) || getAddress(tx.to) !== PAD) {
    return bad('that transaction is not this creator launching on TOLLY', 409);
  }
  const creator = await creatorOnChain(token);
  if (!creator || creator !== getAddress(rec.creator)) return bad('the pad does not show this creator launching that coin', 409);

  let deadline = null;
  try { deadline = Number(await pub.readContract({ address: getAddress(token), abi: TOKEN_ABI, functionName: 'antiSnipeDeadline' })); } catch (_) {}
  if (rec.status === 'prepared') rec.status = 'launched';
  Object.assign(rec, { launchTx: txHash, launchedAt: rec.launchedAt || new Date().toISOString(), deadline });
  writeRecord(rec);
  return Response.json(publicView(rec));
}

const TIERING = new Set();   // one setFee per coin in flight; a second request waits for the answer instead of paying twice

async function tier(body) {
  const token = String(body.token || '');
  if (!ADDR_RE.test(token)) return bad('token is required');
  const rec = readRecord(token);
  // ⛔ THE PROOF: a record filed under this address by prepare, and the pad naming the same creator.
  if (!rec) return bad('this coin was not launched through our page, so it does not get the launch tier', 403);
  const creator = await creatorOnChain(token);
  if (!creator || creator !== getAddress(rec.creator)) return bad('this coin has not launched yet, or not by the recorded creator', 409);

  const current = Number(await pub.readContract({ address: FEE_TIERS, abi: TIERS_ABI, functionName: 'feeFor', args: [getAddress(token)] }));
  if (current === LAUNCH_TIER_BPS) {
    if (rec.tierBps !== LAUNCH_TIER_BPS) { rec.tierBps = LAUNCH_TIER_BPS; writeRecord(rec); }
    return Response.json({ ok: true, bps: LAUNCH_TIER_BPS, already: true });
  }

  const key = process.env.ARC_TIER_KEY || '';
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) {
    return bad('the 4% launch tier is not configured on this server yet (ARC_TIER_KEY)', 503);
  }
  const account = privateKeyToAccount(key);
  const owner = getAddress(await pub.readContract({ address: FEE_TIERS, abi: TIERS_ABI, functionName: 'owner' }));
  if (owner !== account.address) {
    return bad('the tier key on this server does not own the fee registry, so it cannot set the tier', 503);
  }

  const k = token.toLowerCase();
  if (TIERING.has(k)) return bad('the tier for this coin is already being written — try again in a moment', 409);
  TIERING.add(k);
  try {
    const wallet = createWalletClient({ account, chain: arc, transport: fallback(RPCS.map((u) => http(u))) });
    const { request } = await pub.simulateContract({
      account, address: FEE_TIERS, abi: TIERS_ABI, functionName: 'setFee', args: [getAddress(token), BigInt(LAUNCH_TIER_BPS)] });
    const hash = await wallet.writeContract(request);
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 90_000 });
    if (r.status !== 'success') return bad('the tier transaction reverted', 502);
    const after = Number(await pub.readContract({ address: FEE_TIERS, abi: TIERS_ABI, functionName: 'feeFor', args: [getAddress(token)] }));
    if (after !== LAUNCH_TIER_BPS) return bad(`the registry reads ${after} after writing ${LAUNCH_TIER_BPS}`, 502);
    const fresh = readRecord(token) || rec;
    fresh.tierBps = LAUNCH_TIER_BPS; fresh.tierTx = hash;
    writeRecord(fresh);
    return Response.json({ ok: true, bps: LAUNCH_TIER_BPS, tx: hash });
  } finally {
    TIERING.delete(k);
  }
}

async function game(body) {
  const token = String(body.token || '');
  const txHash = String(body.txHash || '');
  if (!ADDR_RE.test(token) || !TX_RE.test(txHash)) return bad('token and txHash are required');
  if (!GAME) return bad('no Arc game contract is configured on this server', 503);
  const rec = readRecord(token);
  if (!rec) return bad('no launch record for that coin', 404);
  const rc = await pub.getTransactionReceipt({ hash: txHash });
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
      writeRecord(rec);
      return Response.json(publicView(rec));
    } catch (_) { /* another event from the game contract */ }
  }
  return bad('no GameCreated in that transaction', 409);
}

async function unfinished(url) {
  const creator = String(url.searchParams.get('creator') || '');
  if (!ADDR_RE.test(creator)) return bad('creator must be an address');
  let files = [];
  try { files = fs.readdirSync(RECORDS).filter((f) => f.endsWith('.json')); } catch (_) { return Response.json({ launches: [] }); }
  const out = [];
  const dayAgo = Date.now() - 86_400_000;
  for (const f of files) {
    let rec;
    try { rec = JSON.parse(fs.readFileSync(path.join(RECORDS, f), 'utf8')); } catch (_) { continue; }
    if (!rec || getAddress(rec.creator) !== getAddress(creator) || rec.status === 'game' || rec.withGame === false) continue;
    // ⚠️ A page closed right after signing never reports `launched`. Recent prepared records are
    //    checked against the pad, so that launch still comes back instead of being stranded.
    if (rec.status === 'prepared') {
      if (Date.parse(rec.preparedAt) < dayAgo) continue;
      try {
        const onChain = await creatorOnChain(rec.token);
        if (!onChain || onChain !== getAddress(rec.creator)) continue;
        let deadline = null;
        try { deadline = Number(await pub.readContract({ address: getAddress(rec.token), abi: TOKEN_ABI, functionName: 'antiSnipeDeadline' })); } catch (_) {}
        Object.assign(rec, { status: 'launched', launchedAt: new Date().toISOString(), deadline });
        writeRecord(rec);
      } catch (_) { continue; }
    }
    out.push(publicView(rec));
  }
  out.sort((a, b) => String(b.launchedAt || '').localeCompare(String(a.launchedAt || '')));
  return Response.json({ launches: out });
}

// ── dispatch ─────────────────────────────────────────────────────────────────────────────────
async function router(body) {
  const creator = String(body.creator || '');
  if (!ADDR_RE.test(creator)) return bad('creator must be an address');
  const existing = routerOf(creator);
  if (existing) return Response.json({ address: existing, minted: false });
  // ⚠️ Only for a creator who has prepared a launch that wants a game: no record, no key.
  if (!recordsOfCreator(creator).some((r) => r.withGame !== false)) {
    return bad('a fee router is only created for a creator launching a coin with a game', 403);
  }
  if (limited()) return bad('too many requests — wait a minute', 429);
  fs.mkdirSync(ROUTERS, { recursive: true, mode: 0o700 });
  const key = generatePrivateKey();
  const account = privateKeyToAccount(key);
  const file = path.join(ROUTERS, creator.toLowerCase() + '.json');
  try {
    // 0600 at creation and 'wx': the same rules as a coin bot's key, for the same reasons.
    fs.writeFileSync(file, JSON.stringify({
      creator: getAddress(creator), chain: 'arc', role: 'fee-router', address: account.address, key,
      createdAt: new Date().toISOString(),
    }, null, 2), { mode: 0o600, flag: 'wx' });
    return Response.json({ address: account.address, minted: true });
  } catch (e) {
    const raced = routerOf(creator);
    if (raced) return Response.json({ address: raced, minted: false });
    return bad('could not create a fee router: ' + (e.message || String(e)), 500);
  }
}

const POSTS = { prepare, launched, tier, game, router };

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
      const token = String(url.searchParams.get('token') || '');
      if (!ADDR_RE.test(token)) return bad('token is required');
      const rec = readRecord(token);
      return rec ? Response.json(publicView(rec)) : bad('no launch record for that coin', 404);
    }
    if (action === 'payout') {
      const creator = String(url.searchParams.get('creator') || '');
      if (!ADDR_RE.test(creator)) return bad('creator must be an address');
      const r = routerOf(creator);
      const payout = getAddress(await pub.readContract({ address: LOCKER, abi: LOCKER_ABI, functionName: 'payoutOf', args: [getAddress(creator)] }));
      return Response.json({ router: r, payout, pointsAtRouter: !!r && payout === getAddress(r) });
    }
    if (action === 'status') {
      return Response.json({ tierConfigured: /^0x[0-9a-fA-F]{64}$/.test(process.env.ARC_TIER_KEY || ''), game: GAME, tierBps: LAUNCH_TIER_BPS });
    }
    return bad('unknown action', 404);
  } catch (e) {
    return bad(String(e.shortMessage || e.message || e).split('\n')[0], 502);
  }
}
