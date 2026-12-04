// A seller can't buy its own call: refused before settlement when the payload names the payer, else refunded
// (through the idempotent refund path) after settlement, never covered.
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { AccountId, Hbar, TransactionId, TransferTransaction } from "@hiero-ledger/sdk";
import { hexlify, randomBytes } from "ethers";
import { SELF_BUY, completeBuy, retryRefunds, type BuyDeps } from "../src/buy.ts";
import { payerFromPayload, startApi, type X402 } from "../src/api.ts";
import { ECON, HORIZON_S } from "../src/config.ts";
import { Books } from "../src/market.ts";
import { Store, type CallRec } from "../src/store.ts";

const SELLER = "0x" + "5e".repeat(20);
const nowS = () => Math.floor(Date.now() / 1000);
const rec = (id: string, over: Partial<CallRec> = {}): CallRec => {
  const t = nowS();
  return { id, v: 2, seller: SELLER, commit: "0x" + "0".repeat(64), up: true, salt: hexlify(randomBytes(32)), sealed: true, horizon: HORIZON_S, postedAt: t, expiry: t + HORIZON_S, buyDeadline: t + 900, revealDeadline: t + HORIZON_S + 1800, coverPerBuyer: ECON.cover.toString(), bondPerBuyer: ECON.bond.toString(), maxBuyers: 3, buyers: [], hcs: {}, ...over } as CallRec;
};
const pay = { payer: "0.0.777", transaction: "0.0.777@1.1" };

function deps(store: Store, over: Partial<BuyDeps> = {}): BuyDeps {
  return {
    books: new Books(store, new Set(["0.0.11720116"]), null),
    store,
    resolveEvm: vi.fn(async () => SELLER.toUpperCase().replace("0X", "0x")),
    cover: vi.fn(async () => "0xcover"),
    refund: vi.fn(async () => "0.0.11720116@2.2"),
    trackFee: vi.fn(),
    isBuyer: vi.fn(async () => false),
    findRefund: vi.fn(async () => null),
    createdByHouse: vi.fn(async () => false),
    ...over,
  };
}

describe("self-buy after settlement", () => {
  it("is never covered: the payment is refunded with the reason 'buyer is the seller'", async () => {
    const store = new Store(null);
    store.state.calls["1001"] = rec("1001");
    const d = deps(store);
    const r = await completeBuy(d, "1001", pay);
    expect(r).toMatchObject({ ok: false, error: SELF_BUY, refundTx: "0.0.11720116@2.2" });
    expect(d.cover).not.toHaveBeenCalled();
    expect(d.refund).toHaveBeenCalledWith("0.0.777", 100_000_000n, "callwise refund 0.0.777@1.1");
    expect(store.state.payments[pay.transaction]).toMatchObject({ status: "refunded", refundBooked: true });
    expect(store.state.calls["1001"].buyers).toHaveLength(0);
    // idempotent: a second pass neither covers nor refunds again
    expect(await completeBuy(d, "1001", pay)).toMatchObject({ ok: false, error: "payment already processed" });
    expect(await retryRefunds(d)).toBe(0);
    expect(d.refund).toHaveBeenCalledTimes(1);
  });
  it("a failed refund is retried by the retry loop, still without a cover", async () => {
    const store = new Store(null);
    store.state.calls["1001"] = rec("1001");
    const refund = vi.fn().mockRejectedValueOnce(new Error("busy")).mockResolvedValue("0.0.11720116@3.3");
    const d = deps(store, { refund });
    expect(await completeBuy(d, "1001", pay)).toMatchObject({ ok: false, refundTx: null });
    expect(store.state.payments[pay.transaction].status).toBe("refund-failed");
    store.state.payments[pay.transaction].refundAttemptAt = nowS() - 600; // past REFUND_CONFIRM_S, mirror shows none
    expect(await retryRefunds(d)).toBe(1);
    expect(store.state.payments[pay.transaction]).toMatchObject({ status: "refunded", refundTx: "0.0.11720116@3.3" });
    expect(d.cover).not.toHaveBeenCalled();
  });
  it("another buyer is covered as usual", async () => {
    const store = new Store(null);
    store.state.calls["1001"] = rec("1001");
    const d = deps(store, { resolveEvm: vi.fn(async () => "0x" + "b".repeat(40)) });
    expect(await completeBuy(d, "1001", pay)).toMatchObject({ ok: true });
  });
});

describe("self-buy before settlement", () => {
  it("payerFromPayload reads the debited account of a cryptoTransfer payload, or payload.payer", () => {
    const tx = new TransferTransaction()
      .addHbarTransfer("0.0.777", Hbar.fromTinybars(-100_000_000))
      .addHbarTransfer("0.0.11720116", Hbar.fromTinybars(100_000_000))
      .setTransactionId(TransactionId.generate("0.0.6000"))
      .setNodeAccountIds([new AccountId(3)])
      .freeze();
    const b64 = Buffer.from(tx.toBytes()).toString("base64");
    expect(payerFromPayload({ payload: { transaction: b64 } })).toBe("0.0.777");
    expect(payerFromPayload({ payload: { payer: "0.0.42", executor: "0.0.1", authorization: "0x" } })).toBe("0.0.42");
    expect(payerFromPayload({ payload: { transaction: "not base64 of a tx" } })).toBeNull();
    expect(payerFromPayload(null)).toBeNull();
  });

  it("the API refuses (409) before settling when the payer is the call's seller", async () => {
    const store = new Store(null);
    store.state.calls["1001"] = rec("1001");
    const settle = vi.fn();
    const x402: X402 = {
      init: async () => {},
      http: {
        processHTTPRequest: (async () => ({ type: "payment-verified", paymentPayload: { payload: { payer: "0.0.777" } }, paymentRequirements: {} })) as never,
        processSettlement: settle as never,
      },
    };
    const stub = { store, market: { id: "0.0.11720116" }, escrow: () => ({ contractId: "0.0.1" }), topics: () => null, outsideLabel: () => undefined, payerEvm: async () => SELLER };
    const server = startApi(stub as never, 0, { x402 });
    await new Promise((ok) => server.once("listening", ok));
    try {
      const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/calls/1001/buy`, { headers: { "payment-signature": "stub" } });
      expect(r.status).toBe(409);
      expect((await r.json()).error).toMatch(/^buyer is the seller/);
      expect(settle).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });
});
