// The link preview for /bnb/v<N>/<id>, a game on an earlier contract (lib/preview.js).
import { evmGameMetadata } from '@/lib/preview';

export async function generateMetadata({ params }) { return evmGameMetadata('bsc', params); }
export default function EarlierGameLayout({ children }) { return children; }
