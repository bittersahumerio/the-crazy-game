'use client';
import { Suspense, useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { captureRef } from '@/lib/referralRef';

// The browser side of '/': keep a referral, then go to /games (what '/' always did). Moved out of page.js
// (2026-12) so the page itself can be a server component with text for readers that don't run JavaScript.
function HomeInner() {
  const router = useRouter();
  const searchParams = useSearchParams();

  useEffect(() => {
    // Into the slot its format belongs to, first link wins (lib/referralRef.js). This overwrote Solana's slot
    // with any ref, an 0x one included.
    captureRef(searchParams.get('ref'));
    router.replace('/games');
  }, []);

  return null;
}

export default function HomeRedirect() {
  return <Suspense fallback={null}><HomeInner /></Suspense>;
}
