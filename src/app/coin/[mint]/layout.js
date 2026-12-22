// The link preview for /coin/<mint>: page.js is a client page and cannot export metadata (lib/preview.js).
import { solCoinMetadata } from '@/lib/preview';

export async function generateMetadata({ params }) { return solCoinMetadata(params); }
export default function CoinLayout({ children }) { return children; }
