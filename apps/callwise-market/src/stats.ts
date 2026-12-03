// Seller track-record maths: Wilson lower bound and implied confidence.

/** Wilson score interval lower bound for `hits` out of `n` (z = 1.96 for 95 %). 0 when n = 0. */
export function wilsonLower(hits: number, n: number, z = 1.96): number {
  if (n <= 0) return 0;
  if (hits < 0 || hits > n) throw new Error("hits must be in [0, n]");
  const p = hits / n;
  const z2 = z * z;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return Math.max(0, (centre - margin) / (1 + z2 / n));
}

/** Implied confidence of a call: bond / (bond + cover). */
export function impliedConfidence(bond: bigint, cover: bigint): number {
  const d = bond + cover;
  return d === 0n ? 0 : Number((bond * 10_000n) / d) / 10_000;
}

export type OnchainSellerStats = { posted: bigint; hits: bigint; misses: bigint; voids: bigint; unrevealed: bigint; earned: bigint; slashed: bigint };

export type SellerStatsRecord = {
  posted: number;
  hits: number;
  misses: number;
  voids: number;
  unrevealed: number;
  settled: number;
  hitRate: number;
  wilson: number;
  confidence: number;
  asof: number;
  proof: string;
};

/**
 * Stats written to ENS for one seller. A never-revealed call is a MISS (spec); `unrevealedInMisses` says whether the
 * contract already counts unrevealed calls inside `misses` (then they are not added again).
 */
export function sellerRecord(s: OnchainSellerStats, opts: { bond: bigint; cover: bigint; proof: string; asof?: number; unrevealedInMisses?: boolean }): SellerStatsRecord {
  const hits = Number(s.hits);
  const misses = Number(s.misses) + (opts.unrevealedInMisses ? 0 : Number(s.unrevealed));
  const n = hits + misses;
  const r4 = (x: number) => Math.round(x * 10_000) / 10_000;
  return {
    posted: Number(s.posted),
    hits,
    misses,
    voids: Number(s.voids),
    unrevealed: Number(s.unrevealed),
    settled: n,
    hitRate: n ? r4(hits / n) : 0,
    wilson: r4(wilsonLower(hits, n)),
    confidence: impliedConfidence(opts.bond, opts.cover),
    asof: opts.asof ?? Math.floor(Date.now() / 1000),
    proof: opts.proof,
  };
}

/** `hedera:testnet:<contractId>` plus the two topic ids, as written to `callwise.proof`. */
export const proofString = (contractId: string, topics: { calls: string; ledger: string }) =>
  `hedera:testnet:${contractId} calls:${topics.calls} ledger:${topics.ledger}`;
