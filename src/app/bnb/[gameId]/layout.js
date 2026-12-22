// The link preview for /bnb/<id>: page.js is a client page and cannot export metadata (lib/preview.js).
import { evmGameMetadata } from '@/lib/preview';

export async function generateMetadata({ params }) { return evmGameMetadata('bsc', params); }
export default function GameLayout({ children }) { return children; }
