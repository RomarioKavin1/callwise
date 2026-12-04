// Buyer-side guards found by a live "brand-new user" run: no self-buy, a balance check before paying, plain errors
// for bad ids and unknown calls, and no payment to an unanchored CALLWISE_API endpoint.
import { afterEach, describe, expect, it, vi } from "vitest";
import { BuyError, fundHint, isPreflightFailure, payToAnchorProblem, checkTerms } from "../src/buy.ts";
import { parseCallId, quote, rankCalls, shortSeller, whyNotBuyable, type ApiCall, type Market } from "../src/market.ts";
import { assertBuyFunds, cappedPayment } from "../src/purchase.ts";
import { spentLast24h } from "../src/store.ts";
import { fundsProblem } from "../src/wallet.ts";

const now = 1_000_000;
const ME = "0x" + "ab".repeat(20);
const call = (id: string, extra: Partial<ApiCall> = {}): ApiCall => ({
  id, seller: "momo", sellerEvm: "0x" + "11".repeat(20), sellerEns: null, status: "open", expiry: now + 3600, buyDeadline: now + 600,
  priceHbar: 1, coverHbar: 0.6, bondHbar: 0.6, buyers: 0, maxBuyers: 3, ...extra,
});
const good = [{ label: "momo", hits: 9, misses: 1 }, { label: ME, hits: 20, misses: 0 }];

describe("a seller can't buy its own call", () => {
  it("rankCalls skips calls whose seller EVM is yours (any case), so `buy best` never picks one", () => {
    const mine = call("1001", { seller: ME, sellerEvm: ME.toUpperCase().replace("0X", "0x") });
    const r = rankCalls([mine, call("1002")], good, 2, now, { id: "0.0.5", evm: ME });
    expect(r.map((q) => q.callId)).toEqual(["1002"]);
    // without an EVM (old callers pass just the account id) nothing changes
    expect(rankCalls([mine, call("1002")], good, 2, now, "0.0.5").map((q) => q.callId).sort()).toEqual(["1001", "1002"]);
  });
  it("`buy <id>` on your own call is refused with a reason", () => {
    expect(whyNotBuyable(call("1001", { sellerEvm: ME }), "1001", { id: "0.0.5", evm: ME }, now)).toMatch(/you are the seller of call #1001/);
  });
});

describe("bad input and unknown calls", () => {
  it("call ids must be numbers", () => {
    expect(() => parseCallId("abc")).toThrow(/call id must be a number/);
    expect(parseCallId("#1002")).toBe("1002");
    expect(parseCallId("0012")).toBe("12");
  });
  it("reasons for an id that can't be bought", () => {
    expect(whyNotBuyable(null, "99999", {}, now)).toBe("call #99999 not found");
    expect(whyNotBuyable(call("1002", { buyerAccounts: ["0.0.5"] }), "1002", { id: "0.0.5" }, now)).toMatch(/^you already hold #1002 — run `npx tsx cli.ts verify 1002`/);
    expect(whyNotBuyable(call("1002", { status: "settled" }), "1002", {}, now)).toMatch(/is settled/);
    expect(whyNotBuyable(call("1002", { buyers: 3 }), "1002", {}, now)).toMatch(/full/);
  });

  afterEach(() => vi.unstubAllGlobals());
  function stubMarket(open: ApiCall[], byId: Record<string, ApiCall> = {}) {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const u = new URL(url);
      if (u.pathname === "/calls") return new Response(JSON.stringify({ items: open }));
      if (u.pathname === "/sellers") return new Response(JSON.stringify({ items: [] }));
      const m = /^\/calls\/(\d+)$/.exec(u.pathname);
      if (m) return byId[m[1]] ? new Response(JSON.stringify(byId[m[1]])) : new Response('{"error":"unknown call"}', { status: 404 });
      return new Response("{}", { status: 404 });
    }));
  }
  const m: Market = { api: "http://market.test", source: "ens", ens: null };
  it("quote <id> for an unknown call says 'not found' (not 'no open calls')", async () => {
    stubMarket([call("1002", { buyDeadline: Math.floor(Date.now() / 1000) + 600 })]);
    const r = await quote(m, "99999", 2, { id: "0.0.5" });
    expect(r.quote).toBeNull();
    expect(r.problem).toBe("call #99999 not found");
  });
  it("quote best skips your own call and never returns a negative-EV call", async () => {
    const t = Math.floor(Date.now() / 1000);
    stubMarket([call("1003", { buyDeadline: t + 600, sellerEvm: ME })]);
    expect((await quote(m, "best", 2, { id: "0.0.5", evm: ME })).quote).toBeNull();
    stubMarket([call("1004", { buyDeadline: t + 600 })]); // unknown seller: p 0.5, EV < 0 at tradeEdge 2
    const r = await quote(m, "best", 2, { id: "0.0.5", evm: ME });
    expect(r.ranked[0].ev).toBeLessThan(0);
    expect(r.quote).toBeNull();
  });
  it("an unregistered seller shows as a short address", () => {
    expect(shortSeller("0x1234567890abcdef1234567890abcdef1234abcd")).toBe("0x1234…abcd");
    expect(shortSeller("momo")).toBe("momo");
  });
});

