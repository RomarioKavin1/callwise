// After x402 settles 1 HBAR to the market: book the revenue, resolve the payer's EVM address, escrow the cover on
// the buyer's behalf, and refund the payment if the cover fails. Every step is booked in the ledger.
import { ECON, TESTNET } from "./config.ts";
import { createdByHouse } from "./payer.ts";
import type { Books } from "./market.ts";
import type { Payment } from "./payer.ts";
import type { CallRec, Store } from "./store.ts";

export type BuyDeps = {
  books: Books;
  store: Store;
  resolveEvm(accountId: string): Promise<string>;
  /** Escrow `cover` for `buyerEvm` on call `id`; returns the EVM tx hash. Throws on revert. */
  cover(id: bigint, buyerEvm: string, cover: bigint): Promise<string>;
  /** Direct HBAR transfer from the market; returns the SDK tx id. */
  refund(to: string, tinybar: bigint): Promise<string>;
  trackFee(kind: "evm" | "sdk", id: string, what: string): void;
  /** On-chain check used after a crash mid-buy: is `evm` already a buyer of call `id`? */
  isBuyer?(id: bigint, evm: string): Promise<boolean>;
};

export type BuyResult =
  | { ok: true; call: CallRec; payerEvm: string; coverTx: string; paymentTx: string }
  | { ok: false; error: string; refundTx: string | null; paymentTx: string };

export async function completeBuy(deps: BuyDeps, callId: string, pay: Payment, price = ECON.price): Promise<BuyResult> {
  const { books, store } = deps;
  const seen = store.state.payments[pay.transaction];
  if (seen) return seen.status === "covered" ? { ok: true, call: store.state.calls[callId], payerEvm: "", coverTx: seen.coverTx!, paymentTx: pay.transaction } : { ok: false, error: "payment already processed", refundTx: seen.refundTx ?? null, paymentTx: pay.transaction };
  store.update((s) => {
    s.payments[pay.transaction] = { callId, payer: pay.payer, status: "pending", at: Math.floor(Date.now() / 1000) };
  });
  if (!books.house.has(pay.payer.toLowerCase()) && (await createdByHouse(pay.payer, books.house, TESTNET.mirror).catch(() => false))) {
    books.house.add(pay.payer.toLowerCase());
  }
  books.book({ kind: "revenue", what: `x402 buy call #${callId}`, amountTinybar: price, counterparty: pay.payer, tx: pay.transaction, callId });

  const call = store.state.calls[callId];
  const coverAmt = call ? BigInt(call.coverPerBuyer) : ECON.cover;
  let payerEvm = "";
  try {
    if (!call) throw new Error("unknown call");
    payerEvm = await deps.resolveEvm(pay.payer);
    const coverTx = await deps.cover(BigInt(callId), payerEvm, coverAmt);
    deps.trackFee("evm", coverTx, "gas");
    books.book({ kind: "cost", what: `cover call #${callId}`, amountTinybar: coverAmt, counterparty: pay.payer, tx: coverTx, callId });
    store.update((s) => {
      const c = s.calls[callId];
      c.buyers.push({ account: pay.payer, evm: payerEvm, paymentTx: pay.transaction, coverTx, at: Math.floor(Date.now() / 1000) });
      s.payments[pay.transaction] = { callId, payer: pay.payer, status: "covered", at: Math.floor(Date.now() / 1000), coverTx };
    });
    books.announce({ t: "cover", callId, seller: call.seller, buyer: pay.payer, tx: coverTx });
    return { ok: true, call: store.state.calls[callId], payerEvm, coverTx, paymentTx: pay.transaction };
  } catch (e) {
    const error = (e as Error).message.slice(0, 160);
    try {
      const refundTx = await deps.refund(pay.payer, price);
      deps.trackFee("sdk", refundTx, "refund-fee");
      books.book({ kind: "cost", what: `refund call #${callId}: ${error.slice(0, 60)}`, amountTinybar: price, counterparty: pay.payer, tx: refundTx, callId });
      store.update((s) => {
        s.payments[pay.transaction] = { callId, payer: pay.payer, status: "refunded", at: Math.floor(Date.now() / 1000), refundTx, error };
      });
      return { ok: false, error, refundTx, paymentTx: pay.transaction };
    } catch (re) {
      store.update((s) => {
        s.payments[pay.transaction] = { callId, payer: pay.payer, status: "refund-failed", at: Math.floor(Date.now() / 1000), error: `${error}; refund: ${(re as Error).message.slice(0, 80)}` };
      });
      return { ok: false, error: `${error}; refund failed (will retry)`, refundTx: null, paymentTx: pay.transaction };
    }
  }
}

/** Retry refunds that failed (crash-safe: a payment left "refund-failed" is refunded on the next tick). */
export async function retryRefunds(deps: BuyDeps, price = ECON.price): Promise<number> {
  let n = 0;
  for (const [tx, p] of Object.entries(deps.store.state.payments)) {
    if (p.status !== "refund-failed" && p.status !== "pending") continue;
    if (p.status === "pending") {
      if (Date.now() / 1000 - p.at < 600) continue; // the buy may still be running
      // Crashed mid-buy: if the cover landed on-chain, book it instead of refunding.
      try {
        const evm = await deps.resolveEvm(p.payer);
        if (deps.isBuyer && (await deps.isBuyer(BigInt(p.callId), evm))) {
          deps.books.book({ kind: "cost", what: `cover call #${p.callId} (recovered)`, amountTinybar: BigInt(deps.store.state.calls[p.callId]?.coverPerBuyer ?? ECON.cover), counterparty: p.payer, tx: null, callId: p.callId });
          deps.store.update((s) => {
            s.payments[tx] = { ...p, status: "covered" };
            s.calls[p.callId]?.buyers.push({ account: p.payer, evm, paymentTx: tx, at: p.at });
          });
          continue;
        }
      } catch {
        continue; // can't tell yet: try next tick
      }
    }
    try {
      const refundTx = await deps.refund(p.payer, price);
      deps.trackFee("sdk", refundTx, "refund-fee");
      deps.books.book({ kind: "cost", what: `refund call #${p.callId} (retry)`, amountTinybar: price, counterparty: p.payer, tx: refundTx, callId: p.callId });
      deps.store.update((s) => {
        s.payments[tx] = { ...p, status: "refunded", refundTx };
      });
      n++;
    } catch {
      /* next tick */
    }
  }
  return n;
}
