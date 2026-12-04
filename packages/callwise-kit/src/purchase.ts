// The whole guarded buy, shared by the CLI and the MCP server:
//   spend cap -> (complete a hollow local wallet) -> x402 buy -> record spend -> on-chain checks -> receipt.
import { KIT } from "./config.ts";
import { BuyError, buyCall, paymentLink, type BuyResult } from "./buy.ts";
import { DEFAULT_CONTRACT, contractIdFromEns, contractRef, type ContractRef } from "./chain.ts";
import type { Market } from "./market.ts";
import { assertUnderCap, recordSpend, saveReceipt, type Receipt } from "./store.ts";
import { verifyCall, type Check, type VerifyReport } from "./verify.ts";
import { completeWallet, loadAccount, type Account } from "./wallet.ts";

/** The contract the kit trusts: ENS `callwise.contract` on the root, else the kit's built-in testnet deployment. */
export async function trustedContract(m: Market | null): Promise<{ contract: ContractRef; source: string }> {
  const id = contractIdFromEns(m?.ens?.contract);
  if (id) return { contract: await contractRef(id), source: `ENS ${m!.ens!.root} callwise.contract` };
  return { contract: DEFAULT_CONTRACT, source: "kit default" };
}

export type Purchase = { result: BuyResult; report: VerifyReport; receipt: Receipt; account: { id: string; evm: string; source: Account["source"] }; paymentLink: string | null };

export async function purchase(m: Market, callId: string, opts: { account?: Account; log?: (s: string) => void; waitPaymentLinkMs?: number } = {}): Promise<Purchase> {
  const log = opts.log ?? (() => {});
  const acct = opts.account ?? (await loadAccount());
  const maxHbar = Number(KIT.maxPriceTinybar) / 1e8;
  assertUnderCap(maxHbar);

  if (acct.source === "wallet") {
    const done = await completeWallet().catch((e) => {
      throw new Error(`could not complete your wallet's account (it needs a little HBAR for the fee): ${(e as Error).message}`);
    });
    if (done) log(`completed your hollow account ${acct.id} (HIP-583): ${done.link}`);
  }

  let r: BuyResult;
  try {
    r = await buyCall(m, callId, { accountId: acct.id, privateKey: acct.key }, log);
  } catch (e) {
    if (e instanceof BuyError && e.paid) recordSpend({ at: Date.now(), hbar: maxHbar, callId: String(callId), tx: e.paymentTx });
    throw e;
  }
  recordSpend({ at: Date.now(), hbar: r.amountHbar, callId: r.callId, tx: r.paymentTx });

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
