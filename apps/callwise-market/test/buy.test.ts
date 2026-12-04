import { describe, expect, it, vi } from "vitest";
import { DEADLINE_SETTLE_S, PENDING_GRACE_S, REFUND_CONFIRM_S, completeBuy, coverSurelyFailed, findRefundOnMirror, recordPaid, refundMemo, refundVoidFees, retryRefunds, type BuyDeps } from "../src/buy.ts";
import { Books } from "../src/market.ts";
import { Store, type CallRec } from "../src/store.ts";
import type { LedgerLine } from "../src/ledger.ts";

const house = new Set(["0.0.11720116"]);
const nowS = () => Math.floor(Date.now() / 1000);
const call = (id: string, over: Partial<CallRec> = {}): CallRec => ({ id, seller: "0x" + "1".repeat(40), sellerName: "momo", commit: "0x", up: true, salt: "0x", horizon: 3600, postedAt: 1, expiry: 3601, buyDeadline: nowS() + 900, revealDeadline: 5401, startPrice: "5000000", coverPerBuyer: "80000000", bondPerBuyer: "80000000", maxBuyers: 3, buyers: [], hcs: {}, ...over });
const EVM = "0x" + "b".repeat(40);

function setup(over: Partial<BuyDeps> = {}) {
  const store = new Store(null);
  store.state.calls["0"] = call("0");
  const books = new Books(store, house, null);
  const deps: BuyDeps = {
    books,
    store,
    resolveEvm: vi.fn(async () => EVM),
    cover: vi.fn(async () => "0xcover"),
    refund: vi.fn(async () => "0.0.11720116@1.2"),
    trackFee: vi.fn(),
    isBuyer: vi.fn(async () => false),
    findRefund: vi.fn(async () => null),
    createdByHouse: vi.fn(async () => false),
    ...over,
  };
  const lines = () => store.state.ledger.map((r) => JSON.parse(r.json) as LedgerLine);
  return { store, books, deps, lines };
}
const pay = { payer: "0.0.777", transaction: "0.0.7162784@1.1" };
const pending = (store: Store, over: Record<string, unknown> = {}) => (store.state.payments[pay.transaction] = { callId: "0", payer: pay.payer, status: "pending", at: 1, ...over });

