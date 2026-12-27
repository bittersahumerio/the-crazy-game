// /preview/<game|coin>/<sol|bsc|arc|…>/<id> — the 1200x630 card a shared link shows (2026-12-22). The facts come from
// lib/preview.js, which also writes the page's title and description. ?v=N is a game on an earlier contract; ?t= only
// makes the address new, so that X fetches the picture again.
// ⭐ IT SAYS WHEN IT WAS READ. X and Telegram keep a card for days, and a bare "8h 12m left" would be a lie an hour later.
import { ImageResponse } from 'next/og';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { loadPreview, leftText, ORIGIN } from '@/lib/preview';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ACCENT = '#00ff88', BG = '#0a0a0a', PANEL = '#141414', WHITE = '#ffffff', DIM = '#9a9a9a', RED = '#ff4d4d', AMBER = '#ffb020';
const PIC = 224;

// ── the coin's picture ───────────────────────────────────────────────────────────────────────
// ⛔ A coin's metadata may name ANY address and this server would fetch it: our own routes, the hosts below, and a pinned
//    file by its CID through gateways we picked. ⛔ NEVER ONE GATEWAY: ipfs.io answers this server 429 (backend coinMeta.js).
const HOSTS = /^(arweave\.net|raw\.githubusercontent\.com)$/i;
const GATEWAYS = ['https://pump.mypinata.cloud/ipfs/', 'https://gateway.pinata.cloud/ipfs/', 'https://ipfs.io/ipfs/'];
const MAX_BYTES = 4 * 1024 * 1024;
function addressesOf(ref) {
  if (ref.startsWith('/')) return [ORIGIN + ref];
  const cid = /^(?:ipfs:\/\/(?:ipfs\/)?|https?:\/\/[^/]+\/ipfs\/)([A-Za-z0-9]{46,}(?:\/[^?#\s]*)?)/i.exec(ref);
  if (cid) return GATEWAYS.map((g) => g + cid[1]);
  try { const u = new URL(ref); return u.protocol === 'https:' && HOSTS.test(u.hostname) ? [ref] : []; } catch { return []; }
}
async function load(url) {
  const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(12000) });
  if (!r.ok || !/^image\/(png|jpe?g|webp|gif|avif)/i.test(r.headers.get('content-type') || '')) throw new Error('no picture');
  if (Number(r.headers.get('content-length') || 0) > MAX_BYTES) throw new Error('too large');
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error('too large');
  // Always redrawn small: the renderer cannot read webp or avif, and a 3 MB original would be inlined whole.
  const jpg = await sharp(buf, { limitInputPixels: 50_000_000 }).resize(PIC * 2, PIC * 2, { fit: 'cover' }).flatten({ background: PANEL }).jpeg({ quality: 88 }).toBuffer();
  return 'data:image/jpeg;base64,' + jpg.toString('base64');
}
// Kept for a day: a gateway can take 7 s for its first answer. A card waits WAIT_MS at most and draws letters after that,
// while the picture keeps loading for the next one.
const PICS = new Map();                                             // candidates -> { at, pic: Promise<string|null> }
const PIC_KEEP_MS = 24 * 3600_000, WAIT_MS = 6000;
function picture(candidates) {
  const key = candidates.join(' ');
  const hit = PICS.get(key);
  if (hit && Date.now() - hit.at < PIC_KEEP_MS) return hit.pic;
  const pic = (async () => {
    for (const c of candidates) { try { return await Promise.any(addressesOf(c).map(load)); } catch { /* the next source */ } }
    return null;
  })();
  PICS.set(key, { at: Date.now(), pic });
  pic.then((x) => { if (!x) PICS.delete(key); });
  if (PICS.size > 200) PICS.delete(PICS.keys().next().value);
  return pic;
}
const inTime = (promise, ms) => Promise.race([promise, new Promise((ok) => { setTimeout(() => ok(null), ms); })]);

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const day = (d) => d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()];
const clip = (s, n) => { const a = [...String(s)]; return a.length > n ? a.slice(0, n - 1).join('').trimEnd() + '…' : a.join(''); };
const sized = (s, steps) => (steps.find(([len]) => [...s].length <= len) || steps[steps.length - 1])[1];

