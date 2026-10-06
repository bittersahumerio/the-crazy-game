// ─────────────────────────────────────────────────────────────────────────────────────────────
// MINT A BOT WALLET FOR ONE COIN. Server-side only.
//
// ⭐ ONE COIN, ONE BOT — the same policy as Solana, and it exists for DEBUGGING as much as for
//    architecture. The user's reason, which is the real one: "I was able to investigate a lot of
//    bugs in solana testing precisely because we had one token - one bot wallet policy." A shared
//    wallet destroys attribution — you cannot tell from a block explorer which coin's bot did what,
//    and every balance is a sum of unrelated games.
//
// ⛔ THE KEY NEVER LEAVES THIS PROCESS. The response carries the ADDRESS only. The key is written
//    to a keystore the bot reads, chmod 600, and is never logged, never returned, never rendered.
//
// ⭐ IDEMPOTENT PER TOKEN. The launch page grinds the CREATE2 address BEFORE launching, so this is
//    called with the token's future address and can be called twice safely — a retry after a failed
//    launch must not orphan the first bot and mint a second one that the first coin now pays.
// ─────────────────────────────────────────────────────────────────────────────────────────────
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const KEYSTORE = process.env.BNB_BOT_KEYSTORE
  || path.join(os.homedir(), 'crazy_game_bnb', 'indexer', 'bots');
// ⛔ ARC KEYS MUST NOT LAND IN THE BNB KEYSTORE. `bot.js` treats that directory as its work queue
//    and will try to play anything it finds there on BSC. A separate directory is the isolation.
const ARC_KEYSTORE = process.env.ARC_BOT_KEYSTORE
  || path.join(os.homedir(), 'crazy_game_bnb', 'indexer', 'bots-arc');
// ⭐ ROBINHOOD IS READ-ONLY HERE. A pons coin's bot is minted by /launchpad/robinhood/prepare BEFORE the launch (it is
//    the creator fee recipient named in it) and moved into this keystore once the coin exists — never minted here,
//    where a key would land in rh-bot's work queue for a coin that does not exist yet. Reads are what the wallet bot's
//    coin screen (its bot and "Fuel it") and the game page's "🤖 Betty" need.
const ROBINHOOD_KEYSTORE = process.env.ROBINHOOD_BOT_KEYSTORE
  || path.join(os.homedir(), 'crazy_game_bnb', 'indexer', 'bots-robinhood');
// ⭐ BASE IS READ-ONLY TOO, for the same reason: a Clanker coin's bot is minted by /launchpad/base/prepare (it is the fee
//    recipient and reward admin named in the launch) and moved into bots-base once the coin exists. Missing until
//    2026-10-06, so the wallet bot showed no "⛽ Fuel this coin's bot" on any Base coin (the operator's report).
const BASE_KEYSTORE = process.env.BASE_BOT_KEYSTORE
  || path.join(os.homedir(), 'crazy_game_bnb', 'indexer', 'bots-base');

// flap's Portal only ever mints addresses ending in 7777, so anything else is not a coin we could
// have launched. Cheap, and it makes casual spam of this endpoint pointless.
const TOKEN_RE = /^0x[0-9a-fA-F]{36}7777$/;
// ⚠️ TOLLY has no such suffix — its CREATE2 lands wherever it lands — so Arc can only check shape.
const ARC_TOKEN_RE = /^0x[0-9a-fA-F]{40}$/;

// ⛔ `dir` is where a mint WRITES. `look` is everywhere a read may find one, because a coin's key
//    is MOVED when its game ends — and a retired bot still holds money, still gets swept for
//    creator rewards, and still has to be visible.
const siblings = (d, ...names) => [d, ...names.map((n) => path.join(path.dirname(d), n))];
const CHAINS = {
  bsc: {
    dir: KEYSTORE,
    look: siblings(KEYSTORE, 'retired', 'abandoned'),
    re: TOKEN_RE,
    why: 'token must be a flap address (…7777)',
  },
  arc: {
    dir: ARC_KEYSTORE,
    look: siblings(ARC_KEYSTORE, 'retired-arc', 'abandoned-arc'),
    re: ARC_TOKEN_RE,
    why: 'token must be an address',
  },
  robinhood: {
    dir: null,                  // read-only: see ROBINHOOD_KEYSTORE
    look: siblings(ROBINHOOD_KEYSTORE, 'retired-robinhood', 'abandoned-robinhood'),
    re: ARC_TOKEN_RE,
    why: 'token must be an address',
  },
  base: {
    dir: null,                  // read-only: see BASE_KEYSTORE
    look: siblings(BASE_KEYSTORE, 'retired-base', 'abandoned-base'),
    re: ARC_TOKEN_RE,
    why: 'token must be an address',
  },
};
const chainOf = (v) => CHAINS[String(v || 'bsc').trim().toLowerCase()] || null;

// A keypair is cheap but a file is not free, and this endpoint is reachable without a browser
// secret. Solana's /prepare has the same exposure and the same answer: cap the rate.
const MINTS = [];
const MINT_WINDOW_MS = 60_000;
const MINT_MAX = 5;

