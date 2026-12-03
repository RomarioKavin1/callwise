import { describe, expect, it } from "vitest";
import { parseProof, verifyStats } from "../src/verify.ts";

describe("callwise.proof", () => {
  it("parses the market's proof string", () => {
    expect(parseProof("hedera:testnet:0.0.11720179 calls:0.0.11720230 ledger:0.0.11720231")).toEqual({ contractId: "0.0.11720179", calls: "0.0.11720230", ledger: "0.0.11720231" });
    expect(parseProof("hedera:testnet:0.0.5")).toEqual({ contractId: "0.0.5" });
    expect(parseProof("")).toBeNull();
    expect(parseProof("hedera:testnet:pending")).toBeNull();
    expect(parseProof("eip155:1:0xabc")).toBeNull();
  });
});

describe("ENS stats vs chain", () => {
  const chain = { posted: 12n, hits: 7n, misses: 3n, voids: 1n, unrevealed: 1n };
  it("passes when ENS matches the chain", () => {
    const v = verifyStats({ stats: { hits: 7, misses: 3 }, wilson: 0.3968 }, chain);
    expect(v.ok).toBe(true);
    expect(v.wilson).toBeCloseTo(0.3968, 4);
  });
  it("flags inflated stats and uses the chain numbers", () => {
    const v = verifyStats({ stats: { hits: 10, misses: 0 }, wilson: 0.7225 }, chain);
    expect(v.ok).toBe(false);
    expect(v.mismatches.join(" ")).toMatch(/hits ENS 10 != chain 7/);
    expect(v.mismatches.join(" ")).toMatch(/wilson/);
    expect([v.hits, v.misses]).toEqual([7, 3]);
  });
  it("flags a wilson that does not follow from the stats", () => {
    const v = verifyStats({ stats: { hits: 7, misses: 3 }, wilson: 0.9 }, chain);
    expect(v.ok).toBe(false);
    expect(v.mismatches).toEqual(["wilson ENS 0.9 != chain 0.3968"]);
  });
  it("treats missing records as a mismatch, not as zero", () => {
    const v = verifyStats({ stats: null, wilson: null }, { posted: 0n, hits: 0n, misses: 0n, voids: 0n, unrevealed: 0n });
    expect(v.ok).toBe(false);
    expect(v.n).toBe(0);
  });
});
