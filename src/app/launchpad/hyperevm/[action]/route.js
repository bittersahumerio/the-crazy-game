// ─────────────────────────────────────────────────────────────────────────────────────────────
// /launchpad/hyperevm/<action> — the server half of a Signal launch WITH ITS GAME on HyperEVM. /launchpad/base/[action]
// as it is today (every fix it carries kept), changed where Signal differs. Server-side only.
//
// ⭐⭐ ON SIGNAL THE COIN'S BOT ITSELF SENDS THE LAUNCH. Signal pays the launcher's share of every trade's fee (70% of
//     what its locker collects) to whoever sent open(), pushed on each collect, and that can never be changed (traced on
//     chain 2026-10-08: the share lands on the Born event's creator). The game's design needs the coin's bot to hold those
//     fees while it plays, so the BOT is the launcher:
//
//   POST prepare     mint the bot, write the record and the coin's metadata, say how much HYPE the bot needs
//   (the host's wallet funds the bot: first buy + gas seed + fuel, one transfer)
//   POST launch      the bot sends Signal's open() with the first buy, from the record; bound to the coin by its Born event
//   POST deliver     once Signal's keeper has opened the pool and filled the first buy, the bot hands those coins to the
//                    host: they are the game's pot, hosted from the host's own wallet as on every chain here
//   POST tier        write the 4% launch tier for this coin, after proving it came through prepare
//   POST game        the game exists: verified on chain, record it
//   GET  unfinished  ?creator=0x…  launches that have no game yet
//   GET  record      ?id=… or ?token=0x…
//   GET  bot         ?token=0x…   the coin's bot (NEVER the key)
//   GET  status      is the tier configured, which game contract
//
// ⛔ THE BOT'S KEY never leaves this server: pending-hyperevm/<id>.json until the coin exists, then bots-hyperevm/<coin>.json,
//    the coin-bot runner's queue. Every send is simulated first; open() is sent at most once per record (a lock and the
//    record's own launchTx), and a launch whose answer was lost is recovered from that hash, never re-sent.
// ⚠️ THE TIER KEY OWNS NOTHING AND CAN BREAK NOTHING: FeeTiers.setFee only (0x5641…004B here, owned by 0xCdD6… as on every
//    chain). Read from HYPEREVM_TIER_KEY, else BASE_TIER_KEY, else ARC_TIER_KEY — never NEXT_PUBLIC_, never logged.
// ─────────────────────────────────────────────────────────────────────────────────────────────

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {
  createPublicClient, createWalletClient, defineChain, fallback, http, getAddress, decodeEventLog, keccak256, toBytes,
  encodeAbiParameters, parseAbiParameters, parseAbi,
} from 'viem';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import GAME_ABI from '@/lib/crazyGameAbi.json';
import { readSmallJson, MAX_LOGO_URL } from '@/lib/readSmallJson';

// ── HyperEVM and Signal, as measured (lib/signal.js is a client module; what this touches is repeated here) ───────
const PAD = getAddress('0x6bfd6c6b7225985d01d4acf02575c2226cc1f531');
const PROJECTX_FACTORY = getAddress('0xFF7B3E8C00e57ea31477c32A5B52a58Eea47b072');
const WHYPE = getAddress('0x5555555555555555555555555555555555555555');
const SUPPLY = 1_000_000_000n * 10n ** 18n;
const OPEN_WITH_FEE = '0xecb090aa';
const OPEN_PARAMS = parseAbiParameters(
  '(string name, string symbol, string uri, uint256 minOut, address burnAsset, uint8 creatorMode, address quoteAsset, address reserved), uint24');
