import { describe, expect, it } from "vitest";
import { chooseSettle, type Round } from "../src/settlePathV1.ts";

const PH = 1n << 64n; // phase 1
const rounds = (list: [bigint, number][]) => {
  const m = new Map(list.map(([id, u]) => [id, { roundId: id, updatedAt: u } as Round]));
  return async (id: bigint) => m.get(id) ?? null;
};
const EXP = 1000;

describe("v1 settle-path choice", () => {
  it("waits until expiry + grace", async () => {
    expect((await chooseSettle(EXP, EXP + 5, { roundId: PH + 5n, updatedAt: 900 }, rounds([]))).kind).toBe("wait");
  });
  it("uses settleAtLatest when the feed has not updated since expiry", async () => {
    expect(await chooseSettle(EXP, EXP + 10, { roundId: PH + 5n, updatedAt: 990 }, rounds([]))).toMatchObject({ kind: "latest" });
  });
  it("proves the first round after expiry", async () => {
    const get = rounds([[PH + 7n, 1020], [PH + 6n, 1005], [PH + 5n, 990]]);
    expect(await chooseSettle(EXP, 1100, { roundId: PH + 8n, updatedAt: 1050 }, get)).toEqual({ kind: "round", roundId: PH + 6n });
  });
  it("a round exactly at expiry counts as the first round", async () => {
    const get = rounds([[PH + 5n, 990]]);
    expect(await chooseSettle(EXP, 1100, { roundId: PH + 6n, updatedAt: 1000 }, get)).toEqual({ kind: "round", roundId: PH + 6n });
  });
  it("accepts aggregator round 1 of a new phase without a previous round", async () => {
    const P2 = 2n << 64n;
    expect(await chooseSettle(EXP, 1100, { roundId: P2 + 1n, updatedAt: 1050 }, rounds([]))).toEqual({ kind: "round", roundId: P2 + 1n });
  });
  it("falls back to latest when a previous round is missing mid-phase", async () => {
    expect(await chooseSettle(EXP, 1100, { roundId: PH + 9n, updatedAt: 1050 }, rounds([]))).toMatchObject({ kind: "latest" });
  });
});
