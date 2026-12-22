// The link preview for /bnb/coin/<address>: page.js is a client page and cannot export metadata (lib/preview.js).
import { evmCoinMetadata } from '@/lib/preview';

export async function generateMetadata({ params }) { return evmCoinMetadata('bsc', params); }
export default function CoinLayout({ children }) { return children; }
