import { describe, expect, it } from "vitest";
import { apiBaseFrom } from "../src/ens.ts";
import { breakEvenP, buyerEV, posteriorP, wilsonLower } from "../src/ev.ts";
import { rankCalls, type ApiCall } from "../src/market.ts";
import { checkTerms, parseKey } from "../src/buy.ts";

describe("ev", () => {
  it("matches the spec formula", () => {
    // EV = p*(edge - 1) + (1-p)*(0.2 - edge)  (price 1.0, cover 0.6, bond 0.6)
    expect(buyerEV(0.5, 0)).toBeCloseTo(-0.4, 10); // blind buyer loses 0.4
    expect(buyerEV(0.5, 0.5)).toBeCloseTo(-0.4, 10); // a coin flip is worth nothing to trade on either
    expect(buyerEV(0.8, 2)).toBeCloseTo(0.44, 10);
    expect(buyerEV(0.9, 2)).toBeGreaterThan(buyerEV(0.6, 2)); // better sellers are worth more
    expect(buyerEV(0, 0)).toBeCloseTo(0.2, 10);
    expect(buyerEV(1, 0)).toBeCloseTo(-1, 10);
  });
  it("Beta(1,1) posterior", () => {
    expect(posteriorP(0, 0)).toBe(0.5);
    expect(posteriorP(3, 1)).toBeCloseTo(4 / 6);
  });
  it("break-even p", () => {
    expect(breakEvenP(2)).toBeCloseTo(1.8 / 2.8, 10); // ~64 %
    expect(buyerEV(breakEvenP(2), 2)).toBeCloseTo(0, 10);
    expect(breakEvenP(1)).toBe(1); // a call that costs what acting on it earns is never worth buying
    expect(breakEvenP(0.5)).toBe(1);
  });
  it("wilson", () => {
    expect(wilsonLower(0, 0)).toBe(0);
    expect(wilsonLower(8, 10)).toBeCloseTo(0.4902, 3);
  });
});

describe("ranking", () => {
  const now = 1_000_000;
  const call = (id: string, seller: string, extra: Partial<ApiCall> = {}): ApiCall => ({
    id, seller, sellerEvm: "0x", sellerEns: null, status: "open", expiry: now + 3600, buyDeadline: now + 600,
    priceHbar: 1, coverHbar: 0.8, bondHbar: 0.8, buyers: 0, maxBuyers: 3, ...extra,
  });
  it("prefers the higher EV and drops unbuyable calls", () => {
    const r = rankCalls(
      [call("1", "good"), call("2", "bad"), call("3", "bad", { buyers: 3 }), call("4", "bad", { buyDeadline: now + 10 }), call("5", "bad", { status: "closed" })],
      [{ label: "good", hits: 9, misses: 1 }, { label: "bad", hits: 1, misses: 9 }],
      2,
      now,
    );
    expect(r.map((q) => q.callId)).toEqual(["1", "2"]); // the better seller is worth more once the trade counts
    expect(r[0].ev).toBeGreaterThan(0);
    expect(r[0]).not.toHaveProperty("confidence");
    expect(r[0]).toMatchObject({ coverHbar: 0.8, bondHbar: 0.8 });
  });
});

describe("endpoint and terms", () => {
  it("normalises agent-endpoint[x402]", () => {
    expect(apiBaseFrom("https://m.example/calls/:id/buy")).toBe("https://m.example");
    expect(apiBaseFrom("http://h:8790/")).toBe("http://h:8790");
    expect(apiBaseFrom("")).toBeNull();
  });
  const m = { api: "x", source: "ens" as const, ens: { payTo: "0.0.11720116" } as never };
  const t = { payTo: "0.0.11720116", amountTinybar: 100_000_000n, asset: "0.0.0", network: "hedera:testnet" };
  it("accepts the market's terms and rejects anything else", () => {
    expect(checkTerms(t, m)).toBeNull();
    expect(checkTerms({ ...t, payTo: "0.0.666" }, m)).toMatch(/payTo/);
    expect(checkTerms({ ...t, amountTinybar: 100_000_001n }, m)).toMatch(/cap/);
    expect(checkTerms({ ...t, asset: "0.0.5449" }, m)).toMatch(/HBAR/);
    expect(checkTerms({ ...t, network: "hedera:mainnet" }, m)).toMatch(/network/);
  });
  it("parses hex ECDSA keys with or without 0x", () => {
    const hex = "a".repeat(64);
    expect(parseKey(hex).toStringRaw()).toBe(parseKey("0x" + hex).toStringRaw());
  });
});