describe("buy flow", () => {
  it("books the x402 revenue, covers for the payer's EVM address and records the buyer", async () => {
    const { deps, store, lines } = setup();
    const r = await completeBuy(deps, "0", pay);
    expect(r.ok).toBe(true);
    expect(deps.cover).toHaveBeenCalledWith(0n, EVM, 80_000_000n);
    expect(lines().map((l) => [l.kind, l.what.split(" ")[0], l.amountTinybar, l.outside])).toEqual([
      ["revenue", "x402", "100000000", true],
      ["cost", "cover", "80000000", true],
    ]);
    expect(store.state.calls["0"].buyers).toHaveLength(1);
    expect(store.state.payments[pay.transaction].status).toBe("covered");
    expect(store.state.outbox.filter((o) => o.topic === "calls")).toHaveLength(1);
  });

  it("refunds 1 HBAR (memo names the payment) and books the refund when cover reverts and the chain has no cover", async () => {
    const { deps, store, lines } = setup({ cover: vi.fn(async () => { throw new Error("execution reverted: Full()"); }) });
    const r = await completeBuy(deps, "0", pay);
    expect(r).toMatchObject({ ok: false, refundTx: "0.0.11720116@1.2" });
    expect(deps.isBuyer).toHaveBeenCalledWith(0n, EVM); // asked the chain first
    expect(deps.refund).toHaveBeenCalledWith("0.0.777", 100_000_000n, `callwise refund ${pay.transaction}`);
    expect(lines().map((l) => [l.kind, l.what.split(" ")[0], l.amountTinybar])).toEqual([
      ["revenue", "x402", "100000000"],
      ["cost", "refund", "100000000"],
    ]);
    expect(store.state.payments[pay.transaction].status).toBe("refunded");
    expect(store.state.calls["0"].buyers).toHaveLength(0);
  });

  it("refunds when the payer's EVM address can't be resolved (no cover was sent)", async () => {
    const { deps } = setup({ resolveEvm: vi.fn(async () => { throw new Error("mirror 500"); }) });
    expect((await completeBuy(deps, "0", pay)).ok).toBe(false);
    expect(deps.cover).not.toHaveBeenCalled();
    expect(deps.isBuyer).not.toHaveBeenCalled();
    expect(deps.refund).toHaveBeenCalledOnce();
  });

  // fix 1a
  it("cover landed but the wait threw: the chain says covered, so it's a success and nothing is refunded", async () => {
    const { deps, store, lines } = setup({ cover: vi.fn(async () => { throw new Error("timeout waiting for receipt"); }), isBuyer: vi.fn(async () => true) });
    const r = await completeBuy(deps, "0", pay);
    expect(r.ok).toBe(true);
    expect(deps.refund).not.toHaveBeenCalled();
    expect(store.state.payments[pay.transaction].status).toBe("covered");
    expect(store.state.calls["0"].buyers).toHaveLength(1);
    expect(lines().map((l) => l.what)).toEqual(["x402 buy call #0", "cover call #0 (confirmed on-chain after an error)"]);
  });

  it("cover outcome unknown (RPC error, not a revert): holds the payment pending instead of refunding", async () => {
    const { deps, store } = setup({ cover: vi.fn(async () => { throw new Error("socket hang up"); }) });
    const r = await completeBuy(deps, "0", pay);
    expect(r).toMatchObject({ ok: false, pending: true, refundTx: null });
    expect(deps.refund).not.toHaveBeenCalled();
    expect(store.state.payments[pay.transaction]).toMatchObject({ status: "pending", evm: EVM });
    // the retry loop leaves it alone while the cover could still land...
    expect(await retryRefunds(deps)).toBe(0);
    expect(deps.refund).not.toHaveBeenCalled();
    // ...and refunds once the buy window has closed and the chain still shows no cover
    store.state.calls["0"].buyDeadline = nowS() - DEADLINE_SETTLE_S - 1;
    expect(await retryRefunds(deps)).toBe(1);
    expect(store.state.payments[pay.transaction].status).toBe("refunded");
  });

  it("isBuyer unreadable after a revert: holds pending (never refunds blind)", async () => {
    const { deps, store } = setup({ cover: vi.fn(async () => { throw new Error("execution reverted"); }), isBuyer: vi.fn(async () => { throw new Error("hashio 503"); }) });
    const r = await completeBuy(deps, "0", pay);
    expect(r).toMatchObject({ ok: false, pending: true });
    expect(deps.refund).not.toHaveBeenCalled();
    expect(store.state.payments[pay.transaction].status).toBe("pending");
  });

  it("a second payment by the same buyer on the same call (DuplicateBuyer) is refunded, not credited to the first cover", async () => {
    const { deps, store } = setup({ cover: vi.fn(async () => { throw new Error("execution reverted: DuplicateBuyer()"); }), isBuyer: vi.fn(async () => true) });
    store.state.calls["0"].buyers.push({ account: pay.payer, evm: EVM, paymentTx: "earlier@1.0", at: 1 });
    const r = await completeBuy(deps, "0", pay);
    expect(r).toMatchObject({ ok: false, refundTx: "0.0.11720116@1.2" });
  });

  it("is idempotent per payment transaction", async () => {
    const { deps } = setup();
    await completeBuy(deps, "0", pay);
    await completeBuy(deps, "0", pay);
    expect(deps.cover).toHaveBeenCalledOnce();
  });

  it("coverSurelyFailed: reverts and rejected estimates yes, timeouts and transport errors no", () => {
    expect(coverSurelyFailed(new Error("cover reverted (0xabc)"))).toBe(true);
    expect(coverSurelyFailed(Object.assign(new Error("x"), { code: "CALL_EXCEPTION" }))).toBe(true);
    expect(coverSurelyFailed(new Error("BuyWindowClosed()"))).toBe(true);
    expect(coverSurelyFailed(new Error("timeout"))).toBe(false);
    expect(coverSurelyFailed(new Error("fetch failed"))).toBe(false);
  });
});