async function draw(p) {
  const file = (f) => fs.readFile(path.join(process.cwd(), 'public', ...f));
  const [bebas, body, mark, pic] = await Promise.all([
    file(['fonts', 'BebasNeue-Regular.ttf']), file(['fonts', 'NotoSans-Regular.ttf']),
    file(['brand', 'tcg-mark-512.png']).then((b) => 'data:image/png;base64,' + b.toString('base64'), () => null),
    inTime(picture(p.pictures || []), WAIT_MS),
  ]);
  const now = new Date();
  const BADGE = { live: ['LIVE', ACCENT], opening: ['OPENS SOON', AMBER], over: ['TIME IS UP', AMBER], ended: ['ENDED', RED] }[p.state];
  const LEFT = {
    live: ['IN THE POT', p.amount], opening: ['IN THE POT', p.amount], over: ['IN THE POT', p.amount], ended: ['THE LAST BETTOR TOOK', p.amount],
  }[p.state];
  const secs = Number(p.end || 0) - Math.floor(now.getTime() / 1000);
  const ended = p.end ? new Date(p.end * 1000) : null;
  const RIGHT = {
    live: ['TIME LEFT', leftText(secs)], opening: ['BETTING OPENS IN', leftText(secs)], over: ['THE CLOCK', '0:00'],
    ended: ended ? ['ENDED ON', day(ended) + ' ' + ended.getUTCFullYear()] : null,
  }[p.state];

  const name = clip(p.name, 38);
  const ticker = p.ticker && p.ticker.toLowerCase() !== String(p.name).toLowerCase() ? '$' + clip(p.ticker, 14) : '';
  const sub = [ticker, p.gameLabel].filter(Boolean).join('  ·  ');
  const sum = LEFT && LEFT[1] ? LEFT[1] : null;
  const pill = (text, color, solid) => (
    <div style={{ display: 'flex', alignItems: 'center', height: 46, padding: '0 22px', borderRadius: 999, border: '2px solid ' + color, background: solid ? color : 'transparent', color: solid ? BG : color, fontSize: 28, letterSpacing: '0.08em' }}>{text}</div>
  );
  const panel = (label, children, flex, tint, note) => (
    <div style={{ display: 'flex', flexDirection: 'column', flex, height: 184, padding: '26px 34px 0', background: PANEL, borderRadius: 16, border: '2px solid ' + tint }}>
      <div style={{ display: 'flex', fontSize: 27, color: DIM, letterSpacing: '0.12em' }}>
        {label}{note ? <div style={{ display: 'flex', marginLeft: 18, color: WHITE, letterSpacing: '0.04em' }}>{note}</div> : null}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', height: 116 }}>{children}</div>
    </div>
  );

  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', background: BG, fontFamily: 'Bebas', color: WHITE }}>
        <div style={{ width: 12, height: '100%', background: ACCENT, display: 'flex' }} />
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: '40px 56px 34px 48px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              {mark ? <img src={mark} alt="" width={50} height={50} /> : null}
              <div style={{ display: 'flex', fontSize: 34, color: ACCENT, letterSpacing: '0.14em' }}>THE CRAZY GAME</div>
            </div>
            <div style={{ display: 'flex', gap: 14 }}>
              {pill(p.chainLabel.toUpperCase(), DIM, false)}
              {BADGE ? pill(BADGE[0], BADGE[1], true) : null}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 36 }}>
            {pic
              ? <img src={pic} alt="" width={PIC} height={PIC} style={{ borderRadius: 22, border: '2px solid #2a2a2a' }} />
              : <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: PIC, height: PIC, borderRadius: 22, border: '2px solid #2a2a2a', background: PANEL, color: ACCENT, fontSize: 104 }}>{[...(p.ticker || p.name)].slice(0, 3).join('').toUpperCase()}</div>}
            <div style={{ display: 'flex', flexDirection: 'column', flex: 1 }}>
              <div style={{ display: 'flex', fontSize: sized(name, [[12, 132], [18, 104], [26, 84], [38, 70]]), lineHeight: 0.95 }}>{name}</div>
              {sub ? <div style={{ display: 'flex', marginTop: 14, fontSize: 40, color: ACCENT, letterSpacing: '0.04em' }}>{sub}</div> : null}
            </div>
          </div>

          {LEFT ? (
            <div style={{ display: 'flex', gap: 22 }}>
              {sum ? panel(LEFT[0],
                <div style={{ display: 'flex', alignItems: 'baseline', color: ACCENT }}>
                  <div style={{ display: 'flex', fontSize: sized(sum, [[8, 108], [11, 88], [15, 68]]), lineHeight: 1 }}>{sum}</div>
                  <div style={{ display: 'flex', marginLeft: 16, fontSize: 44 }}>{clip(p.ticker, 10)}</div>
                </div>, 3, p.state === 'ended' ? '#262626' : ACCENT, p.usd) : null}
              {RIGHT ? panel(RIGHT[0], <div style={{ display: 'flex', fontSize: p.state === 'ended' ? 66 : 92, lineHeight: 1.05 }}>{RIGHT[1]}</div>, 2, '#262626') : null}
            </div>
          ) : (
            <div style={{ display: 'flex', fontSize: 66, color: ACCENT }}>THE LAST BETTOR TAKES THE POT</div>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', fontFamily: 'Body', fontSize: 23, color: DIM }}>
            <div style={{ display: 'flex' }}>{p.state === 'ended' || p.state === 'none' ? 'thecrazygame.fun' : 'When the clock runs out, the last bettor takes the pot.'}</div>
            {p.state === 'ended' || p.state === 'none' ? null
              : <div style={{ display: 'flex' }}>{'As of ' + now.getUTCDate() + ' ' + MONTHS[now.getUTCMonth()][0] + MONTHS[now.getUTCMonth()].slice(1).toLowerCase() + ', ' + now.toISOString().slice(11, 16) + ' UTC'}</div>}
          </div>
        </div>
      </div>
    ),
    { width: 1200, height: 630, fonts: [{ name: 'Bebas', data: bebas, style: 'normal', weight: 400 }, { name: 'Body', data: body, style: 'normal', weight: 400 }] },
  );
}

