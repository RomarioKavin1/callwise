// After x402 settles 1 HBAR to the market: book the revenue, resolve the payer's EVM address, escrow the cover on
// the buyer's behalf, and refund the payment if the cover fails. Every step is booked in the ledger, once.
//
// Idempotent by design (each failure below was seen or is possible on hashio/the SDK):
//   - The payment is persisted ("pending") the moment settlement returns (`recordPaid`), before anything can throw.
//   - cover() can land on-chain and still throw (wait timeout, RPC error). Before any refund the market asks the
//     chain `isBuyer(id, payerEvm)`; if the cover is there, the buy succeeded. If the chain can't be read, or the
//     error doesn't prove the cover failed, the payment stays pending and the retry loop decides later.
//   - A refund can land and the receipt call still throw. Every refund carries the payment tx in its memo, and
//     before re-sending one the market looks for it on the mirror node.
import { ECON, TESTNET } from "./config.ts";
import { createdByHouse } from "./payer.ts";
import type { Books } from "./market.ts";
import type { Payment } from "./payer.ts";
import type { CallRec, PaymentRec, Store } from "./store.ts";

export type BuyDeps = {
  books: Books;
  store: Store;
  resolveEvm(accountId: string): Promise<string>;
  /** Escrow `cover` for `buyerEvm` on call `id`; returns the EVM tx hash. Throws on revert. */
  cover(id: bigint, buyerEvm: string, cover: bigint): Promise<string>;
  /** Direct HBAR transfer from the market with `memo`; returns the SDK tx id. */
  refund(to: string, tinybar: bigint, memo: string): Promise<string>;
  trackFee(kind: "evm" | "sdk", id: string, what: string): void;
  /** On-chain: is `evm` a buyer of call `id`? Throws when the chain can't be read. */
  isBuyer(id: bigint, evm: string): Promise<boolean>;
  /**
   * Mirror node: the tx id of a refund of `tinybar` from the market to `payer` carrying `memo`, consensus after
   * `afterS` (unix s); null when there is none. Throws when the mirror can't be read.
   */
  findRefund(payer: string, tinybar: bigint, memo: string, afterS: number): Promise<string | null>;
  /** Was `accountId` created by a house account (a test buyer of ours)? Default: the mirror node. */
  createdByHouse?(accountId: string): Promise<boolean>;
};

export type BuyResult =
  | { ok: true; call: CallRec; payerEvm: string; coverTx: string; paymentTx: string }
  | { ok: false; error: string; refundTx: string | null; paymentTx: string; pending?: boolean };

const ACCOUNT = /^0\.0\.\d+$/;
/** The refund reason when the payer's EVM address is the call's seller: a seller can't buy its own call. */
export const SELF_BUY = "buyer is the seller";
const nowS = () => Math.floor(Date.now() / 1000);
/** A pending payment no process is working on is resolved after this long (s)... */
export const PENDING_GRACE_S = 600;
/** ...or once the call's buy window closed this long ago (no cover can land after the deadline). */
export const DEADLINE_SETTLE_S = 60;
/** A sent refund that the mirror node does not show is re-sent only after this long (mirror lag). */
export const REFUND_CONFIRM_S = 180;

/** The memo on every refund: names the payment, so a landed refund is found on the mirror node. */
export const refundMemo = (paymentTx: string) => `callwise refund ${paymentTx}`.slice(0, 100);

/** Payments being worked on in this process (per store), so the retry loop never races a live buy. */
const busy = new WeakMap<Store, Set<string>>();
const busySet = (s: Store) => busy.get(s) ?? (busy.set(s, new Set()), busy.get(s)!);