const BORN = keccak256(toBytes('Born(address,address,string,string,string)'));
const FALLBACK_MCAP_WEI = 55_917_986_952_469_710_000n;    // Signal's own figure, 2026-10-08
const FEE_TIERS = getAddress('0x5641D66f77dc1e15C0245A1C52575Fb57d7d004B');
const LAUNCH_TIER_BPS = 400;
const GAME = process.env.NEXT_PUBLIC_HYPEREVM_GAME_ADDRESS ? getAddress(process.env.NEXT_PUBLIC_HYPEREVM_GAME_ADDRESS) : null;
// ⭐ THE FIRST-BUY FLOORS (the pot): 0.15 HYPE lets a 20% ROI clear the anti-farm gate at the 0.005 minimum bet with the
//    pool's fee and price impact taken out; an Insanity pot must cover the 0.75 HYPE Insanity pool, so 0.85.
const MIN_FIRST_BUY = 150_000_000_000_000_000n;
const MIN_FIRST_BUY_INSANITY = 850_000_000_000_000_000n;
const MAX_FIRST_BUY = 5n * 10n ** 18n;
// The bot's own gas: open() (~1.3M gas), handing the coins over, and its first approvals and bets.
const BOT_SEED_WEI = BigInt(process.env.NEXT_PUBLIC_HYPEREVM_BOT_GAS_FLOOR_WEI || '5000000000000000');   // 0.005 HYPE

const RPCS = (process.env.NEXT_PUBLIC_HYPEREVM_RPC_URLS || 'https://hyperliquid-rpc.publicnode.com,https://rpc.purroofgroup.com')
  .split(',').map((u) => u.trim()).filter(Boolean);
const hyperevm = defineChain({
  id: 999, name: 'HyperEVM', nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
  rpcUrls: { default: { http: RPCS } },
});
const transport = () => fallback(RPCS.map((u) => http(u)));
const pub = createPublicClient({ chain: hyperevm, transport: transport() });
const RECEIPT_WAIT_MS = 30_000;

const INDEXER = path.join(os.homedir(), 'crazy_game_bnb', 'indexer');
const RECORDS = process.env.HYPEREVM_LAUNCH_RECORDS || path.join(INDEXER, 'launches-hyperevm');
const BOTS = process.env.HYPEREVM_BOT_KEYSTORE || path.join(INDEXER, 'bots-hyperevm');
const PENDING_BOTS = path.join(path.dirname(BOTS), 'pending-hyperevm');
const RETIRED_BOTS = path.join(path.dirname(BOTS), 'retired-hyperevm');

