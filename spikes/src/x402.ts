/**
 * Spike 2: a paid `GET /call` over x402 on hedera:testnet with the Blocky402 facilitator,
 * paid by the spike buyer account.
 *   tsx src/x402.ts [operator|contract] [usdc|hbar]
 * payTo defaults to the operator; `contract` pays the Spike 1 CallEscrow account.
 */
import type { AddressInfo } from "node:net";
import express from "express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from "@x402/core/http";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactHederaScheme as ServerScheme } from "@x402/hedera/exact/server";
import { ExactHederaScheme as ClientScheme } from "@x402/hedera/exact/client";
import { PrivateKey, createClientHederaSigner } from "@x402/hedera";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { TESTNET, loadState, log, mirror, mirrorTxId, operator, saveState, waitMirror } from "./common.ts";

const NETWORK = "hedera:testnet" as const;
const target = (process.argv[2] ?? "operator") as "operator" | "contract";
const assetKind = (process.argv[3] ?? "usdc") as "usdc" | "hbar";

const escrow = loadState<{ contractId: string }>("escrow");
const payTo = target === "contract" ? escrow.contractId! : operator().id;
const price = assetKind === "usdc"
  ? { asset: TESTNET.usdc, amount: "100000" } // 0.1 USDC (6 dp)
  : { asset: "0.0.0", amount: "10000000" }; // 0.1 HBAR in tinybars
if (!payTo) throw new Error("no payTo (deploy the escrow first for `contract`)");

// --- seller: a tiny paid endpoint ---
const facilitator = new HTTPFacilitatorClient({ url: TESTNET.facilitator });
const resourceServer = new x402ResourceServer(facilitator).register(NETWORK, new ServerScheme());
const app = express();
app.use(
  paymentMiddleware(
    { "GET /call": { accepts: { scheme: "exact", network: NETWORK, payTo, price }, description: "one Callwise call", mimeType: "application/json" } },
    resourceServer,
  ),
);
app.get("/call", (_req, res) => {
  res.json({ call: { asset: "HBAR/USD", direction: "up", thresholdBps: 50 } });
});
const server = app.listen(0);
await new Promise((r) => server.once("listening", r));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/call`;

// --- buyer: x402 client with the spike buyer key ---
const b = loadState<{ id: string; key: string }>("buyer");
if (!b.id || !b.key) throw new Error("run setup-buyer first");
const signer = createClientHederaSigner(b.id, PrivateKey.fromStringECDSA(b.key), { network: NETWORK });
// 0.0.5449 is not the SDK's default testnet USDC (0.0.429274), so it has to be allow-listed, with a per-payment cap.
const client = x402Client.fromConfig({
  schemes: [{ network: NETWORK, client: new ClientScheme(signer) }],
  spendControls: { allowedAssets: [{ network: NETWORK, asset: price.asset, maxAmountPerPayment: price.amount }] },
});
const paidFetch = wrapFetchWithPayment(fetch, client);

const result: Record<string, unknown> = { target, payTo, asset: price.asset, amount: price.amount, payer: b.id };
try {
  const unpaid = await fetch(url);
  // v2 puts the requirements in the PAYMENT-REQUIRED header (base64 JSON), not the body.
  const hdr = unpaid.headers.get("PAYMENT-REQUIRED");
  const req = (hdr ? decodePaymentRequiredHeader(hdr) : await unpaid.json()) as any;
  result.unpaidStatus = unpaid.status;
  result.accepts = req.accepts;
  log("unpaid ->", unpaid.status, JSON.stringify(req.accepts?.[0]));

  const t0 = Date.now();
  const res = await paidFetch(url);
  result.paidStatus = res.status;
  result.latencyMs = Date.now() - t0;
  const header = res.headers.get("PAYMENT-RESPONSE");
  const settle = header ? decodePaymentResponseHeader(header) : null;
  result.settle = settle;
  result.body = await res.text();
  log("paid ->", res.status, `${result.latencyMs} ms`, JSON.stringify(settle), String(result.body).slice(0, 300));

  const txId = (settle as any)?.transaction as string | undefined;
  if (txId) {
    const id = txId.includes("@") ? mirrorTxId(txId) : txId;
    const m = await waitMirror(() => mirror<any>(`/transactions/${id}`), txId, 240_000); // mirror lag can exceed 60 s
    const tx = m.transactions[0];
    result.mirror = {
      result: tx.result,
      consensus: tx.consensus_timestamp,
      link: `https://hashscan.io/testnet/transaction/${tx.consensus_timestamp}`,
      payerOfFee: tx.transaction_id.split("-")[0],
      chargedFeeHbar: Number(tx.charged_tx_fee) / 1e8,
      transfers: tx.transfers.filter((t: any) => t.account === payTo || t.account === b.id),
      tokenTransfers: tx.token_transfers,
      memo: Buffer.from(tx.memo_base64 ?? "", "base64").toString(),
    };
    log("mirror", JSON.stringify(result.mirror, null, 2));
    if (target === "contract") {
      // Did the contract's receive() run? (it emits Received(from, amount))
      await new Promise((r) => setTimeout(r, 5000));
      const logs = await mirror<any>(`/contracts/${payTo}/results/logs?timestamp=${tx.consensus_timestamp}`);
      result.contractLogsAtPayment = logs?.logs?.length ?? 0;
      log("contract logs at payment consensus time:", result.contractLogsAtPayment);
    }
  }
} catch (e: any) {
  result.error = e?.message ?? String(e);
  log("ERROR", result.error);
} finally {
  server.close();
}
saveState(`x402-${target}-${assetKind}`, result);
