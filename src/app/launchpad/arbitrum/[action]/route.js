// ─────────────────────────────────────────────────────────────────────────────────────────────
// /launchpad/arbitrum/<action> — the server half of a launch on THE CRAZY GAME'S OWN LAUNCHPAD (TcgLaunchpad
// 0xb9Ea…2BC9 on ARBITRUM ONE, deployed 2026-11-26). Built 2026-11-25 for Clanker from /launchpad/base/[action];
// switched 2026-11-26 to our curve (Clanker's site dropped Arbitrum). Server-side only. Stage 1 (the coin alone) uses
// prepare, sent, launched and record; stage 2 (/launch/arbitrum with its game) uses all of them.
//
// ⭐ THE COIN'S BOT IS ITS FEE RECIPIENT, named in the launch itself (TcgLaunchpad.create's feeRecipient, fixed for
//    good): minted here by prepare before anything is signed, its key in pending-arbitrum/<id>.json until the coin
//    exists, then bots-arbitrum/<coin>.json, the coin bots' work queue. The launchpad credits it in ETH on every trade,
//    and claimFees(bot) pays it out (anyone may send that; the ETH only ever goes to the bot).
//
//   POST prepare     issue the launch id, write the website link and the coin's metadata, mint the bot
//   POST sent        the wallet returned the launch hash: remember it, so a closed page can still be recovered
//   POST launched    the launch landed: decoded from the chain, checked against the record, bound to the coin
//   POST tier        write the 4% launch tier for this coin, after proving it came through prepare
//   POST game        the game exists: verified on chain, record it
//   GET  unfinished  ?creator=0x…  launches that have no game yet, so a host can come back to one
//   GET  record      ?id=… or ?token=0x…   one launch record (nothing in it is secret)
//   GET  bot         ?token=0x…   the coin's bot: address, character, policy (NEVER the key)
//   GET  status      is the tier configured, which game contract, which launchpad
//   GET  trades      ?token=0x…   the coin's launch and every trade on its curve, for the coin page's chart
//
// ⭐ A LAUNCH ID, NOT THE COIN'S ADDRESS: "this coin's page" is written into the coin's metadata before the coin exists,
//    so it links by the launch id, and the coin page resolves it once the launch is bound.
//
// ⛔ THE RECORD IS THE PROOF. `launched` decodes TcgLaunchpad.create from the transaction and requires the recorded
//    creator as sender, exactly the recorded name, ticker, picture link and metadata, and the recorded fee recipient
//    (the bot, or the creator for a coin alone). The coin comes from the launchpad's own Created event, and its curve
//    must list the same creator and recipient. A coin that passes was launched through our page and nowhere else.
//    The one Clanker record from 2026-11-26 (FUTURE, fecfab844cf2) stays readable; `pad` tells the two kinds apart.
//
// ⚠️ THE TIER KEY OWNS NOTHING AND CAN BREAK NOTHING: FeeTiers.setFee only (0x05Caf3…, owned by 0xCdD6… on every
//    chain). Read from ARBITRUM_TIER_KEY or else ARC_TIER_KEY — never NEXT_PUBLIC_, never logged, never returned.
// ─────────────────────────────────────────────────────────────────────────────────────────────

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {
  createPublicClient, createWalletClient, defineChain, fallback, http, getAddress, decodeFunctionData, decodeEventLog,
} from 'viem';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import GAME_ABI from '@/lib/crazyGameAbi.json';
import { readSmallJson, MAX_LOGO_URL } from '@/lib/readSmallJson';
import LP_ABI from '@/lib/tcgLaunchpadAbi.json';

// ── Arbitrum, as deployed ────────────────────────────────────────────────────────────────────────────────────────
// ⚠️ lib/tcgLaunchpad.js and lib/bnbGame.js are client modules; what these routes touch is repeated here deliberately,
//    as in the Arc and Robinhood routes.
// ⭐ The second launchpad (deployer nonce 11, 2026-11-26): the one whose fee recipient can hand a coin's fees on, so the
//    coin's bot gives them to the launcher when the game ends. The first (0xb9Ea…2BC9) holds only the stage-1 test coin.
const LAUNCHPAD = getAddress(process.env.NEXT_PUBLIC_ARBITRUM_LAUNCHPAD || '0x86C1c691Aeb35aE338769578B7E177Df94b4DA29');
const FEE_TIERS = getAddress('0x05Caf3C40c45589d369319c89D353E72722A56a5');
const LAUNCH_TIER_BPS = 400;       // between the 5% default and WETH/USDC's curated 3%
const GAME = process.env.NEXT_PUBLIC_ARBITRUM_GAME_ADDRESS ? getAddress(process.env.NEXT_PUBLIC_ARBITRUM_GAME_ADDRESS) : null;