describe("refunds (fix 1b): a landed refund is never sent twice", () => {
  it("retries a refund that failed, but only after checking the mirror node and waiting out its lag", async () => {
    let fail = true;
    const { deps, store, lines } = setup({ cover: vi.fn(async () => { throw new Error("BuyWindowClosed"); }), refund: vi.fn(async () => { if (fail) throw new Error("busy"); return "r@2.2"; }) });
    const r = await completeBuy(deps, "0", pay);
    expect(r).toMatchObject({ ok: false, refundTx: null });
    expect(store.state.payments[pay.transaction].status).toBe("refund-failed");
    fail = false;
    expect(await retryRefunds(deps)).toBe(0); // the mirror shows nothing yet, but it may lag: wait
    expect(deps.findRefund).toHaveBeenCalledWith("0.0.777", 100_000_000n, refundMemo(pay.transaction), expect.any(Number));
    expect(deps.refund).toHaveBeenCalledOnce();
    store.state.payments[pay.transaction].refundAttemptAt = nowS() - REFUND_CONFIRM_S - 1;
    expect(await retryRefunds(deps)).toBe(1);
    expect(store.state.payments[pay.transaction].status).toBe("refunded");
    expect(lines().at(-1)!.what).toMatch(/^refund call #0 \(retry\)/);
    expect(await retryRefunds(deps)).toBe(0); // idempotent
    expect(lines().filter((l) => l.what.startsWith("refund"))).toHaveLength(1);
  });

  it("the refund landed but getReceipt threw: found on the mirror, booked once, not re-sent", async () => {
    const { deps, store, lines } = setup({
      cover: vi.fn(async () => { throw new Error("execution reverted: Full()"); }),
      refund: vi.fn(async () => { throw new Error("receipt: timeout"); }),
      findRefund: vi.fn(async () => "0.0.11720116-1-5"),
    });
    await completeBuy(deps, "0", pay);
    expect(store.state.payments[pay.transaction].status).toBe("refund-failed");
    expect(await retryRefunds(deps)).toBe(1);
    expect(deps.refund).toHaveBeenCalledOnce(); // never a second transfer
    expect(store.state.payments[pay.transaction]).toMatchObject({ status: "refunded", refundTx: "0.0.11720116-1-5" });
    expect(lines().filter((l) => l.what.startsWith("refund"))).toHaveLength(1);
  });

  it("mirror unreadable: neither re-sends nor marks refunded", async () => {
    const { deps, store } = setup({ findRefund: vi.fn(async () => { throw new Error("mirror 503"); }) });
    pending(store, { status: "refund-failed", refundAttemptAt: 1, evm: EVM, revenueBooked: true });
    expect(await retryRefunds(deps)).toBe(0);
    expect(deps.refund).not.toHaveBeenCalled();
    expect(store.state.payments[pay.transaction].status).toBe("refund-failed");
  });

  it("findRefundOnMirror matches memo, payer, amount and the market as payer", async () => {
    const memo = refundMemo(pay.transaction);
    const b64 = (s: string) => Buffer.from(s).toString("base64");
    const pages: Record<string, unknown> = {
      first: { transactions: [
        { transaction_id: "0.0.11720116-1-1", memo_base64: b64("callwise refund other@1.1"), result: "SUCCESS", transfers: [{ account: "0.0.777", amount: 100_000_000 }] },
        { transaction_id: "0.0.11720116-1-2", memo_base64: b64(memo), result: "SUCCESS", transfers: [{ account: "0.0.777", amount: 99 }] },
      ], links: { next: "/api/v1/transactions?page=2" } },
      second: { transactions: [{ transaction_id: "0.0.11720116-1-3", memo_base64: b64(memo), result: "SUCCESS", transfers: [{ account: "0.0.11720116", amount: -100_000_000 }, { account: "0.0.777", amount: 100_000_000 }] }], links: { next: null } },
    };
    const seen: string[] = [];
    const mirror = async (p: string) => (seen.push(p), (p.includes("page=2") ? pages.second : pages.first) as never);
    expect(await findRefundOnMirror(mirror, "0.0.11720116", "0.0.777", 100_000_000n, memo, 1000)).toBe("0.0.11720116-1-3");
    expect(seen[0]).toContain("account.id=0.0.11720116");
    expect(seen[0]).toContain("timestamp=gt:1000");
    expect(seen[1]).toBe("/transactions?page=2");
    expect(await findRefundOnMirror(async () => ({ transactions: [] }), "0.0.11720116", "0.0.777", 100_000_000n, memo, 1000)).toBeNull();
  });
});

describe("house payers", () => {
  it("a payer created by a house account joins the persisted house set; earlier lines get one correction note", async () => {
    const { deps, store, lines, books } = setup({ createdByHouse: vi.fn(async () => true) });
    books.book({ kind: "revenue", what: "x402 buy call #0", amountTinybar: 100_000_000n, counterparty: pay.payer, tx: "older@1.0", callId: "0" });
    expect(lines()[0].outside).toBe(true);
    await completeBuy(deps, "0", pay);
    expect(store.state.houseExtra).toEqual(["0.0.777"]);
    expect(lines().map((l) => [l.kind, l.outside])).toEqual([["revenue", true], ["note", false], ["revenue", false], ["cost", false]]);
    expect(lines()[1].what).toMatch(/reclassify 1 line\(s\).*house #0/);
    // survives a restart: a new Books on the same store knows the payer is ours
    expect(new Books(store, new Set(house), null).house.has("0.0.777")).toBe(true);
    expect(books.reclassify()).toBeNull(); // published once
  });
});

describe("pending payments (fix 1c): settled, then a crash", () => {
  it("recordPaid persists the payment before anything else, once", () => {
    const { store } = setup();
    expect(recordPaid(store, "0", pay)).toBe(true);
    expect(store.state.payments[pay.transaction]).toMatchObject({ status: "pending", payer: "0.0.777", amountTinybar: "100000000" });
    expect(recordPaid(store, "0", pay)).toBe(false);
  });

  it("completeBuy picks up a payment the API recorded", async () => {
    const { deps, store } = setup();
    recordPaid(store, "0", pay);
    expect((await completeBuy(deps, "0", pay)).ok).toBe(true);
    expect(store.state.payments[pay.transaction].status).toBe("covered");
  });

  it("pending, never covered (crashed before completeBuy): books the revenue, then refunds after the grace", async () => {
    const { deps, store, lines } = setup();
    recordPaid(store, "0", pay);
    expect(await retryRefunds(deps)).toBe(0); // fresh: the buy may still be running
    store.state.payments[pay.transaction].at = nowS() - PENDING_GRACE_S - 1;
    expect(await retryRefunds(deps)).toBe(1);
    expect(deps.isBuyer).toHaveBeenCalled();
    expect(lines().map((l) => l.what.split(" ")[0])).toEqual(["x402", "refund"]);
    expect(store.state.payments[pay.transaction].status).toBe("refunded");
  });

  it("after a crash mid-buy, books a cover that landed instead of refunding", async () => {
    const { deps, store, lines } = setup({ isBuyer: vi.fn(async () => true) });
    pending(store);
    await retryRefunds(deps);
    expect(deps.refund).not.toHaveBeenCalled();
    expect(store.state.payments[pay.transaction].status).toBe("covered");
    expect(lines().at(-1)!.what).toMatch(/recovered/);
  });

  it("after a crash mid-buy with no cover on-chain, refunds", async () => {
    const { deps, store } = setup({ isBuyer: vi.fn(async () => false) });
    pending(store);
    await retryRefunds(deps);
    expect(deps.refund).toHaveBeenCalledOnce();
    expect(store.state.payments[pay.transaction].status).toBe("refunded");
  });

  it("a crash during the refund (pending + refund sent): asks the mirror before sending again", async () => {
    const { deps, store } = setup({ findRefund: vi.fn(async () => "0.0.11720116-9-9") });
    pending(store, { refundAttemptAt: 2, revenueBooked: true });
    expect(await retryRefunds(deps)).toBe(1);
    expect(deps.refund).not.toHaveBeenCalled();
    expect(store.state.payments[pay.transaction].status).toBe("refunded");
  });

  it("skips records it can't act on (unparsed payer)", async () => {
    const { deps, store } = setup();
    store.state.payments["unparsed:1"] = { callId: "0", payer: "?", status: "pending", at: 1 };
    expect(await retryRefunds(deps)).toBe(0);
    expect(deps.refund).not.toHaveBeenCalled();
  });
});

describe("void fee back", () => {
  const voidCall = (over: Partial<CallRec> = {}) => call("1001", { v: 2, settled: true, outcome: "void", settledAt: 1000, coverPerBuyer: "60000000", buyers: [{ account: "0.0.777", evm: EVM, paymentTx: "0.0.777@1.1", at: 900 }], ...over });
  it("hands back price - cover once per x402 buyer, and books it as voidfee", async () => {
    const { deps, store, lines } = setup();
    store.state.calls["1001"] = voidCall();
    expect(await refundVoidFees(deps, 100_000_000n, 2000)).toBe(1);
    expect(deps.refund).toHaveBeenCalledWith("0.0.777", 40_000_000n, "callwise void fee back #1001 0.0.777@1.1");
    expect(lines().map((l) => [l.kind, l.what.split(" ")[0], l.amountTinybar])).toEqual([["cost", "voidfee", "40000000"]]);
    expect(await refundVoidFees(deps, 100_000_000n, 2000)).toBe(0); // idempotent
    expect(deps.refund).toHaveBeenCalledTimes(1);
  });
  it("adopts a fee-back the mirror already shows instead of sending again", async () => {
    const { deps, store } = setup({ findRefund: vi.fn(async () => "0.0.11720116-1-2") });
    store.state.calls["1001"] = voidCall();
    expect(await refundVoidFees(deps, 100_000_000n, 2000)).toBe(0);
    expect(deps.refund).not.toHaveBeenCalled();
    expect(store.state.calls["1001"].buyers[0].feeBackTx).toBe("0.0.11720116-1-2");
  });
  it("waits for the mirror after a send, skips v1, hits, and buyers without an x402 payment", async () => {
    const { deps, store } = setup();
    store.state.calls["1001"] = voidCall({ buyers: [{ account: "0.0.777", evm: EVM, paymentTx: "0.0.777@1.1", at: 900, feeBackSentAt: 1990 }] });
    store.state.calls["5"] = voidCall({ id: "5", v: 1 });
    store.state.calls["1002"] = voidCall({ id: "1002", outcome: "hit" });
    store.state.calls["1003"] = voidCall({ id: "1003", buyers: [{ account: EVM, evm: EVM, paymentTx: "", at: 900 }] });
    expect(await refundVoidFees(deps, 100_000_000n, 2000)).toBe(0);
    expect(deps.refund).not.toHaveBeenCalled();
  });
});
