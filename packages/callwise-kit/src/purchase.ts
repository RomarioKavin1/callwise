// The whole guarded buy, shared by the CLI and the MCP server:
//   reserve under the spend cap -> (complete a hollow local wallet) -> x402 buy -> confirm the spend ->
//   on-chain checks -> receipt.
// The reservation is released only if nothing was signed, or the market's refund is proven on the mirror node.
import { KIT } from "./config.ts";
import { BUY_FEE_HEADROOM_HBAR, BuyError, buyCall, payToAnchorProblem, paymentLink, refundProven, type BuyResult } from "./buy.ts";
import { DEFAULT_CONTRACT, contractIdFromEns, contractRef, type ContractRef } from "./chain.ts";
import type { Market } from "./market.ts";
import { SELL_TERMS, hbarToTinybar, loadCalls, postCall, type PostResult, type SellCtx } from "./sell.ts";
import { confirmSpend, releaseSpend, reserveSpend, saveReceipt, type Receipt } from "./store.ts";
import { verifyCall, type Check, type VerifyReport } from "./verify.ts";
import { assertFunds, completeWallet, loadAccount, type Account } from "./wallet.ts";

/** The contract the kit trusts: ENS `callwise.contract` on the root, else the kit's built-in testnet deployment. */
export async function trustedContract(m: Market | null): Promise<{ contract: ContractRef; source: string }> {
  const id = contractIdFromEns(m?.ens?.contract);
  if (id) return { contract: await contractRef(id), source: `ENS ${m!.ens!.root} callwise.contract` };
  return { contract: DEFAULT_CONTRACT, source: "kit default" };
}

export type Purchase = { result: BuyResult; report: VerifyReport; receipt: Receipt; account: { id: string; evm: string; source: Account["source"] }; paymentLink: string | null };

/** Injectable for tests (defaults: the real x402 buy and mirror-node refund proof). */
export type PurchaseDeps = { buyCall: typeof buyCall; refundProven: typeof refundProven };

/**
 * The spend-cap bracket around one payment: reserve `maxHbar` first (atomic, throws over the cap), then run `pay`.
 * Any error after something was signed confirms the spend, unless the market's refund is proven on-chain.
 */
export async function cappedPayment<T>(
  callId: string,
  maxHbar: number,
  pay: (onSigned: (amountTinybar: bigint) => void) => Promise<T>,
  done: (r: T) => { hbar: number; tx: string; callId: string },
  prove: (e: unknown, paidTinybar: bigint) => Promise<boolean>,
): Promise<T> {
  const res = reserveSpend(maxHbar, callId, { what: "buy" });
  let signed: bigint | null = null;
  let r: T;
  try {
    r = await pay((amt) => (signed = amt));
  } catch (e) {
    if (signed === null || (e instanceof BuyError && e.rejectedBeforeSettlement)) {
      releaseSpend(res); // nothing was signed, or the facilitator refused it before submitting: nothing was paid
      throw e;
    }
    const refunded = await prove(e, signed).catch(() => false);
    if (refunded) releaseSpend(res);
    else confirmSpend(res, { tx: e instanceof BuyError ? e.paymentTx : undefined, callId: String(callId) });
    throw e;
  }
  confirmSpend(res, done(r));
  return r;
}

/** HBAR a buy needs in the wallet: the price (at most the kit's cap) plus fee headroom. */
export const buyNeedHbar = () => Number(KIT.maxPriceTinybar) / 1e8 + BUY_FEE_HEADROOM_HBAR;

/** Before paying: is there enough HBAR for a buy? ("wallet has X HBAR; a buy needs about Y. Fund <account> and retry") */
export const assertBuyFunds = (account: string, balance?: (id: string) => Promise<number | null>) => assertFunds(account, buyNeedHbar(), "a buy", balance);

/**
 * `trustApi`: pay a market found through CALLWISE_API even though nothing (no ENS callwise.payTo, no CALLWISE_PAYTO)
 * says which account it should be paid to.
 */
