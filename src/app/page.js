'use client';
import { Suspense, useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { captureRef } from '@/lib/referralRef';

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

export default function Home() {
  return <Suspense fallback={null}><HomeInner /></Suspense>;
}