function readEntry(token, dirs = [KEYSTORE]) {
  for (const dir of [].concat(dirs)) {
    const f = path.join(dir, token.toLowerCase() + '.json');
    if (!fs.existsSync(f)) continue;
    try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { /* try the next one */ }
  }
  return null;
}

export async function POST(req) {
  let body;
  try { body = await req.json(); } catch (_) {
    return Response.json({ error: 'invalid JSON body' }, { status: 400 });
  }
  const token = String(body?.token || '').trim();
  // The roster is characters to a host and modes to the bot: MacBet=asap, Betty=stall,
  // Stringer Bet=never. The form sends the mode; the names live in the UI.
  const bot = String(body?.bot || '').trim().toLowerCase();
  const winningsPolicy = String(body?.winningsPolicy || '').trim().toLowerCase();
  // Defaults to bsc so every existing caller keeps its exact behaviour, including the …7777 rule.
  const chain = chainOf(body?.chain);
  if (!chain) return Response.json({ error: 'unknown chain' }, { status: 400 });
  if (!chain.dir) {
    return Response.json({ error: 'a bot on this chain is minted by its launch (/launchpad/<chain>/prepare), not here' }, { status: 400 });
  }
  if (!chain.re.test(token)) {
    return Response.json({ error: chain.why }, { status: 400 });
  }

  // Already minted for this coin? Hand back the same address. See the idempotency note above.
  const existing = readEntry(token, chain.look);
  if (existing?.address) {
    return Response.json({ address: existing.address, minted: false });
  }

  const now = Date.now();
  while (MINTS.length && now - MINTS[0] > MINT_WINDOW_MS) MINTS.shift();
  if (MINTS.length >= MINT_MAX) {
    return Response.json({ error: 'too many bot wallets requested — wait a minute' }, { status: 429 });
  }
  MINTS.push(now);

  try {
    fs.mkdirSync(chain.dir, { recursive: true, mode: 0o700 });
    const key = generatePrivateKey();
    const account = privateKeyToAccount(key);
    const file = path.join(chain.dir, token.toLowerCase() + '.json');
    // ⚠️ Write with the mode set at CREATION, not chmod'd afterwards — between the two there is a
    //    window where a private key sits world-readable, and "briefly" is not a property a key has.
    fs.writeFileSync(file, JSON.stringify({
      token: token.toLowerCase(),
      // Recorded IN the entry as well as in the path: a key that is ever moved must still say which
      // chain it belongs to, because the answer is not recoverable from a private key.
      chain: String(body?.chain || 'bsc').trim().toLowerCase(),
      address: account.address,
      key,
      // ⭐ PER COIN, like Solana. The character was previously one env var for the whole fleet, so
      // every coin played identically; the policy did not exist at all and winnings always went to
      // the host. Both now travel with the coin that chose them.
      // ⚠️ Whitelisted, not trusted: this endpoint is reachable without a browser and these values
      // decide how the bot spends money. Anything unrecognised falls back to the form's defaults.
      bot: ['asap', 'stall', 'never'].includes(bot) ? bot : 'stall',
      winningsPolicy: ['burn', 'pay_host', 'reinvest'].includes(winningsPolicy) ? winningsPolicy : 'pay_host',
      createdAt: new Date().toISOString(),
    }, null, 2), { mode: 0o600, flag: 'wx' });
    return Response.json({ address: account.address, minted: true });
  } catch (e) {
    // 'wx' fails if another request created it first — that is a race, not an error: read it back.
    const raced = readEntry(token, chain.look);
    if (raced?.address) return Response.json({ address: raced.address, minted: false });
    return Response.json({ error: 'could not create a bot wallet: ' + (e.message || String(e)) }, { status: 500 });
  }
}

// GET ?token=0x… — which bot belongs to this coin, and how it plays. NEVER the key.
//
// ⭐ THE CHARACTER AND THE POLICY ARE PUBLIC BY DESIGN. They are not configuration, they are the
//    coin's advertised behaviour — the host chose them at launch and a bettor deciding whether to
//    play deserves to know whether the bot will out-bet them and where its winnings go. Solana's
//    coin page has always shown both.
//
// ⛔ `key` IS NOT IN THIS RESPONSE AND MUST NEVER BE. The fields are listed explicitly rather than
//    spreading the entry, so a field added to the keystore later cannot leak by default.
export async function GET(req) {
  const url = new URL(req.url);
  const token = String(url.searchParams.get('token') || '').trim();
  const chain = chainOf(url.searchParams.get('chain'));
  if (!chain) return Response.json({ error: 'unknown chain' }, { status: 400 });
  if (!chain.re.test(token)) return Response.json({ error: 'bad token' }, { status: 400 });
  const e = readEntry(token, chain.look);
  if (!e?.address) return Response.json({ address: null });
  return Response.json({
    address: e.address,
    chain: e.chain || 'bsc',
    bot: e.bot || null,
    winningsPolicy: e.winningsPolicy || null,
    createdAt: e.createdAt || null,
  });
}
