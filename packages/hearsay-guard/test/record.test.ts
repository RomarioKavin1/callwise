import { describe, expect, it } from "vitest";
import { decide, type Evidence } from "../src/decider.js";
import { GENESIS_HASH, HCS_MAX_BYTES, assertSize, buildRecord, chainsTo, sha256Hex } from "../src/record.js";

const NOW = 1_800_000_000;
const ev = (i: number): Evidence => ({ about: "HBAR", direction: 1, strength: 0.9, confidence: 0.9, source: `@source-with-a-long-handle-${i}` });

function worstCase(prev: string | null) {
  const evidence = Array.from({ length: 40 }, (_, i) => ev(i));
  const decision = decide({
    band: { lo: 20, hi: 40 },
    holdings: { hbar: 123456789.12345678, usdc: 98765432.123456 },
    chainlink: { price: 0.05094612, updatedAt: NOW - 93_000 },
    spot: 0.05078412,
    now: NOW,
    evidence,
    paused: false,
    venueRate: 2.519876,
  });
  decision.reason = "x".repeat(500);
  return buildRecord(
    {
      cycle: 999_999,
      ts: NOW,
      band: { lo: 20, hi: 40 },
      bandSrc: "ens:hearsay-c8a3eb.eth#hearsay.band-with-a-very-long-suffix",
      chainlink: 0.05094612,
      spot: 0.05078412,
      holdings: { hbar: 123456789.12345678, usdc: 98765432.123456 },
      evidence,
      decision,
      minOut: "123456789012345678",
      swapTx: "0.0.10513939@1764780000.123456789",
      swapStatus: "SUCCESS",
    },
    prev,
  );
}

describe("buildRecord", () => {
  it("stays under the 1024-byte HCS limit in the worst case", () => {
    const r = worstCase(null);
    expect(r.bytes).toBeLessThanOrEqual(HCS_MAX_BYTES);
    expect(r.record.decision.reason.length).toBe(120);
    expect(r.record.evidence.srcs.length).toBe(5);
  });

  it("starts the chain at the genesis hash and chains by sha256 of the previous JSON", () => {
    const a = worstCase(null);
    expect(a.record.prevHash).toBe(GENESIS_HASH);
    const b = worstCase(a.json);
    expect(b.record.prevHash).toBe(sha256Hex(a.json));
    expect(chainsTo(b.json, a.json)).toBe(true);
    expect(chainsTo(b.json, a.json + " ")).toBe(false);
    expect(a.hash).toBe(sha256Hex(a.json));
  });

  it("assertSize throws above 1024 bytes", () => {
    expect(() => assertSize("a".repeat(1024))).not.toThrow();
    expect(() => assertSize("a".repeat(1025))).toThrow(/over 1024/);
    expect(() => assertSize("é".repeat(513))).toThrow(); // 1026 bytes in UTF-8
  });
});
