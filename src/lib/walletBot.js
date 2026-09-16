// Links into our Telegram wallet bot. The bot's /start reads the payload (tgbot index.js):
//   game_<number>  a Solana game, where the wallet buys the game's coin and bets it in one tap
//   <chain>_0x…    an EVM coin's buy and sell screen, e.g. arc_0x… (the ledger's chain name, as in our URLs)
// NEXT_PUBLIC_WALLET_BOT points staging at the staging bot; production is @tcgwalletbot.
const WALLET_BOT = process.env.NEXT_PUBLIC_WALLET_BOT || 'tcgwalletbot';

export const walletBotLink = (start) => `https://t.me/${WALLET_BOT}?start=${start}`;