const ERC20_ABI = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function transfer(address, uint256) returns (bool)',
]);
const FACTORY_ABI = parseAbi(['function getPool(address, address, uint24) view returns (address)']);
const TIERS_ABI = [
  { type: 'function', name: 'setFee', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [] },
  { type: 'function', name: 'feeFor', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'owner', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
];

const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const TX_RE = /^0x[0-9a-fA-F]{64}$/;
const ID_RE = /^[0-9a-f]{12}$/;
const WEI_RE = /^\d{1,30}$/;
const bad = (msg, status = 400) => Response.json({ error: msg }, { status });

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
function writeJson(file, obj, dir = RECORDS) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** The bot's key file for a record: pending until the coin exists, then in the runner's queue, or retired. */
function botFileOf(rec) {
  if (rec.token) {
    for (const dir of [BOTS, RETIRED_BOTS]) {
      const f = path.join(dir, rec.token + '.json');
      if (fs.existsSync(f)) return f;
    }
  }
  const p = path.join(PENDING_BOTS, rec.id + '.json');
  return fs.existsSync(p) ? p : null;
}
function botAccountOf(rec) {
  const f = botFileOf(rec);
  const e = f ? readJson(f) : null;
  if (!e || !/^0x[0-9a-fA-F]{64}$/.test(e.key || '')) return null;
  const account = privateKeyToAccount(e.key);
  if (getAddress(account.address) !== getAddress(rec.bot)) return null;
  return account;
}
function botOf(token) {
  for (const dir of [BOTS, RETIRED_BOTS]) {
    const e = readJson(path.join(dir, String(token).toLowerCase() + '.json'));
    if (e && e.address) return { address: e.address, bot: e.bot || null, winningsPolicy: e.winningsPolicy || null, createdAt: e.createdAt || null };
  }
  return null;
}

const publicView = (r) => ({
  id: r.id, token: r.token || null, creator: r.creator, name: r.name, symbol: r.symbol, logo: r.logo,
  description: r.description || '', socials: r.socials, websiteMode: r.websiteMode, withGame: !!r.withGame,
  bot: r.bot || null, poolFee: r.poolFee, firstBuyWei: r.firstBuyWei, fuelWei: r.fuelWei, seedWei: r.seedWei,
  fundWei: r.fundWei, insanity: !!r.insanity, status: r.status, launchTx: r.launchTx || null,
  deliveredWei: r.deliveredWei || null, deliverTx: r.deliverTx || null,
  tierBps: r.tierBps || null, gameId: r.gameId || null, preparedAt: r.preparedAt, launchedAt: r.launchedAt || null,
});

const HITS = [];
function limited(max = 12, windowMs = 60_000) {
  const now = Date.now();
  while (HITS.length && now - HITS[0] > windowMs) HITS.shift();
  if (HITS.length >= max) return true;
  HITS.push(now);
  return false;
}
function oneLink(raw) {
  const v = String(raw || '').trim();
  if (!v) return true;
  if (v.length > 200 || /https?:\/\//i.test(v.slice(1))) return false;
  try {
    const u = new URL(v);
    return (u.protocol === 'https:' || u.protocol === 'http:') && /\.[a-z]{2,}$/i.test(u.hostname);
  } catch (_) { return false; }
}

/** Signal's live opening market cap (its /api/pad/terms reads the chain), or its 2026-10-08 figure. */
async function openMcapWei() {
  try {
    const r = await fetch('https://signal.family/api/pad/terms', { cache: 'no-store', signal: AbortSignal.timeout(6000) });
    const j = await r.json();
    if (getAddress(j.pad) !== PAD) throw new Error('moved');
    const m = Number(j.open && j.open.mcap_hype);
    if (!(m > 1 && m < 100000)) throw new Error('no mcap');
    return BigInt(Math.round(m * 1e6)) * 10n ** 12n;
  } catch (_) { return FALLBACK_MCAP_WEI; }
}
/** Signal's own first-buy floor: value × supply / (mcap + value) × (1 − fee) × 95% (lib/signal.js minOutFor). */
function minOutFor(v, poolFee, mcap) {
  if (v <= 0n) return 0n;
  return (((v * SUPPLY) / (mcap + v)) * BigInt(1_000_000 - Number(poolFee)) / 1_000_000n) * 95n / 100n;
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
  if (name.length < 3 || name.length > 30) return bad('name must be 3-30 characters');
  if (symbol.length < 1 || symbol.length > 10) return bad('symbol must be 1-10 characters');
  if (logo.length > MAX_LOGO_URL) return bad('logo link is too long');
  if (!/^https:\/\/\S+$/.test(logo)) return bad('logo must be an https link');
  const description = String(body.description || '').trim();
  if (description.length > 500) return bad('description must be 500 characters or fewer');
  const websiteMode = body.websiteMode === 'custom' ? 'custom' : 'none';
  const socials = { twitter: String(s.twitter || '').trim(), telegram: String(s.telegram || '').trim(), website: '' };
  if (websiteMode === 'custom') socials.website = String(s.website || '').trim();
  for (const k of ['twitter', 'telegram', 'website']) if (!oneLink(socials[k])) return bad(k + ' must be one full link');
  if (body.withGame !== true) return bad('this route launches a coin with its game; the coin alone is launched from the wallet directly');
  // ⛔ FIXED AT 1%, as on every chain (operator, 2026-10-08). Signal also offers 2%; this page never uses it.
  const poolFee = Number(body.poolFee || 10000) === 10000 ? 10000 : null;
  if (!poolFee) return bad('the pool fee is fixed at 1% (10000)');
  const insanity = body.insanity === true;
  if (!WEI_RE.test(String(body.firstBuyWei || '')) || !WEI_RE.test(String(body.fuelWei || '0'))) return bad('firstBuyWei and fuelWei must be whole wei');
  const firstBuy = BigInt(body.firstBuyWei);
  const fuel = BigInt(body.fuelWei || '0');
  const floor = insanity ? MIN_FIRST_BUY_INSANITY : MIN_FIRST_BUY;
  if (firstBuy < floor) return bad(`the first buy becomes the pot: at least ${Number(floor) / 1e18} HYPE${insanity ? ' for an Insanity game' : ''}`);
  if (firstBuy > MAX_FIRST_BUY) return bad('the first buy is capped at 5 HYPE');
  if (fuel > 50n * 10n ** 18n) return bad('fuel is capped at 50 HYPE');
  const botChar = ['asap', 'stall', 'never'].includes(body.bot) ? body.bot : 'stall';
  const winningsPolicy = ['burn', 'pay_host', 'reinvest'].includes(body.winningsPolicy) ? body.winningsPolicy : 'pay_host';

  let id;
  for (let i = 0; i < 5 && (!id || readRecord(id)); i++) id = crypto.randomBytes(6).toString('hex');
  if (readRecord(id)) return bad('could not issue a launch id — try again', 500);

  fs.mkdirSync(PENDING_BOTS, { recursive: true, mode: 0o700 });
  const key = generatePrivateKey();
  const account = privateKeyToAccount(key);
  fs.writeFileSync(path.join(PENDING_BOTS, id + '.json'), JSON.stringify({
    launchId: id, chain: 'hyperevm', address: account.address, key, bot: botChar, winningsPolicy,
    createdAt: new Date().toISOString(),
  }, null, 2), { mode: 0o600, flag: 'wx' });

  // ⭐ The coin's metadata, in Signal's own keys (lib/signal.js metadataUri). `creator` names the host: Signal's own
  //    record of the launcher (its Born event) is the bot, because the bot sends the launch.
  const json = JSON.stringify({
    name, symbol, description, image: logo, website: socials.website, external_link: socials.website,
    twitter: socials.twitter, telegram: socials.telegram, creator: getAddress(creator), burn: null, creator_fees: 'claim',
  });
  const uri = 'data:application/json;base64,' + Buffer.from(json, 'utf8').toString('base64');
  const fundWei = firstBuy + BOT_SEED_WEI + fuel;
  const rec = {
    id, chain: 'hyperevm', creator: getAddress(creator), name, symbol, logo, description, socials, websiteMode, uri,
    poolFee, insanity, firstBuyWei: firstBuy.toString(), fuelWei: fuel.toString(), seedWei: BOT_SEED_WEI.toString(),
    fundWei: fundWei.toString(), withGame: true, bot: account.address, botChar, winningsPolicy,
    status: 'prepared', preparedAt: new Date().toISOString(),
  };
  writeJson(fileFor(id), rec);
  return Response.json({ id, bot: account.address, fundWei: fundWei.toString(), seedWei: BOT_SEED_WEI.toString() });
}

/** Bind a record to the coin its launch transaction created (the Born event's creator must be the record's bot). */
async function bindLaunch(rec, txHash, waitMs = RECEIPT_WAIT_MS) {
  const rc = await pub.waitForTransactionReceipt({ hash: txHash, timeout: waitMs });
  if (rc.status !== 'success') return { error: 'the launch transaction did not succeed', status: 409 };
  const born = rc.logs.find((l) => getAddress(l.address) === PAD && l.topics[0] === BORN);
  if (!born) return { error: 'that transaction did not launch a coin', status: 409 };
  const token = getAddress('0x' + born.topics[1].slice(26));
  const creator = getAddress('0x' + born.topics[2].slice(26));
  if (creator !== getAddress(rec.bot)) return { error: 'that coin was launched by someone other than its bot', status: 409 };
  if (rec.token && rec.token !== token.toLowerCase()) return { error: 'this launch record is already bound to another coin', status: 409 };
  Object.assign(rec, {
    token: token.toLowerCase(), status: ['prepared', 'launching'].includes(rec.status) ? 'launched' : rec.status,
    launchTx: txHash, launchedAt: rec.launchedAt || new Date().toISOString(),
  });
  writeJson(fileFor(rec.id), rec);
  writeJson(tokenFile(token), { id: rec.id });
  // The coin exists: its bot's key moves into the runner's queue, named by the coin.
  const pending = path.join(PENDING_BOTS, rec.id + '.json');
  const dest = path.join(BOTS, token.toLowerCase() + '.json');
  const e = readJson(pending);
  if (e && !fs.existsSync(dest)) {
    fs.mkdirSync(BOTS, { recursive: true, mode: 0o700 });
    const { launchId, ...rest } = e;
    fs.writeFileSync(dest, JSON.stringify({ token: token.toLowerCase(), ...rest, launchId, poolFee: rec.poolFee, creator: rec.creator, launchTx: txHash, launchBlock: Number(rc.blockNumber) }, null, 2), { mode: 0o600, flag: 'wx' });
    fs.unlinkSync(pending);
  }
  return { ok: true };
}

const LAUNCHING = new Set();

async function launch(body) {
  const id = String(body.id || '');
  const rec = readRecord(id);
  if (!rec) return bad('no launch was prepared with that id', 404);
  if (rec.token) return Response.json(publicView(rec));
  // ⛔ ONE open() PER RECORD. A launch already sent is recovered from its hash, never sent again.
  if (rec.launchTx) {
    const b = await bindLaunch(rec, rec.launchTx);
    return b.ok ? Response.json(publicView(readRecord(id))) : bad(b.error, b.status || 409);
  }
  if (LAUNCHING.has(id)) return bad('this launch is already being sent — wait for its answer', 409);
  LAUNCHING.add(id);
  try {
    const account = botAccountOf(rec);
    if (!account) return bad('the coin’s bot key is missing on this server', 500);
    const firstBuy = BigInt(rec.firstBuyWei);
    const bal = await pub.getBalance({ address: account.address });
    if (bal < firstBuy + BigInt(rec.seedWei) / 2n) {
      return bad(`the coin’s bot holds ${Number(bal) / 1e18} HYPE; it needs the first buy (${Number(firstBuy) / 1e18}) and its gas — fund it first`, 409);
    }
    const mcap = await openMcapWei();
    const Z = '0x0000000000000000000000000000000000000000';
    const params = {
      name: rec.name, symbol: rec.symbol, uri: rec.uri, minOut: minOutFor(firstBuy, rec.poolFee, mcap),
      burnAsset: Z, creatorMode: 0, quoteAsset: Z, reserved: Z,
    };
    const data = OPEN_WITH_FEE + encodeAbiParameters(OPEN_PARAMS, [params, Number(rec.poolFee)]).slice(2);
    // Simulated first: the pad's owner can change its code at any moment, and a refusal here costs nothing.
    await pub.call({ account, to: PAD, data, value: firstBuy });
    const gas = (await pub.estimateGas({ account, to: PAD, data, value: firstBuy })) * 12n / 10n;
    rec.status = 'launching';
    writeJson(fileFor(id), rec);
    const wallet = createWalletClient({ account, chain: hyperevm, transport: transport() });
    const hash = await wallet.sendTransaction({ account, to: PAD, data, value: firstBuy, gas });
    rec.launchTx = hash;
    writeJson(fileFor(id), rec);
    const b = await bindLaunch(rec, hash);
    return b.ok ? Response.json(publicView(readRecord(id))) : bad(b.error, b.status || 409);
  } finally {
    LAUNCHING.delete(id);
  }
}

const DELIVERING = new Set();
const FIRST_BUY = keccak256(toBytes('FirstBuy(address,address,uint256,uint256)'));

/** The coins Signal filled for this coin's first buy (its FirstBuy event, buyer = the bot), or null before it is filled. */
async function firstBuyFilled(token, buyer, launchTx) {
  const from = launchTx ? (await pub.getTransactionReceipt({ hash: launchTx })).blockNumber : 0n;
  const head = await pub.getBlockNumber();
  const pad32 = (a) => '0x' + getAddress(a).slice(2).toLowerCase().padStart(64, '0');
  // 1,000-block windows (publicnode's cap); the pool opens within a minute or two, so this is one or two calls.
  for (let lo = from; lo <= head && lo < from + 200_000n; lo += 1000n) {
    const hi = lo + 999n > head ? head : lo + 999n;
    // Raw eth_getLogs: viem's getLogs filters by a decoded event, not by raw topics.
    const logs = await pub.request({ method: 'eth_getLogs', params: [{
      address: PAD, fromBlock: '0x' + lo.toString(16), toBlock: '0x' + hi.toString(16), topics: [FIRST_BUY, pad32(token), pad32(buyer)] }] });
    if (logs && logs.length) return BigInt('0x' + String(logs[0].data).slice(66, 130));
  }
  return null;
}

/**
 * Once Signal's keeper has opened the pool, the first buy is filled into the bot: it hands every coin it holds to the
 * host, whose pot they are. Idempotent: a delivered record answers with what was delivered.
 */
async function deliver(body) {
  const rec = readRecord(String(body.id || '')) || (ADDR_RE.test(String(body.token || '')) ? recordOfToken(body.token) : null);
  if (!rec || !rec.token) return bad('no launched coin for that', 404);
  if (rec.deliverTx) return Response.json({ ok: true, already: true, ...publicView(rec) });
  const token = getAddress(rec.token);
  const poolAddr = await pub.readContract({ address: PROJECTX_FACTORY, abi: FACTORY_ABI, functionName: 'getPool', args: [token, WHYPE, Number(rec.poolFee)] });
  if (/^0x0{40}$/i.test(poolAddr)) return bad('Signal’s keeper has not opened the pool yet — usually within a minute or two', 409);
  if (DELIVERING.has(rec.id)) return bad('the coins are already being handed over — wait for the answer', 409);
  DELIVERING.add(rec.id);
  try {
    const account = botAccountOf(rec);
    if (!account) return bad('the coin’s bot key is missing on this server', 500);
    // ⭐ EXACTLY WHAT THE FIRST BUY FILLED, read off Signal's own FirstBuy(token, buyer, hypeIn, tokensOut) event, which the
    //    keeper's pool opening emits (DUSTPAN: 0.2 HYPE → 3,527,651.53, the launcher's balance to the wei). Never "all the
    //    bot holds": once the game runs, the bot buys this coin with its fuel and receives fee shares in it.
    const filled = await firstBuyFilled(token, account.address, rec.launchTx);
    if (filled === null) return bad('Signal has not filled the first buy yet — try again in a moment', 409);
    const held = BigInt(await pub.readContract({ address: token, abi: ERC20_ABI, functionName: 'balanceOf', args: [account.address] }));
    const amount = held < filled ? held : filled;
    if (amount <= 0n) return bad('the bot holds none of the first buy any more', 409);
    const { request } = await pub.simulateContract({ account, address: token, abi: ERC20_ABI, functionName: 'transfer', args: [getAddress(rec.creator), amount] });
    const wallet = createWalletClient({ account, chain: hyperevm, transport: transport() });
    const hash = await wallet.writeContract(request);
    const rc = await pub.waitForTransactionReceipt({ hash, timeout: 60_000 });
    if (rc.status !== 'success') return bad('handing the coins over reverted', 502);
    const fresh = readRecord(rec.id);
    Object.assign(fresh, { deliverTx: hash, deliveredWei: amount.toString(), deliveredAt: new Date().toISOString(), pool: getAddress(poolAddr) });
    writeJson(fileFor(rec.id), fresh);
    return Response.json({ ok: true, ...publicView(fresh) });
  } finally {
    DELIVERING.delete(rec.id);
  }
}

const TIERING = new Set();

async function tier(body) {
  const token = String(body.token || '');
  if (!ADDR_RE.test(token)) return bad('token is required');
  const rec = recordOfToken(token);
  if (!rec || !rec.token || rec.token !== token.toLowerCase()) return bad('this coin was not launched through our page, so it does not get the launch tier', 403);
  const current = Number(await pub.readContract({ address: FEE_TIERS, abi: TIERS_ABI, functionName: 'feeFor', args: [getAddress(token)] }));
  if (current === LAUNCH_TIER_BPS) {
    if (rec.tierBps !== LAUNCH_TIER_BPS) { rec.tierBps = LAUNCH_TIER_BPS; writeJson(fileFor(rec.id), rec); }
    return Response.json({ ok: true, bps: LAUNCH_TIER_BPS, already: true });
  }
  const key = process.env.HYPEREVM_TIER_KEY || process.env.BASE_TIER_KEY || process.env.ARC_TIER_KEY || '';
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) return bad('the 4% launch tier is not configured on this server yet (HYPEREVM_TIER_KEY)', 503);
  const account = privateKeyToAccount(key);
  const owner = getAddress(await pub.readContract({ address: FEE_TIERS, abi: TIERS_ABI, functionName: 'owner' }));
  if (owner !== account.address) return bad('the tier key on this server does not own the fee registry, so it cannot set the tier', 503);
  const k = token.toLowerCase();
  if (TIERING.has(k)) return bad('the tier for this coin is already being written — try again in a moment', 409);
  TIERING.add(k);
  try {
    const wallet = createWalletClient({ account, chain: hyperevm, transport: transport() });
    const { request } = await pub.simulateContract({
      account, address: FEE_TIERS, abi: TIERS_ABI, functionName: 'setFee', args: [getAddress(token), BigInt(LAUNCH_TIER_BPS)] });
    const hash = await wallet.writeContract(request);
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 90_000 });
    if (r.status !== 'success') return bad('the tier transaction reverted', 502);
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
  if (!GAME) return bad('no HyperEVM game contract is configured on this server', 503);
  const rec = recordOfToken(token);
  if (!rec) return bad('no launch record for that coin', 404);
  const rc = await pub.waitForTransactionReceipt({ hash: txHash, timeout: RECEIPT_WAIT_MS });
  if (rc.status !== 'success') return bad('that game transaction did not succeed', 409);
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
    if (!rec || getAddress(rec.creator) !== getAddress(creator) || rec.status === 'game' || rec.status === 'abandoned') continue;
    // A launch whose answer was lost (page closed after the bot sent it): recovered from its hash.
    if (!rec.token) {
      if (!rec.launchTx || Date.parse(rec.preparedAt) < dayAgo) continue;
      try { const b = await bindLaunch(rec, rec.launchTx, 4_000); if (!b.ok) continue; } catch (_) { continue; }
    }
    out.push(publicView(readJson(path.join(RECORDS, f))));
  }
  out.sort((a, b) => String(b.launchedAt || '').localeCompare(String(a.launchedAt || '')));
  return Response.json({ launches: out });
}

const POSTS = { prepare, launch, deliver, tier, game };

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
      return Response.json({
        tierConfigured: /^0x[0-9a-fA-F]{64}$/.test(process.env.HYPEREVM_TIER_KEY || process.env.BASE_TIER_KEY || process.env.ARC_TIER_KEY || ''),
        game: GAME, tierBps: LAUNCH_TIER_BPS, seedWei: BOT_SEED_WEI.toString(),
        minFirstBuyWei: MIN_FIRST_BUY.toString(), minFirstBuyInsanityWei: MIN_FIRST_BUY_INSANITY.toString(),
      });
    }
    return bad('unknown action', 404);
  } catch (e) {
    return bad(String(e.shortMessage || e.message || e).split('\n')[0], 502);
  }
}
