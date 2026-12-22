// The link preview for /arbitrum/<id>: page.js is a client page and cannot export metadata (lib/preview.js).
import { evmGameMetadata } from '@/lib/preview';

export async function generateMetadata({ params }) { return evmGameMetadata('arbitrum', params); }
export default function GameLayout({ children }) { return children; }
