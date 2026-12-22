// The link preview for /arc/<id>: page.js is a client page and cannot export metadata (lib/preview.js).
import { evmGameMetadata } from '@/lib/preview';

export async function generateMetadata({ params }) { return evmGameMetadata('arc', params); }
export default function GameLayout({ children }) { return children; }