const RPCS = (process.env.NEXT_PUBLIC_ARBITRUM_RPC_URLS || 'https://arb1.arbitrum.io/rpc,https://arbitrum.drpc.org')
  .split(',').map((u) => u.trim()).filter(Boolean);
const arbChain = defineChain({
  id: 42161, name: 'Arbitrum One', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: RPCS } },
});
const pub = createPublicClient({ chain: arbChain, transport: fallback(RPCS.map((u) => http(u))) });
// How long a launch or game receipt is waited for before the call reports it could not be verified.
const RECEIPT_WAIT_MS = 30_000;

const INDEXER = path.join(os.homedir(), 'crazy_game_bnb', 'indexer');
const RECORDS = process.env.ARBITRUM_LAUNCH_RECORDS || path.join(INDEXER, 'launches-arbitrum');
// ⛔ The coin bots' work queue (stage 2): a key lands here only once its coin exists.
const BOTS = process.env.ARBITRUM_BOT_KEYSTORE || path.join(INDEXER, 'bots-arbitrum');
const PENDING_BOTS = path.join(path.dirname(BOTS), 'pending-arbitrum');
const SITE = (process.env.NEXT_PUBLIC_SITE_URL || 'https://thecrazygame.fun').replace(/\/+$/, '');

/** The metadata string a Clanker coin carries, in clanker.world's shape (lib/clanker.js metadataOf, the same bytes). */
function metadataOf({ description, socials }) {
  const urls = [];
  if (socials.website) urls.push({ platform: 'website', url: socials.website });
  if (socials.twitter) urls.push({ platform: 'x', url: socials.twitter });
  if (socials.telegram) urls.push({ platform: 'telegram', url: socials.telegram });
  return JSON.stringify({ description: description || '', socialMediaUrls: urls, auditUrls: [] });
}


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
  for (const dir of [BOTS, path.join(path.dirname(BOTS), 'retired-arbitrum')]) {
    const e = readJson(path.join(dir, String(token).toLowerCase() + '.json'));
    if (e && e.address) return { address: e.address, bot: e.bot || null, winningsPolicy: e.winningsPolicy || null, createdAt: e.createdAt || null };
  }
  return null;
}

