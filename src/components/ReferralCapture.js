'use client';
import { useEffect } from 'react';
import { useSearchParams } from 'next/navigation';
import { captureRef } from '@/lib/referralRef';

// On every page (mounted in the root layout): remember a ?ref= the visitor arrived with, for whichever chain it
// belongs to. See lib/referralRef.js — an EVM ref and a Solana code live in different slots.
export default function ReferralCapture() {
  const searchParams = useSearchParams();

  useEffect(() => {
    captureRef(searchParams.get('ref'));
  }, [searchParams]);

  return null;
}