describe("balance before paying", () => {
  it("names the balance, the need and the account", () => {
    expect(fundsProblem(0.4, 1.05, "0.0.77", "a buy")).toBe("wallet has 0.4 HBAR; a buy needs about 1.05. Fund 0.0.77 and retry");
    expect(fundsProblem(1.05, 1.05, "0.0.77", "a buy")).toBeNull();
    expect(fundsProblem(null, 1.05, "0.0.77", "a buy")).toBeNull(); // mirror unreachable: don't block
  });
  it("assertBuyFunds wants the price plus ~0.05 HBAR of fees", async () => {
    await expect(assertBuyFunds("0.0.77", async () => 1.0)).rejects.toThrow("wallet has 1 HBAR; a buy needs about 1.05. Fund 0.0.77 and retry");
    await expect(assertBuyFunds("0.0.77", async () => 3)).resolves.toBeUndefined();
  });
  it("the facilitator's preflight failure maps to the funding hint and frees the spend reservation", async () => {
    expect(isPreflightFailure('{"error":"invalid_exact_hedera_payload_preflight_failed"}')).toBe(true);
    expect(fundHint("0.0.77", 1.05)).toMatch(/Fund 0\.0\.77 and retry/);
    const pay = async (signed: (a: bigint) => void) => {
      signed(100_000_000n);
      throw new BuyError(fundHint("0.0.77", 1.05), false, undefined, undefined, true);
    };
    await expect(cappedPayment("1002", 1, pay, () => ({ hbar: 1, tx: "x", callId: "1002" }), async () => false)).rejects.toThrow(/Fund 0\.0\.77/);
    expect(spentLast24h().hbar).toBe(0);
  });
});

describe("payTo anchor when the endpoint came from CALLWISE_API", () => {
  const env = (o: Record<string, string> = {}) => o as NodeJS.ProcessEnv;
  const fromEnv: Market = { api: "http://x", source: "env", ens: null };
  it("refuses without CALLWISE_PAYTO or --trust-api; ENS-found markets are unaffected", () => {
    expect(payToAnchorProblem(fromEnv, false, env())).toMatch(/CALLWISE_PAYTO.*--trust-api/);
    expect(payToAnchorProblem(fromEnv, true, env())).toBeNull();
    expect(payToAnchorProblem(fromEnv, false, env({ CALLWISE_PAYTO: "0.0.11720116" }))).toBeNull();
    expect(payToAnchorProblem(fromEnv, false, env({ CALLWISE_TRUST_API: "1" }))).toBeNull();
    expect(payToAnchorProblem({ ...fromEnv, source: "ens" }, false, env())).toBeNull();
  });
  it("CALLWISE_PAYTO is enforced on the terms like ENS callwise.payTo", () => {
    const t = { payTo: "0.0.666", amountTinybar: 100_000_000n, asset: "0.0.0", network: "hedera:testnet" };
    process.env.CALLWISE_PAYTO = "0.0.11720116";
    try {
      expect(checkTerms(t, fromEnv)).toMatch(/does not match CALLWISE_PAYTO 0\.0\.11720116/);
      expect(checkTerms({ ...t, payTo: "0.0.11720116" }, fromEnv)).toBeNull();
    } finally {
      delete process.env.CALLWISE_PAYTO;
    }
  });
});
