'use client';
// /hyperevm/create — host a game on the HyperEVM deployment, in HYPE or USDT0 (launching a coin comes with Signal). A
// game in HYPE wraps exactly the deposit into WHYPE inside createGame; Insanity is offered because Entropy is wired in.
import CreateGame from '@/components/chain/CreateGame';

export default function HyperevmCreatePage() {
  return <CreateGame chain="hyperevm" />;
}
