import { describe, expect, it } from "vitest";
import { findEndRound, lastRoundOfPhase, planSettle, roundIdOf, startRoundSoFar, type Round } from "../src/settlePath.ts";

/** A fake feed: `phases[p]` lists the updatedAt of aggregator rounds 1..n of phase p. Counts reads. */
function feed(phases: Record<number, number[]>, holes: bigint[] = []) {
  const m = new Map<bigint, Round>();
  let latest: Round | null = null;
  for (const [p, ts] of Object.entries(phases).sort((a, b) => Number(a[0]) - Number(b[0]))) {
    ts.forEach((u, i) => {
      const r = { roundId: roundIdOf(BigInt(p), BigInt(i + 1)), updatedAt: u, answer: BigInt(u) };
      m.set(r.roundId, r);
      latest = r;
    });
  }
  for (const h of holes) m.delete(h);
  const f = { reads: 0, latest: latest as unknown as Round, get: async (id: bigint) => (f.reads++, m.get(id) ?? null) };
  return f;
}
const R = (p: number, a: number) => roundIdOf(BigInt(p), BigInt(a));
const POST = 1000;
const EXP = 4600;
const call = { postedAt: POST, expiry: EXP };

describe("v2 settle plan", () => {
  it("waits until expiry + grace", async () => {
    const f = feed({ 1: [900, 1100] });
    expect((await planSettle(call, EXP + 5, f.latest, f.get)).kind).toBe("wait");
    expect(f.reads).toBe(0);
  });

  it("start = first round after posting, end = last round at or before expiry", async () => {
    //                      1    2     3     4     5     6     7
    const f = feed({ 1: [500, 900, 1100, 2000, 4000, 4700, 5000] });
    expect(await planSettle(call, 5100, f.latest, f.get)).toMatchObject({ kind: "price", startRound: R(1, 3), endRound: R(1, 5) });
  });

  it("the end round is the latest round when the feed has not moved since expiry", async () => {
    const f = feed({ 1: [900, 1100, 4000] });
    expect(await planSettle(call, EXP + 10, f.latest, f.get)).toMatchObject({ kind: "price", startRound: R(1, 2), endRound: R(1, 3) });
  });

  it("boundaries: a round at expiry is the end round; a round at postedAt is not the start", async () => {
    const f = feed({ 1: [900, POST, 1500, EXP, EXP + 1] });
    expect(await planSettle(call, 5000, f.latest, f.get)).toMatchObject({ kind: "price", startRound: R(1, 3), endRound: R(1, 4) });
  });

  it("one round during the call is both start and end (the contract settles it VOID on equal prices)", async () => {
    const f = feed({ 1: [900, 2000, 4700] });
    expect(await planSettle(call, 5000, f.latest, f.get)).toMatchObject({ kind: "price", startRound: R(1, 2), endRound: R(1, 2) });
  });

  it("VOID when no round lands during the call (feed quiet since before the post)", async () => {
    const f = feed({ 1: [800, 900] });
    expect(await planSettle(call, 5000, f.latest, f.get)).toMatchObject({ kind: "void", endRound: R(1, 2) });
  });

  it("VOID when the first round after the post lands after expiry", async () => {
    const f = feed({ 1: [800, 900, 4700, 4800] });
    expect(await planSettle(call, 5000, f.latest, f.get)).toMatchObject({ kind: "void", endRound: R(1, 2) });
  });

  it("VOID when the only round is stamped exactly at postedAt", async () => {
    const f = feed({ 1: [900, POST] });
    expect(await planSettle(call, 5000, f.latest, f.get)).toMatchObject({ kind: "void", endRound: R(1, 2) });
  });

  it("carries the start and end rounds (with prices) for display", async () => {
    const f = feed({ 1: [900, 1100, 4000] });
    const p = await planSettle(call, 5000, f.latest, f.get);
    expect(p.kind === "price" && [p.start.answer, p.end.answer]).toEqual([1100n, 4000n]);
  });

  it("settling a week late bisects instead of walking every round", async () => {
    const ts = [900, 1100, 4000];
    for (let i = 0; i < 700; i++) ts.push(5000 + i * 900);
    const f = feed({ 1: ts });
    expect(await planSettle(call, 10 ** 6, f.latest, f.get)).toMatchObject({ kind: "price", startRound: R(1, 2), endRound: R(1, 3) });
    expect(f.reads).toBeLessThan(40);
  });
});

