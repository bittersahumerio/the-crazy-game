'use client';
// /arc/referrals — your referral link, and CLAIM for what it has earned, paid in USDC on Arc.
// The body is components/chain/ReferralsPage, which /bnb/referrals will render with one different word once
// BSC's indexer takes claims (operator, 2026-09-16: "First for arc").
import ReferralsPage from '@/components/chain/ReferralsPage';

export default function ArcReferralsPage() {
  return <ReferralsPage chain="arc" />;
}
