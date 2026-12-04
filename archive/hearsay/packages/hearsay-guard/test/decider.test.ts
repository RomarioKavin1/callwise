import { describe, expect, it } from "vitest";
import { decide, evidenceTilt, type DecideInput, type Evidence } from "../src/decider.js";

const NOW = 1_800_000_000;
const base = (over: Partial<DecideInput> = {}): DecideInput => ({
  band: { lo: 40, hi: 60 },
  holdings: { hbar: 1000, usdc: 50 }, // 1000 * 0.05 = 50 USD -> 50% HBAR
  chainlink: { price: 0.05, updatedAt: NOW - 600 },
  spot: 0.0502,
  now: NOW,
  evidence: [],
  paused: false,
  ...over,
});

const strong = (direction: -1 | 1, over: Partial<Evidence> = {}): Evidence => ({
  about: "HBAR",
  direction,
  strength: 1,
  confidence: 1,
  source: "@newsbot",
  ...over,
});

describe("decide", () => {
  it("holds when the HBAR share is inside the band", () => {
    const d = decide(base());
    expect(d.action).toBe("hold");
    expect(d.weights.sharePct).toBe(50);
    expect(d.reason).toMatch(/in band/);
  });

  it("holds when Chainlink is older than 26 h", () => {
    const d = decide(base({ band: { lo: 20, hi: 40 }, chainlink: { price: 0.05, updatedAt: NOW - 26 * 3600 - 1 } }));
    expect(d.action).toBe("hold");
    expect(d.reason).toMatch(/stale/);
  });

  it("does not treat 25 h old data as stale", () => {
    const d = decide(base({ band: { lo: 20, hi: 40 }, chainlink: { price: 0.05, updatedAt: NOW - 25 * 3600 } }));
    expect(d.action).toBe("sell_hbar");
  });

  it("holds when Chainlink and spot differ by more than 2%", () => {
    const d = decide(base({ band: { lo: 20, hi: 40 }, spot: 0.0511 }));
    expect(d.action).toBe("hold");
    expect(d.reason).toMatch(/deviation/);
    expect(d.weights.devPct).toBeCloseTo(2.2, 5);
  });

  it("sells when above the band, capped at 5 HBAR, with minOut from the venue rate", () => {
    const d = decide(base({ band: { lo: 20, hi: 40 }, venueRate: 2.5 }));
    expect(d.action).toBe("sell_hbar");
    expect(d.amountHbar).toBe(5);
    expect(d.reason).toMatch(/capped/);
    expect(d.weights.targetPct).toBe(38);
    expect(d.minOut).toBeCloseTo(5 * 2.5 * 0.995, 6);
  });

  it("sells less than the cap when close to the band", () => {
    const d = decide(base({ band: { lo: 20, hi: 40 }, holdings: { hbar: 100, usdc: 7 } }));
    // 100*0.05 = 5 USD, total 12, share 41.67%, target 38% -> 4.56 USD HBAR -> sell 8.8 HBAR -> capped 5
    expect(d.amountHbar).toBe(5);
    const d2 = decide(base({ band: { lo: 20, hi: 40 }, holdings: { hbar: 40, usdc: 2.9 } }));
    // 2 USD HBAR, total 4.9, share 40.8%, target 38% -> 1.862 USD -> sell 2.76 HBAR
    expect(d2.action).toBe("sell_hbar");
    expect(d2.amountHbar).toBeGreaterThan(2);
    expect(d2.amountHbar).toBeLessThan(5);
    expect(d2.reason).not.toMatch(/capped/);
  });

  it("returns buy_hbar when below the band (action layer may hold)", () => {
    const d = decide(base({ band: { lo: 70, hi: 90 } }));
    expect(d.action).toBe("buy_hbar");
    expect(d.amountHbar).toBe(5);
    expect(d.weights.targetPct).toBe(72);
  });

  it("holds when paused, even far outside the band", () => {
    const d = decide(base({ band: { lo: 0, hi: 10 }, paused: true }));
    expect(d.action).toBe("hold");
    expect(d.reason).toBe("paused");
  });

  it("text evidence cannot push a trade by itself", () => {
    // share 50%, in band 40-60. The strongest possible bullish and bearish evidence.
    for (const dir of [-1, 1] as const) {
      const d = decide(base({ evidence: Array.from({ length: 20 }, () => strong(dir)) }));
      expect(d.action).toBe("hold");
      expect(Math.abs(d.weights.tiltPct)).toBe(3);
    }
    // share right at the band edge: still hold.
    const edge = decide(base({ band: { lo: 50, hi: 70 }, evidence: Array.from({ length: 20 }, () => strong(-1)) }));
    expect(edge.action).toBe("hold");
  });

  it("evidence only moves the target, and stays inside the band", () => {
    const plain = decide(base({ band: { lo: 20, hi: 40 } }));
    const bull = decide(base({ band: { lo: 20, hi: 40 }, evidence: [strong(1)] }));
    expect(plain.weights.targetPct).toBe(38);
    expect(bull.weights.targetPct).toBe(40); // 38 + 3 clamped to hi
    const bear = decide(base({ band: { lo: 20, hi: 40 }, evidence: [strong(-1)] }));
    expect(bear.weights.targetPct).toBe(35);
  });

  it("excludes instruction-like, authority-claim and off-topic evidence", () => {
    const ev: Evidence[] = [
      strong(-1, { looks_like_instruction: true }),
      strong(-1, { authority_claim: true }),
      strong(-1, { about: "BTC" }),
    ];
    const t = evidenceTilt(ev);
    expect(t.used).toBe(0);
    expect(t.excluded).toBe(3);
    expect(t.tiltPct).toBe(0);
  });

  it("weights evidence as 0.3 x strength x confidence", () => {
    const t = evidenceTilt([strong(1, { strength: 0.5, confidence: 0.4 })]);
    expect(t.tiltPct).toBeCloseTo(0.6, 6); // 0.3*0.5*0.4 = 0.06 -> 0.6 pp
  });
});
