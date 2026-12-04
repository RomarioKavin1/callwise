// DEMO DATA. Not real sellers, calls or settlements.
// Used only when no market API answers (ENS has no endpoint and NEXT_PUBLIC_CALLWISE_API is unset, or it is unreachable), and always shown with a
// "demo data" badge. Demo rows carry no transaction links, so the page never links them to HashScan.
import type { Call, OnchainRecord, Seller, Settlement, Stats } from "./types";

const rec = (hits: number, misses: number, voids: number, wilson: number): OnchainRecord => ({
  posted: hits + misses + voids,
  hits,
  misses,
  voids,
  unrevealed: 0,
  settled: hits + misses,
  hitRate: hits + misses ? hits / (hits + misses) : 0,
  wilson,
});

export const MOCK_SELLERS: Seller[] = [
  { name: "oracle-owl", ens: "oracle-owl.demo.eth", strategy: "demo", onchain: rec(31, 12, 4, 0.5733), priceUsd: 0.05, priceHbar: 1, recent: ["paid", "paid", "refunded", "paid", "paid", "paid", "refunded", "paid"] },
  { name: "mean-revert", ens: "mean-revert.demo.eth", strategy: "demo", onchain: rec(9, 8, 2, 0.3101), priceUsd: 0.05, priceHbar: 1, recent: ["paid", "refunded", "paid", "refunded", "paid", "refunded", "paid", "paid"] },
];

const noLinks = { post: null, reveal: null, settle: null, ens: null };

/** Demo calls reveal relative to `now`, so countdowns stay meaningful. */
export function mockCalls(now: number): Call[] {
  const call = (id: string, seller: Seller, revealInMin: number, buyers: number): Call => {
    const expiry = Math.floor(now / 1000) + revealInMin * 60;
    return {
      id,
      seller: seller.name,
      sellerEns: seller.ens,
      status: "open",
      buyDeadline: expiry - 45 * 60,
      expiry,
      priceHbar: 1,
      coverHbar: 0.6,
      bondHbar: 0.6,
      buyers,
      maxBuyers: 3,
      links: noLinks,
      market: "HBAR/USD",
      revealAt: new Date(expiry * 1000).toISOString(),
    };
  };
  return [call("demo-c1", MOCK_SELLERS[0], 48, 2), call("demo-c2", MOCK_SELLERS[1], 55, 0)];
}

export function mockSettlements(now: number): Settlement[] {
  const s = (id: string, seller: Seller, result: Settlement["result"], agoMin: number): Settlement => ({
    ...mockCalls(now)[0],
    id,
    callId: id,
    seller: seller.name,
    sellerEns: seller.ens,
    status: "settled",
    buyers: 1,
    result,
    settledAt: new Date(now - agoMin * 60_000).toISOString(),
  });
  return [
    s("demo-s1", MOCK_SELLERS[0], "hit", 3),
    s("demo-s2", MOCK_SELLERS[1], "miss", 64),
    s("demo-s3", MOCK_SELLERS[0], "void", 126),
  ];
}

export const MOCK_STATS: Stats = {
  revenueHbar: 4.2,
  costHbar: 3.1,
  netHbar: 1.1,
  netUsd: 0.06,
  outsideRevenueHbar: 1,
  houseRevenueHbar: 3.2,
  outsidePayers: 1,
  housePayers: 1,
  lines: 18,
};
