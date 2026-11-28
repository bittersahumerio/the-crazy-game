// Shareable P/L card for a wallet-bot position.
//
// ⭐ 1200x630 on purpose: that is the OG ratio, so the same image works as a Telegram photo, a
// Twitter card and a link preview without being re-cropped by any of them.
//
// ⚠️ THE NUMBERS COME FROM THE QUERY STRING, AND THAT IS DELIBERATE — but it means the card is
// NOT a proof of anything. Anyone can request any numbers. That is acceptable because a forged card
// is exactly as forgeable as an edited screenshot and moves no money; it is NOT acceptable to ever
// present it as verified. The alternative — computing from wallet+mint server-side — would publish a
// user's cost basis to anyone who knows their address, which is real private data that the chain
// does not already expose. Bragging rights are worth less than that.
//
// Satori (what next/og renders with) is flexbox-only: every element with children needs an explicit
// display:flex, there is no grid, and unsupported CSS fails silently. Follow the shape of
// games/[gameId]/card/route.js rather than inventing layout here.
import { ImageResponse } from 'next/og';
import fs from 'node:fs/promises';
import path from 'node:path';

export const runtime = 'nodejs';

const BG = '#0a0a0a';
const CARD = '#141414';
const ACCENT = '#00ff88';
const RED = '#ff4d4d';
const WHITE = '#ffffff';
const DIM = '#888888';

const W = 1200;
const H = 630;

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
// SOL amounts: enough places to be honest about small positions, not so many they stop being read.
const sol = (n) => (Math.abs(n) >= 100 ? n.toFixed(2) : Math.abs(n) >= 1 ? n.toFixed(3) : n.toFixed(4));

// ⭐ THE POSITION'S OWN MONEY. A wallet-bot position on Arc is in USDC and on BSC in BNB, and a card that printed
//    either as "SOL" would be wrong by a whole currency. Allowlisted, because this text is drawn on an image
//    anyone can request: USDC prints as dollars ($1.89), the others keep their unit. Absent means SOL, so every
//    card link already shared keeps rendering exactly as it did.
// ETH is the money on Robinhood Chain (2026-09-25), and its positions are small in ETH terms: a $5 trade is 0.002 ETH,
// and a P/L on it is often below 0.0001, so ETH gets two more places below a hundredth instead of rounding to 0.0000.
// HYPE is the money on HyperEVM (2026-10-07). A $5 trade is ~0.05 HYPE and its P/L often under 0.0001, so it is printed
// like ETH. Missing from this list, a HyperEVM card fell back to the default and said SOL (the operator's HASHFATS trip).
const CURRENCIES = new Set(['SOL', 'USDC', 'BNB', 'ETH', 'HYPE']);
const CHAIN_LABELS = { arc: 'ON ARC', bsc: 'ON BNB CHAIN', bnb: 'ON BNB CHAIN', robinhood: 'ON ROBINHOOD', base: 'ON BASE', hyperevm: 'ON HYPEREVM', arbitrum: 'ON ARBITRUM' };
// Trailing zeros dropped: "0.002", not "0.002000", and a flat position is "0".
const eth = (n) => (Math.abs(n) >= 1 ? n.toFixed(3) : Math.abs(n) >= 0.01 ? n.toFixed(4) : n.toFixed(6))
  .replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
// Cents for anything from a cent up (and for nothing at all: "$0.00", not "$0.0000"); four places below a cent.
const dollars = (n) => { const a = Math.abs(n); return '$' + (a === 0 || a >= 0.01 ? a.toFixed(2) : a.toFixed(4)); };

// ⚠️ The multiple is set in very large type, so its LENGTH is a layout constraint, not just a
// formatting preference. Satori does not wrap a flex row - it overflows - so a 100x return printed
// as "142.86x" would push the card apart. Precision drops as the number grows, which is also how
// anyone reading it thinks: the difference between 1.57x and 1.58x matters, 142x and 143x does not.
const fmtMultiple = (m) =>
  (m >= 100 ? m.toFixed(0) : m >= 10 ? m.toFixed(1) : m.toFixed(2)) + 'x';

function stat(label, value, color) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1 }}>
      <div style={{ display: 'flex', fontSize: 22, color: DIM, letterSpacing: '0.12em', fontFamily: 'Body' }}>{label}</div>
      <div style={{ display: 'flex', fontSize: 46, color: color || WHITE, fontFamily: 'Bebas', marginTop: 6 }}>{value}</div>
    </div>
  );
}