export async function purchase(m: Market, callId: string, opts: { account?: Account; log?: (s: string) => void; waitPaymentLinkMs?: number; deps?: Partial<PurchaseDeps>; trustApi?: boolean } = {}): Promise<Purchase> {
  const log = opts.log ?? (() => {});
  const deps: PurchaseDeps = { buyCall, refundProven, ...opts.deps };
  const anchor = payToAnchorProblem(m, opts.trustApi);
  if (anchor) throw new Error(`refusing to pay: ${anchor}`);
  const acct = opts.account ?? (await loadAccount());
  const maxHbar = Number(KIT.maxPriceTinybar) / 1e8;

  const r = await cappedPayment(
    String(callId),
    maxHbar,
    async (onSigned) => {
      if (acct.source === "wallet") {
        const done = await completeWallet().catch((e) => {
          throw new Error(`could not complete your wallet's account (it needs a little HBAR for the fee): ${(e as Error).message}`);
        });
        if (done) log(`completed your hollow account ${acct.id} (HIP-583): ${done.link}`);
      }
      return deps.buyCall(m, callId, { accountId: acct.id, privateKey: acct.key }, log, { onSigned });
    },
    (b: BuyResult) => ({ hbar: b.amountHbar, tx: b.paymentTx, callId: b.callId }),
    async (e, paid) => e instanceof BuyError && !!e.refundTx && (await deps.refundProven(e.refundTx, acct.id, paid)),
  );

  const { contract, source } = await trustedContract(m);
  const extra: Check[] = [];
  if (r.contract && r.contract.contractId !== contract.contractId) {
    extra.push({ id: "contract", ok: false, label: "the market named a different contract than ENS", detail: `market ${r.contract.contractId}, trusted ${contract.contractId} (${source})` });
  }
  const you = acct.evm;
  if (r.payerEvm && r.payerEvm !== you) {
    extra.push({ id: "buyer", ok: false, label: "the market recorded a different buyer address than yours", detail: `market ${r.payerEvm}, yours ${you}` });
  }
  const report = await verifyCall(r.callId, { contract, you, sold: { up: r.up, salt: r.salt, sellerEvm: r.sellerEvm }, coverTx: r.coverTx, paymentTx: r.paymentTx, retries: 4 });
  report.checks.unshift(...extra);

  const receipt: Receipt = {
    v: 1,
    callId: r.callId,
    network: "hedera:testnet",
    contract,
    buyerAccount: acct.id,
    buyerEvm: you,
    seller: r.seller,
    sellerEvm: report.seller,
    up: r.up,
    salt: r.salt,
    commit: r.commit,
    expiry: r.expiry,
    priceHbar: r.amountHbar,
    coverHbar: r.coverHbar ?? report.coverHbar,
    bondHbar: r.bondHbar ?? report.bondHbar,
    paymentTx: r.paymentTx,
    coverTx: r.coverTx,
    market: m.api,
    boughtAt: new Date().toISOString(),
    checks: Object.fromEntries(report.checks.map((c) => [c.id, c.ok])),
  };
  saveReceipt(receipt);
  const link = opts.waitPaymentLinkMs ? await paymentLink(r.paymentTx, opts.waitPaymentLinkMs) : null;
  if (link) report.links.payment = link;
  return { result: r, report, receipt, account: { id: acct.id, evm: acct.evm, source: acct.source }, paymentLink: link };
}

/**
 * The seller's `post_call` under the same spend cap: bond x maxBuyers + the listing fee leave the wallet, so they
 * count. Reserved before posting; released only if the post failed before the secret was saved (nothing sent).
 */
export async function postCallCapped(ctx: SellCtx, up: boolean, bondHbar: string | number = "0.6", post: typeof postCall = postCall): Promise<PostResult & { spendHbar: number }> {
  const bond = hbarToTinybar(bondHbar);
  const cost = Number(bond * BigInt(SELL_TERMS.maxBuyers) + (await ctx.escrow.listingFee())) / 1e8;
  const before = loadCalls(ctx.file).length;
  const res = reserveSpend(cost, "post", { what: "post_call" });
  try {
    const r = await post(ctx, up, bondHbar);
    confirmSpend(res, { hbar: r.valueHbar, tx: r.tx, callId: `post #${r.callId}` });
    return { ...r, spendHbar: r.valueHbar };
  } catch (e) {
    // The secret is saved right before postCall is sent: from then on the tx may be out, so it counts.
    if (loadCalls(ctx.file).length > before) confirmSpend(res, { callId: "post (failed after sending)" });
    else releaseSpend(res);
    throw e;
  }
}
