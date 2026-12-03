import { describe, expect, it, vi } from "vitest";
import { completeBuy, retryRefunds, type BuyDeps } from "../src/buy.ts";
import { Books } from "../src/market.ts";
import { Store, type CallRec } from "../src/store.ts";
import type { LedgerLine } from "../src/ledger.ts";

const house = new Set(["0.0.11720116"]);
const call = (id: string): CallRec => ({ id, seller: "0x" + "1".repeat(40), sellerName: "momo", commit: "0x", up: true, salt: "0x", horizon: 3600, postedAt: 1, expiry: 3601, buyDeadline: 901, revealDeadline: 5401, startPrice: "5000000", coverPerBuyer: "80000000", bondPerBuyer: "80000000", maxBuyers: 3, buyers: [], hcs: {} });

function setup(over: Partial<BuyDeps> = {}) {
  const store = new Store(null);
  store.state.calls["0"] = call("0");
  const books = new Books(store, house, null);
  const deps: BuyDeps = {
    books,
    store,
    resolveEvm: vi.fn(async () => "0x" + "b".repeat(40)),
    cover: vi.fn(async () => "0xcover"),
    refund: vi.fn(async () => "0.0.11720116@1.2"),
    trackFee: vi.fn(),
    ...over,
  };
  const lines = () => store.state.ledger.map((r) => JSON.parse(r.json) as LedgerLine);
  return { store, books, deps, lines };
}
const pay = { payer: "0.0.777", transaction: "0.0.7162784@1.1" };

describe("buy flow", () => {
  it("books the x402 revenue, covers for the payer's EVM address and records the buyer", async () => {
    const { deps, store, lines } = setup();
    const r = await completeBuy(deps, "0", pay);
    expect(r.ok).toBe(true);
    expect(deps.cover).toHaveBeenCalledWith(0n, "0x" + "b".repeat(40), 80_000_000n);
    expect(lines().map((l) => [l.kind, l.what.split(" ")[0], l.amountTinybar, l.outside])).toEqual([
      ["revenue", "x402", "100000000", true],
      ["cost", "cover", "80000000", true],
    ]);
    expect(store.state.calls["0"].buyers).toHaveLength(1);
    expect(store.state.payments[pay.transaction].status).toBe("covered");
    expect(store.state.outbox.filter((o) => o.topic === "calls")).toHaveLength(1);
  });

  it("refunds 1 HBAR and books the refund when cover fails", async () => {
    const { deps, store, lines } = setup({ cover: vi.fn(async () => { throw new Error("execution reverted: Full()"); }) });
    const r = await completeBuy(deps, "0", pay);
    expect(r).toMatchObject({ ok: false, refundTx: "0.0.11720116@1.2" });
    expect(deps.refund).toHaveBeenCalledWith("0.0.777", 100_000_000n);
    expect(lines().map((l) => [l.kind, l.what.split(" ")[0], l.amountTinybar])).toEqual([
      ["revenue", "x402", "100000000"],
      ["cost", "refund", "100000000"],
    ]);
    expect(store.state.payments[pay.transaction].status).toBe("refunded");
    expect(store.state.calls["0"].buyers).toHaveLength(0);
  });

  it("refunds when the payer's EVM address can't be resolved", async () => {
    const { deps } = setup({ resolveEvm: vi.fn(async () => { throw new Error("mirror 500"); }) });
    expect((await completeBuy(deps, "0", pay)).ok).toBe(false);
    expect(deps.cover).not.toHaveBeenCalled();
    expect(deps.refund).toHaveBeenCalledOnce();
  });

  it("retries a refund that failed", async () => {
    let fail = true;
    const { deps, store, lines } = setup({ cover: vi.fn(async () => { throw new Error("BuyWindowClosed"); }), refund: vi.fn(async () => { if (fail) throw new Error("busy"); return "r@2.2"; }) });
    const r = await completeBuy(deps, "0", pay);
    expect(r).toMatchObject({ ok: false, refundTx: null });
    expect(store.state.payments[pay.transaction].status).toBe("refund-failed");
    fail = false;
    expect(await retryRefunds(deps)).toBe(1);
    expect(store.state.payments[pay.transaction].status).toBe("refunded");
    expect(lines().at(-1)!.what).toMatch(/^refund call #0 \(retry\)/);
    expect(await retryRefunds(deps)).toBe(0); // idempotent
  });

  it("is idempotent per payment transaction", async () => {
    const { deps } = setup();
    await completeBuy(deps, "0", pay);
    await completeBuy(deps, "0", pay);
    expect(deps.cover).toHaveBeenCalledOnce();
  });

  it("after a crash mid-buy, books a cover that landed instead of refunding", async () => {
    const { deps, store, lines } = setup({ isBuyer: vi.fn(async () => true) });
    store.state.payments[pay.transaction] = { callId: "0", payer: pay.payer, status: "pending", at: 1 };
    await retryRefunds(deps);
    expect(deps.refund).not.toHaveBeenCalled();
    expect(store.state.payments[pay.transaction].status).toBe("covered");
    expect(lines().at(-1)!.what).toMatch(/recovered/);
  });

  it("after a crash mid-buy with no cover on-chain, refunds", async () => {
    const { deps, store } = setup({ isBuyer: vi.fn(async () => false) });
    store.state.payments[pay.transaction] = { callId: "0", payer: pay.payer, status: "pending", at: 1 };
    await retryRefunds(deps);
    expect(deps.refund).toHaveBeenCalledOnce();
    expect(store.state.payments[pay.transaction].status).toBe("refunded");
  });
});