/** An error that proves the cover did not land (it reverted, or was rejected before it was sent). */
export function coverSurelyFailed(e: unknown): boolean {
  const err = e as { code?: string; message?: string; shortMessage?: string };
  if (err?.code === "CALL_EXCEPTION") return true;
  return /revert|CALL_EXCEPTION|BuyWindowClosed|Full\(|DuplicateBuyer|NotMarket|BadValue|AlreadySettled/i.test(`${err?.shortMessage ?? ""} ${err?.message ?? ""}`);
}

/**
 * Persist a settled payment as "pending" (synchronous, before anything can throw). Returns false if this payment
 * is already known. Call this right after x402 settlement returns.
 */
export function recordPaid(store: Store, callId: string, pay: Payment, price = ECON.price): boolean {
  if (store.state.payments[pay.transaction]) return false;
  store.update((s) => {
    s.payments[pay.transaction] = { callId, payer: pay.payer, status: "pending", at: nowS(), amountTinybar: price.toString() };
  });
  return true;
}

const amountOf = (p: PaymentRec, price: bigint) => (p.amountTinybar ? BigInt(p.amountTinybar) : price);
const patch = (store: Store, tx: string, f: Partial<PaymentRec>) => store.update((s) => Object.assign(s.payments[tx], f));

function bookRevenue(deps: BuyDeps, tx: string, price: bigint) {
  const p = deps.store.state.payments[tx];
  if (p.revenueBooked) return;
  deps.books.book({ kind: "revenue", what: `x402 buy call #${p.callId}`, amountTinybar: amountOf(p, price), counterparty: p.payer, tx, callId: p.callId });
  patch(deps.store, tx, { revenueBooked: true });
}

/** The cover for this payment is on-chain: record the buyer and book the cover (each once). */
function markCovered(deps: BuyDeps, tx: string, evm: string, coverTx: string | null, note = ""): BuyResult {
  const { store, books } = deps;
  const p = store.state.payments[tx];
  const call = store.state.calls[p.callId];
  const coverAmt = call ? BigInt(call.coverPerBuyer) : ECON.cover;
  if (!p.coverBooked) {
    if (coverTx) deps.trackFee("evm", coverTx, "gas");
    books.book({ kind: "cost", what: `cover call #${p.callId}${note}`, amountTinybar: coverAmt, counterparty: p.payer, tx: coverTx, callId: p.callId });
    if (call) books.announce({ t: "cover", callId: p.callId, seller: call.seller, buyer: p.payer, tx: coverTx });
  }
  store.update((s) => {
    const c = s.calls[p.callId];
    if (c && !c.buyers.some((b) => b.paymentTx === tx)) c.buyers.push({ account: p.payer, evm, paymentTx: tx, ...(coverTx ? { coverTx } : {}), at: nowS() });
    Object.assign(s.payments[tx], { status: "covered", evm, coverBooked: true, ...(coverTx ? { coverTx } : {}) });
  });
  return { ok: true, call: store.state.calls[p.callId], payerEvm: evm, coverTx: coverTx ?? "", paymentTx: tx };
}

/**
 * Did this payment's cover land? `isBuyer` on-chain, unless the store already credits that address to another
 * payment on the same call (then the chain can't tell the two apart, and this one is treated as not covered).
 */
async function coverLanded(deps: BuyDeps, p: PaymentRec, tx: string, evm: string): Promise<boolean> {
  const other = deps.store.state.calls[p.callId]?.buyers.some((b) => b.evm === evm && b.paymentTx !== tx);
  if (other) return false;
  return deps.isBuyer(BigInt(p.callId), evm);
}

/**
 * Refund a payment exactly once. If a refund was sent before, the mirror node is asked first; a refund the mirror
 * doesn't show yet is re-sent only after REFUND_CONFIRM_S. Throws if the mirror can't be read (retry next tick).
 */
async function refundPayment(deps: BuyDeps, tx: string, reason: string, price: bigint): Promise<BuyResult> {
  const { store, books } = deps;
  const p = store.state.payments[tx];
  const amount = amountOf(p, price);
  const memo = refundMemo(tx);
  const done = (refundTx: string, retry: boolean): BuyResult => {
    if (!store.state.payments[tx].refundBooked) {
      deps.trackFee("sdk", refundTx, "refund-fee");
      books.book({ kind: "cost", what: `refund call #${p.callId}${retry ? " (retry)" : ""}: ${reason.slice(0, 60)}`, amountTinybar: amount, counterparty: p.payer, tx: refundTx, callId: p.callId });
    }
    patch(store, tx, { status: "refunded", refundTx, refundBooked: true });
    return { ok: false, error: reason, refundTx, paymentTx: tx };
  };
  const retry = p.refundAttemptAt !== undefined;
  if (retry) {
    const found = await deps.findRefund(p.payer, amount, memo, p.at - 5);
    if (found) return done(found, true);
    if (nowS() - p.refundAttemptAt! < REFUND_CONFIRM_S) return { ok: false, error: `${reason}; refund sent, awaiting confirmation`, refundTx: null, paymentTx: tx, pending: true };
  }
  patch(store, tx, { refundAttemptAt: nowS() });
  try {
    return done(await deps.refund(p.payer, amount, memo), retry);
  } catch (re) {
    patch(store, tx, { status: "refund-failed", error: `${reason}; refund: ${(re as Error).message.slice(0, 80)}` });
    return { ok: false, error: `${reason}; refund failed (will retry)`, refundTx: null, paymentTx: tx };
  }
}

export async function completeBuy(deps: BuyDeps, callId: string, pay: Payment, price = ECON.price): Promise<BuyResult> {
  const { books, store } = deps;
  const tx = pay.transaction;
  const seen = store.state.payments[tx];
  if (seen && (seen.status !== "pending" || seen.claimedAt !== undefined || busySet(store).has(tx))) {
    if (seen.status === "covered") return { ok: true, call: store.state.calls[seen.callId], payerEvm: seen.evm ?? "", coverTx: seen.coverTx ?? "", paymentTx: tx };
    return { ok: false, error: "payment already processed", refundTx: seen.refundTx ?? null, paymentTx: tx, pending: seen.status === "pending" };
  }
  busySet(store).add(tx);
  try {
    recordPaid(store, callId, pay, price);
    patch(store, tx, { claimedAt: nowS() });
    const byHouse = deps.createdByHouse ?? ((a: string) => createdByHouse(a, books.house, TESTNET.mirror));
    if (!books.house.has(pay.payer.toLowerCase()) && (await byHouse(pay.payer).catch(() => false))) {
      books.house.add(pay.payer.toLowerCase());
      store.update((s) => (s.houseExtra = [...new Set([...(s.houseExtra ?? []), pay.payer.toLowerCase()])]));
      books.reclassify(); // earlier lines with this payer were booked as outside
    }
    bookRevenue(deps, tx, price);

    const call = store.state.calls[callId];
    let payerEvm = "";
    try {
      if (!call) throw new Error("unknown call");
      payerEvm = await deps.resolveEvm(pay.payer);
      // A seller buying its own call would be its own buyer: never cover it. Thrown before the cover is attempted,
      // so the catch below refunds it through the idempotent refund path.
      if (payerEvm.toLowerCase() === call.seller.toLowerCase()) {
        patch(store, tx, { evm: payerEvm });
        throw new Error(SELF_BUY);
      }
      patch(store, tx, { evm: payerEvm, coverAttemptAt: nowS() });
      const coverTx = await deps.cover(BigInt(callId), payerEvm, BigInt(call.coverPerBuyer));
      return markCovered(deps, tx, payerEvm, coverTx);
    } catch (e) {
      const error = (e as Error).message.slice(0, 160);
      if (store.state.payments[tx].coverAttemptAt !== undefined) {
        // The cover was sent: it may have landed even though the call threw. Ask the chain before refunding.
        let landed: boolean | null;
        try {
          landed = await coverLanded(deps, store.state.payments[tx], tx, payerEvm);
        } catch {
          landed = null;
        }
        if (landed) return markCovered(deps, tx, payerEvm, null, " (confirmed on-chain after an error)");
        if (landed === null || !coverSurelyFailed(e)) {
          patch(store, tx, { error });
          return { ok: false, pending: true, error: `${error}; your payment is held: the cover is confirmed or the payment refunded automatically within ~10 min`, refundTx: null, paymentTx: tx };
        }
      }
      return await refundPayment(deps, tx, error, price);
    }
  } finally {
    busySet(store).delete(tx);
  }
}

/**
 * Resolve payments left behind: refunds that failed, refunds sent but unconfirmed, and buys left "pending" (a crash
 * after settlement, or a cover whose outcome was unknown). A pending payment is decided once nothing can still
 * change it: PENDING_GRACE_S after the last step, or once the call's buy window has closed. Returns the number of
 * refunds made.
 */
export async function retryRefunds(deps: BuyDeps, price = ECON.price): Promise<number> {
  const { store } = deps;
  let n = 0;
  for (const [tx, p] of Object.entries(store.state.payments)) {
    if (p.status !== "refund-failed" && p.status !== "pending") continue;
    if (busySet(store).has(tx) || !ACCOUNT.test(p.payer)) continue;
    busySet(store).add(tx);
    try {
      bookRevenue(deps, tx, price);
      if (p.status === "pending" && p.refundAttemptAt === undefined) {
        const t = nowS();
        const last = Math.max(p.at, p.claimedAt ?? 0, p.coverAttemptAt ?? 0);
        const deadline = store.state.calls[p.callId]?.buyDeadline;
        const settledByDeadline = deadline !== undefined && t > deadline + DEADLINE_SETTLE_S;
        if (t - last < PENDING_GRACE_S && !settledByDeadline) continue; // the buy may still be running, or the cover still land
        // If the cover landed, book it instead of refunding.
        let landed: boolean;
        let evm: string;
        try {
          evm = p.evm ?? (await deps.resolveEvm(p.payer));
          landed = store.state.calls[p.callId] ? await coverLanded(deps, p, tx, evm) : false;
        } catch {
          continue; // can't tell yet: try next tick
        }
        if (landed) {
          markCovered(deps, tx, evm, p.coverTx ?? null, " (recovered)");
          continue;
        }
      }
      const r = await refundPayment(deps, tx, p.error ?? "cover not completed", price).catch(() => null);
      if (r && !r.ok && r.refundTx) n++;
    } finally {
      busySet(store).delete(tx);
    }
  }
  return n;
}

type MirrorTx = { transaction_id?: string; memo_base64?: string; result?: string; transfers?: { account: string; amount: number }[] };
type MirrorFn = (path: string) => Promise<{ transactions?: MirrorTx[]; links?: { next?: string | null } } | null>;

/**
 * Find a landed refund on the mirror node: a successful CRYPTOTRANSFER by the market, after `afterS`, with `memo`,
 * crediting `payer` with `tinybar`. Reads up to 5 pages. Returns its tx id (mirror form) or null.
 */
export async function findRefundOnMirror(mirror: MirrorFn, marketId: string, payer: string, tinybar: bigint, memo: string, afterS: number): Promise<string | null> {
  let path: string | null = `/transactions?account.id=${marketId}&transactiontype=CRYPTOTRANSFER&result=success&timestamp=gt:${Math.max(0, afterS)}&order=asc&limit=100`;
  for (let page = 0; path && page < 5; page++) {
    const b = await mirror(path);
    for (const t of b?.transactions ?? []) {
      if (Buffer.from(t.memo_base64 ?? "", "base64").toString("utf8") !== memo) continue;
      if (t.result && t.result !== "SUCCESS") continue;
      if (!t.transaction_id?.startsWith(`${marketId}-`)) continue;
      if (t.transfers?.some((x) => x.account === payer && BigInt(x.amount) === tinybar)) return t.transaction_id;
    }
    const next: string | null | undefined = b?.links?.next;
    path = next ? next.replace(/^\/api\/v1/, "") : null;
  }
  return null;
}

/**
 * VOID calls (no price move, or no Chainlink update during the hour): the contract returns each buyer's cover, and
 * the market hands back its own fee (price - cover), so a flat hour costs the buyer nothing. v2 calls only.
 * Idempotent: a send is recorded before it goes out, and re-sent only if the mirror shows no transfer after 180 s.
 */
export async function refundVoidFees(deps: BuyDeps, price: bigint, nowS = Math.floor(Date.now() / 1000)): Promise<number> {
  let sent = 0;
  for (const rec of Object.values(deps.store.state.calls)) {
    if (rec.v !== 2 || !rec.settled || rec.outcome !== "void") continue;
    const fee = price - BigInt(rec.coverPerBuyer);
    if (fee <= 0n) continue;
    for (let i = 0; i < rec.buyers.length; i++) {
      const b = rec.buyers[i];
      if (b.feeBackTx || !b.paymentTx || !/^0\.0\.\d+$/.test(b.account)) continue; // only x402 payers paid a fee
      const memo = `callwise void fee back #${rec.id} ${b.paymentTx}`.slice(0, 100);
      const after = (rec.settledAt ?? b.at) - 600;
      const seen = await deps.findRefund(b.account, fee, memo, after);
      let tx = seen;
      if (!tx) {
        if (b.feeBackSentAt && nowS - b.feeBackSentAt < REFUND_CONFIRM_S) continue; // sent; wait for the mirror
        deps.store.update((s) => (s.calls[rec.id].buyers[i].feeBackSentAt = nowS));
        tx = await deps.refund(b.account, fee, memo);
        deps.trackFee("sdk", tx, "void fee back");
        sent++;
      }
      deps.store.update((s) => (s.calls[rec.id].buyers[i].feeBackTx = tx!));
      deps.books.book({ kind: "cost", what: `voidfee back call #${rec.id}`, amountTinybar: fee, counterparty: b.account, tx, callId: rec.id });
    }
  }
  return sent;
}
