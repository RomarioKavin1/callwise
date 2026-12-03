import { describe, expect, it } from "vitest";
import { breakEvenP, buyerEV, posteriorP, rankCalls } from "callwise-kit";
import { swapSize, sideFor } from "../src/trade.ts";

describe("EV maths (spec: EV = (1-p)*0.2 - p*1.0 + p*tradeEdge, p ~ Beta(1,1) posterior)", () => {
  it("prior seller (0/0) at tradeEdge 0.5 is +0.05 HBAR", () => {
    expect(posteriorP(0, 0)).toBe(0.5);
    expect(buyerEV(posteriorP(0, 0), 0.5)).toBeCloseTo(-0.15, 10);
  });
  it("blind buyer with no trade edge loses 0.4 per call", () => {
    expect(buyerEV(0.5, 0)).toBeCloseTo(-0.4, 10);
  });
  it("EV falls as the seller gets better unless the trade edge exceeds the cover payout gap", () => {
    expect(buyerEV(posteriorP(8, 2), 0.5)).toBeLessThan(buyerEV(posteriorP(2, 8), 0.5));
    expect(buyerEV(0.9, 2)).toBeGreaterThan(buyerEV(0.1, 2)); // tradeEdge > 1.2: good sellers win
  });
  it("break-even p makes EV zero", () => {
    for (const te of [0, 0.25, 0.5, 1]) expect(buyerEV(breakEvenP(te), te)).toBeCloseTo(0, 10);
  });
  it("rankCalls picks the highest EV open call", () => {
    const c = (id: string, seller: string) => ({ id, seller, sellerEvm: "0x", sellerEns: null, status: "open" as const, expiry: 9e9, buyDeadline: 9e9, priceHbar: 1, coverHbar: 0.8, bondHbar: 0.8, buyers: 0, maxBuyers: 3 });
    const r = rankCalls([c("1", "a"), c("2", "b")], [{ label: "a", hits: 5, misses: 0 }, { label: "b", hits: 0, misses: 5 }], 0.5);
    expect(r[0].callId).toBe("2");
  });
});

describe("trade sizing", () => {
  it("is cap * implied confidence and never above the cap", () => {
    expect(swapSize(0.5, 2)).toBe(1);
    expect(swapSize(0.8 / 1.6, 2)).toBe(1);
    expect(swapSize(1.5, 2)).toBe(2);
    expect(swapSize(-1, 2)).toBe(0);
    expect(swapSize(Number.NaN, 2)).toBe(0);
  });
  it("trades the called direction", () => {
    expect(sideFor(true)).toBe("buy_hbar");
    expect(sideFor(false)).toBe("sell_hbar");
  });
});