const publicView = (r) => ({
  id: r.id, token: r.token || null, creator: r.creator, name: r.name, symbol: r.symbol, logo: r.logo,
  description: r.description || '', socials: r.socials, websiteMode: r.websiteMode, withGame: !!r.withGame,
  pad: r.pad || 'clanker', bot: r.bot || null, status: r.status, launchTx: r.launchTx || null, tierBps: r.tierBps || null, gameId: r.gameId || null,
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
  if (websiteMode === 'coin') socials.website = SITE + '/arbitrum/coin/' + id;
  // ⭐ The exact metadata the coin will carry, written into it for good: the page launches this string, and
  //    `launched` requires it byte for byte.
  const metadata = metadataOf({ description, socials });
  // ⛔ The launchpad's own limits (TcgLaunchpad.create: name ≤ 32 bytes, ticker ≤ 10, image ≤ 512, metadata ≤ 2048),
  //    checked before a bot is minted for a launch that could never land.
  const bytes = (x) => Buffer.byteLength(x, 'utf8');
  if (bytes(name) > 32 || bytes(symbol) > 10 || bytes(logo) > 512 || bytes(metadata) > 2048) {
    return bad('the name, ticker, picture link or description is too long for the launchpad (it counts bytes)');
  }

  // ⭐ The coin's bot, before anything is signed: it is the creator fee recipient named in the launch.
  let bot = null;
  if (withGame) {
    fs.mkdirSync(PENDING_BOTS, { recursive: true, mode: 0o700 });
    const key = generatePrivateKey();
    const account = privateKeyToAccount(key);
    // 0600 at creation and 'wx', as /launchpad/bnb-bot writes every coin bot's key.
    fs.writeFileSync(path.join(PENDING_BOTS, id + '.json'), JSON.stringify({
      launchId: id, chain: 'arbitrum', address: account.address, key, bot: botChar, winningsPolicy,
      createdAt: new Date().toISOString(),
    }, null, 2), { mode: 0o600, flag: 'wx' });
    bot = account.address;
  }

  const rec = {
    id, chain: 'arbitrum', pad: 'tcg', launchpad: LAUNCHPAD, creator: getAddress(creator), name, symbol, logo, description,
    socials, metadata, websiteMode,
    withGame, bot, botChar: withGame ? botChar : null, winningsPolicy: withGame ? winningsPolicy : null,
    status: 'prepared', preparedAt: new Date().toISOString(),
  };
  writeJson(fileFor(id), rec);
  // What the page must launch, exactly: the address depends on every byte of it.
  return Response.json({ id, socials, description, metadata, feeRecipient: bot || getAddress(creator), launchpad: LAUNCHPAD });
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
  if (rec.pad !== 'tcg') return { error: 'this record was prepared for a Clanker launch, which this page no longer makes', status: 409 };
  if (rec.launchpad && getAddress(rec.launchpad) !== LAUNCHPAD) return { error: 'this record was prepared for an earlier launchpad', status: 409 };
  if (!tx.to || getAddress(tx.to) !== LAUNCHPAD) return { error: 'that transaction is not a launch on our launchpad', status: 409 };
  let args;
  try {
    const d = decodeFunctionData({ abi: LP_ABI, data: tx.input });
    if (d.functionName !== 'create') throw new Error('not create');
    args = d.args;
  } catch (_) { return { error: 'that transaction is not a launch on our launchpad', status: 409 }; }
  const [name, symbol, image, metadata, feeRecipient] = args;
  const recipient = getAddress(rec.withGame ? rec.bot : rec.creator);
  // ⛔ THE PROOF: exactly what the record holds, and the recorded fee recipient, named outright (address(0) would mean
  //    "the sender" to the launchpad; the page never sends it).
  const same = name === rec.name && symbol === rec.symbol && image === rec.logo && metadata === rec.metadata
    && getAddress(feeRecipient) === recipient;
  if (!same) return { error: 'that launch does not match the prepared record', status: 409 };

  let token = null;
  for (const l of rc.logs) {
    if (getAddress(l.address) !== LAUNCHPAD) continue;
    try {
      const ev = decodeEventLog({ abi: LP_ABI, data: l.data, topics: l.topics });
      if (ev.eventName === 'Created' && getAddress(ev.args.creator) === getAddress(rec.creator)
        && getAddress(ev.args.feeRecipient) === recipient) token = getAddress(ev.args.token);
    } catch (_) { /* Trade, FeesClaimed */ }
  }
  if (!token) return { error: 'no Created event from our launchpad in that transaction', status: 409 };
  // ⚠️ Read back until it shows: an endpoint can serve a receipt before its block is the latest it answers for
  //    (Base 2026-10-06), and would then answer an empty curve for a coin that exists.
  let curve = null;
  for (let i = 0; i < 12; i++) {
    curve = await pub.readContract({ address: LAUNCHPAD, abi: LP_ABI, functionName: 'curveOf', args: [token] }).catch(() => null);
    if (curve && BigInt(curve.vToken) > 0n) break;
    await new Promise((r) => setTimeout(r, 750));
  }
  if (!curve || BigInt(curve.vToken) === 0n || getAddress(curve.feeRecipient) !== recipient
    || getAddress(curve.creator) !== getAddress(rec.creator)) {
    return { error: 'the launchpad does not list that coin with the recorded creator and fee recipient', status: 409 };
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
  const key = process.env.ARBITRUM_TIER_KEY || process.env.ARC_TIER_KEY || '';
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) return bad('the 4% launch tier is not configured on this server yet (ARBITRUM_TIER_KEY)', 503);
  const account = privateKeyToAccount(key);
  const owner = getAddress(await pub.readContract({ address: FEE_TIERS, abi: TIERS_ABI, functionName: 'owner' }));
  if (owner !== account.address) return bad('the tier key on this server does not own the fee registry, so it cannot set the tier', 503);

  const k = token.toLowerCase();
  if (TIERING.has(k)) return bad('the tier for this coin is already being written — try again in a moment', 409);
  TIERING.add(k);
  try {
    const wallet = createWalletClient({ account, chain: arbChain, transport: fallback(RPCS.map((u) => http(u))) });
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
  if (!GAME) return bad('no Arbitrum game contract is configured on this server', 503);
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

// ── trades: the coin page's chart ────────────────────────────────────────────────────────────────────────────────
// ⭐ ONE SCAN FOR EVERY COIN, in memory and on disk (launches-arbitrum/trades-cache.json): the launchpad's Created and
//    Trade events from its deploy block, in 50,000-block windows from arb1 (its address-filtered limit; drpc's is ~100
//    blocks, so it is no fallback here), each with its block's time. A request rescans at most every 3 s, concurrent
//    requests share one scan, and a failed scan answers from what is already read (stale: true).
// ⭐ IN DOLLARS AT THE TIME (operator 2026-11-26: "Chart has to be against USD - it's an industry standard"): every
//    launch and trade carries the ETH/USD price IN FORCE AT ITS BLOCK, the last AnswerUpdated of Chainlink's ETH/USD
//    aggregator at or before it (measured: an update every ~90 s, the longest gap 11.5 min). Both are read in the same
//    windows and merged in block order, so a trade never gets a later price. The first window reads the feed from
//    10,000 blocks (~40 min) earlier, so the launchpad's first trade already has a price.
// ⚠️ THE CURSOR MOVES ONLY PAST A WINDOW READ IN FULL, times and prices included, so a window that fails is read again
//    whole and nothing is counted twice.
// ⚠️ The proxy's aggregator is read once per scan: if Chainlink swaps it, a window spanning the swap reads the new one
//    only. A trade with no price (usd null) is drawn at today's price on the page.
const TRADES_CACHE_V = 2;       // what the cache holds changed (v2: prices): another version is rescanned from the start
// A block just BEFORE the second launchpad's deploy (read 2026-11-26): nothing of it can be older.
const LAUNCHPAD_FROM_BLOCK = BigInt(process.env.ARBITRUM_LAUNCHPAD_FROM_BLOCK || '527760757');
const LOG_WINDOW = 50_000n;
const FEED_LEAD = 10_000n;
const logsPub = createPublicClient({ chain: arbChain, transport: http(process.env.ARBITRUM_LOGS_RPC_URL || 'https://arb1.arbitrum.io/rpc') });
const TRADES_FILE = path.join(RECORDS, 'trades-cache.json');
const TRADES_MAX = 2000;        // the newest this many per coin go to the page
const ETH_USD_FEED = getAddress('0x639Fe6ab55C921f74e7fac1ee960C0B6293ba612');   // Chainlink ETH/USD proxy, 8 decimals
const FEED_ABI = [
  {
    type: 'function', name: 'latestRoundData', stateMutability: 'view', inputs: [], outputs: [
      { name: 'roundId', type: 'uint80' }, { name: 'answer', type: 'int256' }, { name: 'startedAt', type: 'uint256' },
      { name: 'updatedAt', type: 'uint256' }, { name: 'answeredInRound', type: 'uint80' }],
  },
  { type: 'function', name: 'aggregator', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
];
const ANSWER_UPDATED = {
  type: 'event', name: 'AnswerUpdated', inputs: [
    { name: 'current', type: 'int256', indexed: true }, { name: 'roundId', type: 'uint256', indexed: true },
    { name: 'updatedAt', type: 'uint256', indexed: false }],
};
let TR = null;          // { v, launchpad, cursor, created: { coin: {...} }, trades: { coin: [...] }, price }
let TR_SCAN = null;     // the scan in flight
let TR_AT = 0;          // when the last scan ended
let TR_SAVED = 0;
const USD = { at: 0, value: null };

function tradeState() {
  if (TR) return TR;
  const j = readJson(TRADES_FILE);
  TR = j && j.v === TRADES_CACHE_V && j.launchpad === LAUNCHPAD && /^\d+$/.test(String(j.cursor))
    ? j : { v: TRADES_CACHE_V, launchpad: LAUNCHPAD, cursor: String(LAUNCHPAD_FROM_BLOCK - 1n), created: {}, trades: {}, price: null };
  return TR;
}

const byBlock = (a, b) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1);

async function scanTrades() {
  const st = tradeState();
  const [head, agg] = await Promise.all([
    logsPub.getBlockNumber(),
    logsPub.readContract({ address: ETH_USD_FEED, abi: FEED_ABI, functionName: 'aggregator' }),
  ]);
  let from = BigInt(st.cursor) + 1n;
  let found = 0;
  while (from <= head) {
    const to = from + LOG_WINDOW - 1n > head ? head : from + LOG_WINDOW - 1n;
    const [lpLogs, feedLogs] = await Promise.all([
      logsPub.getContractEvents({ address: LAUNCHPAD, abi: LP_ABI, fromBlock: from, toBlock: to }),
      logsPub.getLogs({ address: agg, event: ANSWER_UPDATED, fromBlock: from === LAUNCHPAD_FROM_BLOCK ? from - FEED_LEAD : from, toBlock: to }),
    ]);
    const logs = lpLogs.filter((l) => l.eventName === 'Created' || l.eventName === 'Trade');
    const blocks = [...new Set(logs.map((l) => l.blockNumber))];
    const times = new Map();
    for (let i = 0; i < blocks.length; i += 10) {
      const part = blocks.slice(i, i + 10);
      const got = await Promise.all(part.map((b) => logsPub.getBlock({ blockNumber: b })));
      got.forEach((b, j) => times.set(part[j], Number(b.timestamp)));
    }
    // ⛔ Nothing below awaits: the window is applied whole or not at all.
    let price = st.price;
    for (const l of [...feedLogs.map((x) => ({ ...x, feed: true })), ...logs].sort(byBlock)) {
      if (l.feed) {
        const usd = Number(l.args.current) / 1e8;
        if (usd > 0) price = { usd, t: Number(l.args.updatedAt), block: String(l.blockNumber) };
        continue;
      }
      const a = l.args;
      const k = String(a.token).toLowerCase();
      const t = times.get(l.blockNumber);
      const usd = price ? price.usd : null;
      if (l.eventName === 'Created') {
        st.created[k] = { block: String(l.blockNumber), t, tx: l.transactionHash, usd };
      } else {
        (st.trades[k] = st.trades[k] || []).push({
          b: String(l.blockNumber), li: l.logIndex, t, tx: l.transactionHash, who: a.trader, buy: a.isBuy,
          eth: String(a.ethAmount), tok: String(a.tokenAmount), vEth: String(a.vEth), vTok: String(a.vToken), usd,
        });
      }
    }
    st.price = price;
    found += logs.length;
    st.cursor = String(to);
    from = to + 1n;
  }
  if (found || Date.now() - TR_SAVED > 300_000) { writeJson(TRADES_FILE, st); TR_SAVED = Date.now(); }
}

/** Today's ETH/USD, for the chart's last step: cached 60 s; null if the feed is unreachable or stale. */
async function ethUsd() {
  if (Date.now() - USD.at < 60_000) return USD.value;
  USD.at = Date.now();
  try {
    const r = await pub.readContract({ address: ETH_USD_FEED, abi: FEED_ABI, functionName: 'latestRoundData' });
    // Older than a day = not a price to show (the feed's heartbeat is ~30 min).
    USD.value = Number(r[1]) > 0 && Date.now() / 1000 - Number(r[3]) < 86_400 ? Number(r[1]) / 1e8 : null;
  } catch (_) { /* keep the last one */ }
  return USD.value;
}

async function trades(url) {
  const token = String(url.searchParams.get('token') || '').toLowerCase();
  if (!ADDR_RE.test(token)) return bad('token is required');
  let stale = false;
  if (Date.now() - TR_AT > 3000 || TR_SCAN) {
    if (!TR_SCAN) TR_SCAN = scanTrades().finally(() => { TR_AT = Date.now(); TR_SCAN = null; });
    try { await TR_SCAN; } catch (_) { stale = true; }
  }
  const st = tradeState();
  const list = st.trades[token] || [];
  return Response.json({
    token, launchpad: LAUNCHPAD, created: st.created[token] || null, trades: list.slice(-TRADES_MAX), total: list.length,
    scannedTo: st.cursor, now: Math.floor(Date.now() / 1000), stale, ethUsd: await ethUsd(),
  });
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
    if (action === 'trades') return await trades(url);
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
      return Response.json({ tierConfigured: /^0x[0-9a-fA-F]{64}$/.test(process.env.ARBITRUM_TIER_KEY || process.env.ARC_TIER_KEY || ''), game: GAME, tierBps: LAUNCH_TIER_BPS, launchpad: LAUNCHPAD });
    }
    return bad('unknown action', 404);
  } catch (e) {
    return bad(String(e.shortMessage || e.message || e).split('\n')[0], 502);
  }
}
