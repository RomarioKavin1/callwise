import { describe, expect, it } from "vitest";
import { proofString, sellerRecord, wilsonLower } from "../src/stats.ts";
import { statsTexts } from "../src/ens.ts";
import { commitOf, momo, newsy } from "../src/strategy.ts";
import { AbiCoder, keccak256 } from "ethers";

describe("Wilson lower bound", () => {
  it("matches known values", () => {
    expect(wilsonLower(0, 0)).toBe(0);
    expect(wilsonLower(5, 10)).toBeCloseTo(0.2366, 4);
    expect(wilsonLower(10, 10)).toBeCloseTo(0.7225, 4);
    expect(wilsonLower(0, 10)).toBe(0);
    expect(wilsonLower(62, 100)).toBeCloseTo(0.5221, 4);
  });
  it("is below the raw hit rate and grows with n at the same rate", () => {
    expect(wilsonLower(3, 4)).toBeLessThan(0.75);
    expect(wilsonLower(30, 40)).toBeGreaterThan(wilsonLower(3, 4));
  });
  it("rejects hits > n", () => expect(() => wilsonLower(5, 4)).toThrow());
});

describe("seller stats record", () => {
  const s = { posted: 7n, hits: 4n, misses: 2n, voids: 1n, unrevealed: 1n, earned: 0n, slashed: 0n };
  it("the ENS write carries no callwise.confidence (it was always 0.5) and no MCP endpoint", () => {
    const rec = sellerRecord(s, { proof: "p", asof: 1, unrevealedInMisses: true });
    expect(rec).not.toHaveProperty("confidence");
    const texts = statsTexts(rec, { payTo: "hedera:testnet:0.0.5", x402: "https://m.example/calls/{id}/buy" });
    expect(Object.keys(texts).sort()).toEqual(["agent-endpoint[x402]", "callwise.asof", "callwise.payTo", "callwise.proof", "callwise.stats", "callwise.wilson"]);
  });
  it("counts unrevealed as misses exactly once", () => {
    const inMisses = sellerRecord(s, { proof: "p", asof: 1, unrevealedInMisses: true });
    expect(inMisses).toMatchObject({ posted: 7, hits: 4, misses: 2, settled: 6, voids: 1, hitRate: 0.6667, asof: 1, proof: "p" });
    expect(inMisses.wilson).toBeCloseTo(wilsonLower(4, 6), 4);
    expect(sellerRecord(s, { proof: "p", unrevealedInMisses: false }).misses).toBe(3);
  });
  it("formats the proof", () => {
    expect(proofString("0.0.5", { calls: "0.0.6", ledger: "0.0.7" })).toBe("hedera:testnet:0.0.5 calls:0.0.6 ledger:0.0.7");
  });
});

describe("strategies and commit", () => {
  it("momo follows the trend; newsy fades the mean", () => {
    expect(momo([1n, 2n, 3n]).up).toBe(true);
    expect(momo([3n, 2n, 1n]).up).toBe(false);
    expect(momo([2n, 3n, 2n]).up).toBe(false); // flat overall, last step down
    expect(newsy([1n, 1n, 4n]).up).toBe(false); // above the mean -> down
    expect(newsy([4n, 4n, 1n]).up).toBe(true);
    expect(newsy([2n]).up).toBe(true);
  });
  it("commit = keccak256(abi.encode(seller, up, salt))", () => {
    const seller = "0x01952d37239fe529306dd686f3759cef60c59c8e";
    const salt = "0x" + "ab".repeat(32);
    expect(commitOf(seller, true, salt)).toBe(keccak256(AbiCoder.defaultAbiCoder().encode(["address", "bool", "bytes32"], [seller, true, salt])));
    expect(commitOf(seller, true, salt)).not.toBe(commitOf(seller, false, salt));
  });
});
