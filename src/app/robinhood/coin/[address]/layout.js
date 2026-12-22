// The link preview for /robinhood/coin/<address>: page.js is a client page and cannot export metadata (lib/preview.js).
import { evmCoinMetadata } from '@/lib/preview';

export async function generateMetadata({ params }) { return evmCoinMetadata('robinhood', params); }
export default function CoinLayout({ children }) { return children; }