describe("v2 settle plan at phase boundaries", () => {
  it("new phase after expiry: the end round is the old phase's last round", async () => {
    const f = feed({ 1: [900, 1100, 4000], 2: [4700, 4800] });
    expect(await planSettle(call, 5000, f.latest, f.get)).toMatchObject({ kind: "price", startRound: R(1, 2), endRound: R(1, 3) });
  });

  it("new phase during the call: both rounds come from the new phase, start = its round 1", async () => {
    const f = feed({ 1: [900, 1100], 2: [2000, 4000, 4700] });
    expect(await planSettle(call, 5000, f.latest, f.get)).toMatchObject({ kind: "price", startRound: R(2, 1), endRound: R(2, 2) });
  });

  it("new phase whose aggregator has history before the post", async () => {
    const f = feed({ 1: [900, 1100], 2: [700, 950, 1200, 4000, 4700] });
    expect(await planSettle(call, 5000, f.latest, f.get)).toMatchObject({ kind: "price", startRound: R(2, 3), endRound: R(2, 4) });
  });

  it("skips an empty phase between the end round's phase and the latest", async () => {
    const f = feed({ 1: [900, 1100, 4000], 3: [4700] });
    expect(await planSettle(call, 5000, f.latest, f.get)).toMatchObject({ kind: "price", startRound: R(1, 2), endRound: R(1, 3) });
  });

  it("old phase kept running past expiry after it was replaced: still the last round at or before expiry", async () => {
    const f = feed({ 1: [900, 1100, 4000, 4650, 4660], 2: [4700] });
    expect(await planSettle(call, 5000, f.latest, f.get)).toMatchObject({ kind: "price", startRound: R(1, 2), endRound: R(1, 3) });
  });

  it("VOID across a boundary: nothing during the call, new phase after expiry", async () => {
    const f = feed({ 1: [800, 900], 2: [4700] });
    expect(await planSettle(call, 5000, f.latest, f.get)).toMatchObject({ kind: "void", endRound: R(1, 2) });
  });

  it("stuck when a round inside the phase is missing", async () => {
    const f = feed({ 1: [900, 1100, 2000, 4000, 4700, 4800] }, [R(1, 4), R(1, 5)]);
    expect(await planSettle(call, 5000, f.latest, f.get)).toMatchObject({ kind: "stuck" });
  });

  it("stuck when the feed has no round at or before expiry", async () => {
    const f = feed({ 1: [4700, 4800] });
    expect(await planSettle(call, 5000, f.latest, f.get)).toMatchObject({ kind: "stuck" });
  });

  it("lastRoundOfPhase finds the end of a phase and null for an empty one", async () => {
    const f = feed({ 1: Array.from({ length: 37 }, (_, i) => 100 + i) });
    expect((await lastRoundOfPhase(1n, f.get))?.roundId).toBe(R(1, 37));
    expect(await lastRoundOfPhase(2n, f.get)).toBeNull();
    expect((await findEndRound(120, f.latest, f.get)).roundId).toBe(R(1, 21));
  });
});

describe("start round of a running call", () => {
  it("is null until the feed prints a round after the post", async () => {
    const f = feed({ 1: [800, 900] });
    expect(await startRoundSoFar(POST, f.latest, f.get)).toBeNull();
  });
  it("is the first round after the post once there is one", async () => {
    const f = feed({ 1: [800, 900, 1300, 1900, 2500] });
    expect((await startRoundSoFar(POST, f.latest, f.get))?.roundId).toBe(R(1, 3));
  });
});
