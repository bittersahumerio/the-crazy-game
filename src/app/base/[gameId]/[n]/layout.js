// The link preview for /base/v<N>/<id>, a game on an earlier contract (lib/preview.js).
import { evmGameMetadata } from '@/lib/preview';

export async function generateMetadata({ params }) { return evmGameMetadata('base', params); }
export default function EarlierGameLayout({ children }) { return children; }
