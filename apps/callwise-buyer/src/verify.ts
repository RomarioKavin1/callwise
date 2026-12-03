// Check each seller's ENS record (callwise.stats / callwise.wilson) against on-chain sellerStats, reached
// through the `callwise.proof` pointer. On any mismatch the chain wins and the mismatch is reported.
import { wilsonLower, round4 } from "callwise-kit";

export type Proof = { contractId: string; calls?: string; ledger?: string };

/** `hedera:testnet:0.0.N calls:0.0.A ledger:0.0.B` -> parts. Null when it is not a Hedera testnet proof. */
export function parseProof(s: string | null | undefined): Proof | null {
  if (!s) return null;
  const c = /hedera:testnet:(0\.0\.\d+)/.exec(s);
  if (!c) return null;
  const calls = /calls:(0\.0\.\d+)/.exec(s)?.[1];
  const ledger = /ledger:(0\.0\.\d+)/.exec(s)?.[1];
  return { contractId: c[1], ...(calls ? { calls } : {}), ...(ledger ? { ledger } : {}) };
}

export type ChainStats = { posted: bigint | number; hits: bigint | number; misses: bigint | number; voids: bigint | number; unrevealed: bigint | number };
export type EnsClaim = { stats: unknown; wilson: number | null };

export type Verified = {
  ok: boolean;
  mismatches: string[];
  /** What the buyer uses: always the chain. */
  hits: number;
  misses: number;
  n: number;
  wilson: number;
  ens: { hits: number | null; misses: number | null; wilson: number | null };
};

/**
 * Compare ENS claims with the chain. The contract's `misses` already includes never-revealed calls
 * (the market publishes it the same way), so hits and misses are compared directly.
 */
export function verifyStats(ens: EnsClaim, chain: ChainStats, tol = 0.0006): Verified {
  const hits = Number(chain.hits);
  const misses = Number(chain.misses);
  const n = hits + misses;
  const wilson = round4(wilsonLower(hits, n));
  const st = ens.stats && typeof ens.stats === "object" ? (ens.stats as Record<string, unknown>) : null;
  const eh = st && Number.isFinite(Number(st.hits)) ? Number(st.hits) : null;
  const em = st && Number.isFinite(Number(st.misses)) ? Number(st.misses) : null;
  const mismatches: string[] = [];
  if (!st) mismatches.push("ENS callwise.stats missing");
  else {
    if (eh !== hits) mismatches.push(`hits ENS ${eh} != chain ${hits}`);
    if (em !== misses) mismatches.push(`misses ENS ${em} != chain ${misses}`);
  }
  if (ens.wilson === null) mismatches.push("ENS callwise.wilson missing");
  else if (Math.abs(ens.wilson - wilson) > tol) mismatches.push(`wilson ENS ${ens.wilson} != chain ${wilson}`);
  return { ok: mismatches.length === 0, mismatches, hits, misses, n, wilson, ens: { hits: eh, misses: em, wilson: ens.wilson } };
}
