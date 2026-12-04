import { describe, expect, it } from "vitest";
import { breakEvenP, buyerEV, posteriorP, rankCalls } from "callwise-kit";
import { swapSize, sideFor } from "../src/trade.ts";

describe("EV maths (EV = p*(edge - price) + (1-p)*(cover + bond - price - edge), p ~ Beta(1,1) posterior)", () => {
  it("a prior seller (0/0) is not worth buying at tradeEdge 2", () => {
    expect(posteriorP(0, 0)).toBe(0.5);
    expect(buyerEV(posteriorP(0, 0), 2)).toBeCloseTo(-0.4, 10);
  });
  it("blind buyer with no trade edge loses 0.4 per call", () => {
    expect(buyerEV(0.5, 0)).toBeCloseTo(-0.4, 10);
  });
  it("EV rises with the seller's hit rate once the trade matters", () => {
    expect(buyerEV(posteriorP(8, 2), 2)).toBeGreaterThan(buyerEV(posteriorP(2, 8), 2));
    expect(buyerEV(posteriorP(8, 2), 2)).toBeGreaterThan(0);
  });
  it("break-even p makes EV zero", () => {
    for (const te of [1.5, 2, 3]) expect(buyerEV(breakEvenP(te), te)).toBeCloseTo(0, 10);
  });
  it("rankCalls puts the better seller first", () => {
    const c = (id: string, seller: string) => ({ id, seller, sellerEvm: "0x", sellerEns: null, status: "open" as const, expiry: 9e9, buyDeadline: 9e9, priceHbar: 1, coverHbar: 0.6, bondHbar: 0.6, buyers: 0, maxBuyers: 3 });
    const r = rankCalls([c("1", "a"), c("2", "b")], [{ label: "a", hits: 5, misses: 0 }, { label: "b", hits: 0, misses: 5 }], 2);
    expect(r[0].callId).toBe("1");
  });
});

describe("trade sizing", () => {
  it("is a fixed size (1 HBAR by default), never above the cap, and does not depend on the call's terms", () => {
    expect(swapSize()).toBe(1);
    expect(swapSize(1, 2)).toBe(1);
    expect(swapSize(1.239, 2)).toBe(1.23);
    expect(swapSize(5, 2)).toBe(2);
    expect(swapSize(-1, 2)).toBe(0);
    expect(swapSize(Number.NaN, 2)).toBe(0);
  });
  it("trades the called direction", () => {
    expect(sideFor(true)).toBe("buy_hbar");
    expect(sideFor(false)).toBe("sell_hbar");
  });
});