export async function GET(req) {
  const q = req.nextUrl.searchParams;

  const sym = (q.get('sym') || 'TOKEN').slice(0, 12).toUpperCase();
  const spent = num(q.get('in'));
  const received = num(q.get('out'));
  const holding = num(q.get('hold'));
  const ref = (q.get('ref') || '').slice(0, 24).replace(/[^A-Za-z0-9_-]/g, '');
  // A position that contains won tokens has no honest cost basis, so it never shows a multiple.
  const hasWon = q.get('won') === '1';
  const curRaw = String(q.get('cur') || 'SOL').toUpperCase();
  const cur = CURRENCIES.has(curRaw) ? curRaw : 'SOL';
  const usd = cur === 'USDC';
  const chainLabel = CHAIN_LABELS[String(q.get('chain') || '').toLowerCase()] || null;
  // An amount with its unit, unsigned: "$0.50" or "0.0042 BNB".
  const money = (n) => (usd ? dollars(n) : (cur === 'ETH' || cur === 'HYPE' ? eth(n) : sol(n)) + ' ' + cur);

  const pl = received + holding - spent;
  const up = pl >= 0;
  const colour = up ? ACCENT : RED;
  const multiple = spent > 0 && !hasWon ? (received + holding) / spent : null;

  const bebas = await fs.readFile(path.join(process.cwd(), 'public', 'fonts', 'BebasNeue-Regular.ttf'));
  const body = await fs.readFile(path.join(process.cwd(), 'public', 'fonts', 'NotoSans-Regular.ttf'));
  const fonts = [
    { name: 'Bebas', data: bebas, style: 'normal', weight: 400 },
    { name: 'Body', data: body, style: 'normal', weight: 400 },
  ];

  return new ImageResponse(
    (
      <div style={{
        width: '100%', height: '100%', display: 'flex', flexDirection: 'column',
        background: BG, padding: '52px 60px', fontFamily: 'Body',
        // A wash of the result colour, so win and loss read differently at a glance in a feed.
        backgroundImage: `radial-gradient(ellipse at 18% 0%, ${up ? '#062b18' : '#2b0808'} 0%, ${BG} 62%)`,
      }}>
        {/* who and what */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center' }}>
            <div style={{
              display: 'flex', padding: '10px 20px', background: CARD,
              border: `1px solid ${colour}`, borderRadius: 10,
              fontSize: 40, fontFamily: 'Bebas', color: colour, letterSpacing: '0.04em',
            }}>{sym}</div>
            {chainLabel && (
              <div style={{ display: 'flex', marginLeft: 16, fontSize: 26, color: DIM, fontFamily: 'Bebas', letterSpacing: '0.1em' }}>
                {chainLabel}
              </div>
            )}
            {hasWon && (
              <div style={{ display: 'flex', marginLeft: 16, fontSize: 22, color: DIM, fontFamily: 'Body' }}>
                includes tokens won in a game
              </div>
            )}
          </div>
          <div style={{ display: 'flex', fontSize: 26, color: DIM, letterSpacing: '0.1em', fontFamily: 'Bebas' }}>
            THE CRAZY GAME
          </div>
        </div>

        {/* The two numbers the card exists for, side by side. The multiple is what a trader reads
            first, so it gets its own column and the largest type on the card rather than a badge
            tucked next to the SOL amount. */}
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          marginTop: 'auto', marginBottom: 'auto',
        }}>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'flex', fontSize: 26, color: DIM, letterSpacing: '0.14em' }}>
              {up ? 'PROFIT' : 'LOSS'}
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', marginTop: 4 }}>
              <div style={{ display: 'flex', fontSize: 108, lineHeight: 1, color: colour, fontFamily: 'Bebas' }}>
                {usd ? (up ? '+' : '-') + dollars(pl) : (up ? '+' : '') + (cur === 'ETH' ? eth(pl) : sol(pl))}
              </div>
              {!usd && <div style={{ display: 'flex', fontSize: 44, color: colour, fontFamily: 'Bebas', marginLeft: 14 }}>{cur}</div>}
            </div>
          </div>

          {multiple !== null && (
            <div style={{
              display: 'flex', flexDirection: 'column', alignItems: 'center',
              padding: '18px 40px', borderRadius: 18,
              background: CARD, border: `2px solid ${colour}`,
            }}>
              <div style={{ display: 'flex', fontSize: 22, color: DIM, letterSpacing: '0.16em' }}>RETURN</div>
              <div style={{ display: 'flex', fontSize: 150, lineHeight: 1, color: colour, fontFamily: 'Bebas' }}>
                {fmtMultiple(multiple)}
              </div>
            </div>
          )}
        </div>

        {/* the working, so the headline is checkable */}
        <div style={{ display: 'flex', gap: 24, padding: '24px 28px', background: CARD, borderRadius: 14, border: '1px solid #222' }}>
          {stat('PUT IN', money(spent))}
          {stat('TOOK OUT', money(received))}
          {stat('STILL HOLDING', money(holding))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 22 }}>
          <div style={{ display: 'flex', fontSize: 24, color: DIM }}>
            {ref ? `t.me/tcgwalletbot?start=ref_${ref}` : 't.me/tcgwalletbot'}
          </div>
          <div style={{ display: 'flex', fontSize: 24, color: DIM, letterSpacing: '0.08em' }}>thecrazygame.fun</div>
        </div>
      </div>
    ),
    { width: W, height: H, fonts }
  );
}
