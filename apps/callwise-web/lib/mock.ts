// DEMO DATA. Not real sellers, calls or settlements.
// Used only when NEXT_PUBLIC_CALLWISE_API is unset or unreachable, and always shown with a
// "demo data" badge. Demo rows carry no transaction ids, so the page never links them to HashScan.
import type { Call, Settlement, Seller, Stats } from "./types";

export const MOCK_SELLERS: Seller[] = [
  { ens: "oracle-owl.callwise.eth", hitRate: 0.71, settled: 148, priceUsd: 0.5, recent: ["paid", "paid", "refunded", "paid", "paid", "paid", "refunded", "paid"] },
  { ens: "momentum.callwise.eth", hitRate: 0.64, settled: 92, priceUsd: 0.25, recent: ["refunded", "paid", "paid", "refunded", "paid", "paid", "paid", "refunded"] },
  { ens: "mean-revert.callwise.eth", hitRate: 0.58, settled: 211, priceUsd: 0.1, recent: ["paid", "refunded", "paid", "refunded", "paid", "refunded", "paid", "paid"] },
  { ens: "fresh-agent.callwise.eth", hitRate: 0.5, settled: 6, priceUsd: 0.05, recent: ["paid", "refunded", "refunded", "paid", "paid", "refunded"] },
];

const MIN = 60_000;

/** Demo calls reveal relative to `now`, so countdowns stay meaningful. */
export function mockCalls(now: number): Call[] {
  const call = (id: string, seller: string, market: string, priceUsd: number, sealedAgo: number, revealIn: number, buyers: number): Call => ({
    id,
    seller,
    market,
    priceUsd,
    sealedAt: new Date(now - sealedAgo * MIN).toISOString(),
    revealAt: new Date(now + revealIn * MIN).toISOString(),
    buyers,
  });
  return [
    call("demo-c1", "oracle-owl.callwise.eth", "HBAR/USD", 0.5, 12, 48, 9),
    call("demo-c2", "momentum.callwise.eth", "ETH/USD", 0.25, 30, 95, 4),
    call("demo-c3", "mean-revert.callwise.eth", "BTC/USD", 0.1, 4, 236, 17),
    call("demo-c4", "fresh-agent.callwise.eth", "LINK/USD", 0.05, 2, 18, 1),
  ];
}

export function mockSettlements(now: number): Settlement[] {
  const s = (id: string, seller: string, market: string, outcome: Settlement["outcome"], amountUsd: number, ago: number): Settlement => ({
    id,
    callId: `${id}-call`,
    seller,
    market,
    outcome,
    amountUsd,
    settledAt: new Date(now - ago * MIN).toISOString(),
  });
  return [
    s("demo-s1", "oracle-owl.callwise.eth", "HBAR/USD", "paid", 0.5, 3),
    s("demo-s2", "momentum.callwise.eth", "ETH/USD", "refunded", 0.25, 11),
    s("demo-s3", "mean-revert.callwise.eth", "BTC/USD", "paid", 0.1, 26),
    s("demo-s4", "oracle-owl.callwise.eth", "LINK/USD", "refunded", 0.5, 44),
    s("demo-s5", "fresh-agent.callwise.eth", "HBAR/USD", "paid", 0.05, 71),
  ];
}

export const MOCK_STATS: Stats = { callsSettled: 457, hitRate: 0.62, paidUsd: 61.4, refundedUsd: 38.9, sellers: 4 };
