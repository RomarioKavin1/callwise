// Copy of apps/callwise-market/src/settlePath.ts (the kit installs standalone, outside the monorepo).
// test/sell.test.ts checks the two stay identical.
// The two Chainlink rounds that settle a CallEscrow v2 call, found by walking the feed with `getRoundData`.
//   end   = the LAST round with updatedAt <= expiry (the price in force at expiry)
//   start = the FIRST round with updatedAt > postedAt, in the end round's phase
// `settle(id, startRound, endRound)` proves both on-chain. If the end round is not after `postedAt`, no round landed
// during the call: `settle(id, 0, endRound)` settles VOID.
//
// Round ids are phase-encoded: (phase << 64) | aggregatorRound. Inside a phase `updatedAt` never decreases, so the
// search gallops back from a known round and then bisects (a call settled a week late costs ~20 reads, not ~700).
// Phase boundaries, matching the contract:
//   - The end round comes from the newest phase that had a round at or before expiry. A phase whose round 1 is after
//     expiry is skipped (so is a phase with no rounds); the search moves to the last round of the phase before it.
//   - The start round is in the end round's phase. If that phase began after the call was posted, the start is its
//     aggregator round 1.
//   - A missing round inside a phase cannot be proven on-chain: the plan is "stuck" (never seen on a live feed).

const AGG_MASK = (1n << 64n) - 1n;
export const phaseOf = (roundId: bigint) => roundId >> 64n;
export const aggOf = (roundId: bigint) => roundId & AGG_MASK;
export const roundIdOf = (phase: bigint, agg: bigint) => (phase << 64n) | agg;

/** `answer` is carried along when the reader has it (prices are shown, never used to choose a round). */
export type Round = { roundId: bigint; updatedAt: number; answer?: bigint };
/** Returns null when the round does not exist (the feed reverted, or returned updatedAt 0). */
export type GetRound = (id: bigint) => Promise<Round | null>;

export type SettlePlan =
  | { kind: "wait"; reason: string }
  /** No round during the call: `settle(id, 0, endRound)` gives VOID. */
  | { kind: "void"; endRound: bigint; end: Round; reason: string }
  /** `settle(id, startRound, endRound)`: HIT, MISS, or VOID when the two prices are equal. */
  | { kind: "price"; startRound: bigint; endRound: bigint; start: Round; end: Round }
  /** The feed cannot prove the rounds (a gap, or no round at or before expiry). */
  | { kind: "stuck"; reason: string };

class Unprovable extends Error {}

async function need(get: GetRound, id: bigint): Promise<Round> {
  const r = await get(id);
  if (!r || r.updatedAt === 0) throw new Unprovable(`round ${id} (phase ${phaseOf(id)}, round ${aggOf(id)}) is missing`);
  return r;
}

/**
 * Inside `hi`'s phase, with hi.updatedAt > t: the first round with updatedAt > t (`above`) and the round before it
 * (`below`, updatedAt <= t). `below` is null when `above` is aggregator round 1 (the whole phase is after t).
 */
export async function bracket(hi: Round, t: number, get: GetRound): Promise<{ below: Round | null; above: Round }> {
  const phase = phaseOf(hi.roundId);
  let above = hi;
  let below: Round | null = null;
  for (let step = 1n; !below; step *= 2n) {
    const a = aggOf(above.roundId);
    if (a <= 1n) return { below: null, above };
    const r = await need(get, roundIdOf(phase, a - step < 1n ? 1n : a - step));
    if (r.updatedAt <= t) below = r;
    else above = r;
  }
  while (aggOf(above.roundId) - aggOf(below.roundId) > 1n) {
    const r = await need(get, roundIdOf(phase, (aggOf(above.roundId) + aggOf(below.roundId)) / 2n));
    if (r.updatedAt <= t) below = r;
    else above = r;
  }
  return { below, above };
}

/** The last existing round of a phase (rounds are numbered from 1), or null for a phase with no rounds. */
export async function lastRoundOfPhase(phase: bigint, get: GetRound): Promise<Round | null> {
  let lo = await get(roundIdOf(phase, 1n));
  if (!lo || lo.updatedAt === 0) return null;
  let missing = 0n;
  for (let a = 2n; a < 1n << 48n; a *= 2n) {
    const r = await get(roundIdOf(phase, a));
    if (!r || r.updatedAt === 0) {
      missing = a;
      break;
    }
    lo = r;
  }
  if (missing === 0n) throw new Unprovable(`phase ${phase} has no end`);
  while (missing - aggOf(lo.roundId) > 1n) {
    const mid = (missing + aggOf(lo.roundId)) / 2n;
    const r = await get(roundIdOf(phase, mid));
    if (!r || r.updatedAt === 0) missing = mid;
    else lo = r;
  }
  return lo;
}

/** The price in force at `expiry`: the last round with updatedAt <= expiry. */
export async function findEndRound(expiry: number, latest: Round, get: GetRound): Promise<Round> {
  if (latest.updatedAt <= expiry) return latest;
  let hi = latest;
  for (;;) {
    const b = await bracket(hi, expiry, get);
    if (b.below) return b.below;
    // This phase began after expiry: go to the last round of the newest earlier phase that has rounds.
    let phase = phaseOf(hi.roundId);
    let last: Round | null = null;
    while (!last) {
      phase -= 1n;
      if (phase < 1n) throw new Unprovable("the feed has no round at or before expiry");
      last = await lastRoundOfPhase(phase, get);
    }
    if (last.updatedAt <= expiry) return last;
    hi = last;
  }
}

/** The first round with updatedAt > postedAt in `end`'s phase. Needs end.updatedAt > postedAt. */
export async function findStartRound(postedAt: number, end: Round, get: GetRound): Promise<Round> {
  return (await bracket(end, postedAt, get)).above;
}

/**
 * The start round of a call that is still running, as soon as the feed has printed one (null until then). For
 * display only: the contract takes the start round from the end round's phase at settlement.
 */
export async function startRoundSoFar(postedAt: number, latest: Round, get: GetRound): Promise<Round | null> {
  if (latest.updatedAt <= postedAt) return null;
  try {
    return await findStartRound(postedAt, latest, get);
  } catch {
    return null;
  }
}

/**
 * Plan `settle` for a revealed call. Waits until `now >= expiry + graceS`: the contract needs block time strictly
 * past expiry, and hashio's eth_call block time lags wall-clock by a few seconds.
 */
export async function planSettle(call: { postedAt: number; expiry: number }, now: number, latest: Round, get: GetRound, graceS = 10): Promise<SettlePlan> {
  if (now < call.expiry + graceS) return { kind: "wait", reason: `expiry+${graceS}s not reached` };
  try {
    const end = await findEndRound(call.expiry, latest, get);
    if (end.updatedAt <= call.postedAt) return { kind: "void", endRound: end.roundId, end, reason: "no feed round during the call" };
    const start = await findStartRound(call.postedAt, end, get);
    return { kind: "price", startRound: start.roundId, endRound: end.roundId, start, end };
  } catch (e) {
    if (e instanceof Unprovable) return { kind: "stuck", reason: e.message };
    throw e;
  }
}