// ⭐ ONE DRAWING PER CARD PER 30 SECONDS, shared by everyone who asks: a drawing costs real CPU, and a link posted in a busy
//    chat is fetched many times at once. Only real games and coins get this far, so the map stays small.
const CARDS = new Map();                                            // key -> { at, png: Promise<Buffer> }
const KEEP_MS = 30_000;

export async function GET(request, { params }) {
  const { kind, chain, id } = await params;
  const v = /^[0-9]{1,3}$/.test(new URL(request.url).searchParams.get('v') || '') ? Number(new URL(request.url).searchParams.get('v')) : null;
  const key = [kind, chain, id, v || ''].join('/');
  const hit = CARDS.get(key);
  let png = hit && Date.now() - hit.at < KEEP_MS ? hit.png : null;
  if (!png) {
    const p = await loadPreview({ kind, chain, id: decodeURIComponent(id), v });
    if (!p) return new Response(null, { status: 302, headers: { Location: ORIGIN + '/opengraph-image', 'Cache-Control': 'public, max-age=60' } });
    png = draw(p).then((r) => r.arrayBuffer()).then((b) => Buffer.from(b));
    CARDS.set(key, { at: Date.now(), png });
    if (CARDS.size > 100) CARDS.delete(CARDS.keys().next().value);
  }
  try {
    return new Response(await png, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=60' } });
  } catch (e) {
    CARDS.delete(key);
    console.error('[preview] drawing ' + key + ' failed: ' + e.message);
    return new Response(null, { status: 302, headers: { Location: ORIGIN + '/opengraph-image', 'Cache-Control': 'no-store' } });
  }
}
