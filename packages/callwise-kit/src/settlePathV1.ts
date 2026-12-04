// Copy of apps/callwise-market/src/settlePathV1.ts (the kit installs standalone, outside the monorepo).
// test/sell.test.ts checks the two stay identical.
// CallEscrow v1 (0.0.11720179) only: kept to settle v1 calls still open at the v2 cut-over. v2 uses settlePath.ts.
// Which settle path to take for an expired call, given the Chainlink feed.
//   settle(id, roundId): roundId is the first round with updatedAt >= expiry (and the previous one is < expiry).
//   settleAtLatest(id):  the feed has not updated since expiry (latest.updatedAt < expiry): the price in force at expiry.

const AGG_MASK = (1n << 64n) - 1n;

export type Round = { roundId: bigint; updatedAt: number };
export type SettleChoice =
  | { kind: "wait"; reason: string }
  | { kind: "latest"; reason: string }
  | { kind: "round"; roundId: bigint };

/**
 * `getRound` returns null when the round does not exist (e.g. roundId - 1 at a phase boundary).
 * Waits until `now >= expiry + graceS` (hashio's eth_call block time lags wall-clock).
 */
export async function chooseSettle(
  expiry: number,
  now: number,
  latest: Round,
  getRound: (id: bigint) => Promise<Round | null>,
  graceS = 10,
  maxWalk = 50,
): Promise<SettleChoice> {
  if (now < expiry + graceS) return { kind: "wait", reason: `expiry+${graceS}s not reached` };
  if (latest.updatedAt < expiry) return { kind: "latest", reason: "no feed update since expiry" };
  let cur = latest;
  for (let i = 0; i < maxWalk; i++) {
    const prev = cur.roundId > 0n ? await getRound(cur.roundId - 1n) : null;
    if (!prev || prev.updatedAt === 0) {
      // The contract accepts aggregator round 0/1 of a newer phase as the first round (no roundId-1 proof).
      if ((cur.roundId & AGG_MASK) <= 1n) return { kind: "round", roundId: cur.roundId };
      return { kind: "latest", reason: "previous round unavailable" };
    }
    if (prev.updatedAt < expiry) return { kind: "round", roundId: cur.roundId };
    cur = prev;
  }
  return { kind: "latest", reason: "walked too far back" };
}
