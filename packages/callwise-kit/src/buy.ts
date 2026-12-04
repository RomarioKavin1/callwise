// Pay for one call over x402 (HBAR on hedera:testnet via the Blocky402 facilitator) and return what was bought.
// The terms are enforced on the payment requirements actually being signed (a policy plus a before-signing hook on
// the x402 client), not only on an earlier 402: HBAR on hedera:testnet, amount <= the kit's cap and <= the quote,
// payTo == the quote's and == the market's `callwise.payTo` from ENS when ENS has it.
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from "@x402/core/http";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { PrivateKey, createClientHederaSigner } from "@x402/hedera";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { KIT, hashscan } from "./config.ts";
import { marketFetch, marketUnreachable, type Market } from "./market.ts";

export type Creds = { accountId: string; privateKey: string };

/** Accepts the portal's HEX ECDSA key (with or without 0x) or a DER-encoded one. */
export function parseKey(k: string): PrivateKey {
  const s = k.trim().replace(/^0x/i, "");
  if (/^[0-9a-f]{64}$/i.test(s)) return PrivateKey.fromStringECDSA(s);
  return PrivateKey.fromStringDer(s);
}

export function credsFromEnv(env: NodeJS.ProcessEnv = process.env): Creds {
  const accountId = env.HEDERA_ACCOUNT_ID?.trim();
  const privateKey = env.HEDERA_PRIVATE_KEY?.trim();
  if (!accountId || !/^0\.0\.\d+$/.test(accountId)) throw new Error("set HEDERA_ACCOUNT_ID (0.0.N) to your testnet account");
  if (!privateKey) throw new Error("set HEDERA_PRIVATE_KEY to your testnet account's ECDSA private key");
  return { accountId, privateKey };
}

export type PaymentTerms = { payTo: string; amountTinybar: bigint; asset: string; network: string; description?: string };

/** Fetch the 402 for a call without paying. */
export async function paymentTerms(m: Market, callId: string): Promise<PaymentTerms> {
  const r = await marketFetch(m, `${m.api}/calls/${callId}/buy`);
  if (r.status !== 402) {
    const body = await r.text();
    throw new Error(`call ${callId} is not buyable (HTTP ${r.status}): ${body.slice(0, 200)}`);
  }
  // x402 v2: the requirements are in the PAYMENT-REQUIRED header (base64 JSON), not the body.
  const h = r.headers.get("PAYMENT-REQUIRED");
  const req = (h ? decodePaymentRequiredHeader(h) : await r.json()) as { accepts?: Array<Record<string, unknown>>; resource?: { description?: string } };
  const a = req.accepts?.find((x) => x.network === KIT.network) ?? req.accepts?.[0];
  if (!a) throw new Error("402 without accepts");
  return { payTo: String(a.payTo), amountTinybar: BigInt(String(a.amount ?? a.maxAmountRequired ?? "0")), asset: String(a.asset), network: String(a.network), description: req.resource?.description };
}

/** The account x402 must pay: ENS `callwise.payTo` on the market name, else CALLWISE_PAYTO, else none. */
export function expectedPayTo(m: Market, env: NodeJS.ProcessEnv = process.env): { payTo: string; source: string } | null {
  if (m.ens?.payTo) return { payTo: m.ens.payTo, source: "ENS callwise.payTo" };
  const p = env.CALLWISE_PAYTO?.trim();
  return p ? { payTo: p, source: "CALLWISE_PAYTO" } : null;
}

/**
 * With the endpoint from CALLWISE_API (ENS down or unset) and no payTo anchor, nothing ties the 402 to Callwise: refuse
 * unless CALLWISE_PAYTO is set, or the user explicitly trusts the API (`--trust-api`, or CALLWISE_TRUST_API=1).
 */
export function payToAnchorProblem(m: Market, trustApi = false, env: NodeJS.ProcessEnv = process.env): string | null {
  if (m.source !== "env" || expectedPayTo(m, env) || trustApi || env.CALLWISE_TRUST_API === "1") return null;
  return "the market endpoint came from CALLWISE_API (not ENS) and there is no ENS callwise.payTo to check the payee against; set CALLWISE_PAYTO=0.0.N (the market's account) or pass --trust-api";
}

export function checkTerms(t: PaymentTerms, m: Market, cap = KIT.maxPriceTinybar): string | null {
  if (t.network !== KIT.network) return `network ${t.network} is not ${KIT.network}`;
  if (t.asset !== "0.0.0") return `asset ${t.asset} is not HBAR`;
  if (t.amountTinybar <= 0n || t.amountTinybar > cap) return `price ${t.amountTinybar} tinybar is over the cap ${cap}`;
  const want = expectedPayTo(m);
  if (want && want.payTo !== t.payTo) return `payTo ${t.payTo} does not match ${want.source} ${want.payTo}`;
  return null;
}

/** The facilitator rejects a payment its preflight can't fund (almost always: too little HBAR in the payer's account). */
export const isPreflightFailure = (s: string) => /invalid_exact_hedera_payload_preflight_failed/.test(s);
export const fundHint = (account: string, needHbar: number) => `the payment failed the facilitator's preflight check, which almost always means the wallet is short of HBAR: a buy needs about ${needHbar} HBAR. Fund ${account} and retry`;

type Requirement = { payTo?: unknown; amount?: unknown; maxAmountRequired?: unknown; asset?: unknown; network?: unknown };

/** What is wrong with a payment requirement about to be signed (null when it is acceptable). */
export function requirementProblem(req: Requirement, m: Market, quoted: Pick<PaymentTerms, "payTo" | "amountTinybar">, cap = KIT.maxPriceTinybar): string | null {
  let amountTinybar: bigint;
  try {
    amountTinybar = BigInt(String(req.amount ?? req.maxAmountRequired ?? "0"));
  } catch {
    return `amount ${String(req.amount)} is not an integer`;
  }
  const t: PaymentTerms = { payTo: String(req.payTo), amountTinybar, asset: String(req.asset), network: String(req.network) };
  const bad = checkTerms(t, m, cap);
  if (bad) return bad;
  if (t.payTo !== quoted.payTo) return `payTo ${t.payTo} is not the quoted ${quoted.payTo}`;
  if (t.amountTinybar > quoted.amountTinybar) return `amount ${t.amountTinybar} is over the quoted ${quoted.amountTinybar}`;
  return null;
}

type GuardableClient = Pick<x402Client, "registerPolicy" | "onBeforePaymentCreation" | "onAfterPaymentCreation">;

/**
 * Enforce the terms on what is actually signed: a policy drops non-conforming requirements, and a before-signing
 * hook aborts if the selected one still fails (defence in depth). `onSigned` fires once a payment is signed.
 */
export function guardClient<C extends GuardableClient>(client: C, m: Market, quoted: Pick<PaymentTerms, "payTo" | "amountTinybar">, opts: { cap?: bigint; onSigned?: (amountTinybar: bigint) => void } = {}): C {
  client.registerPolicy((_v, reqs) => reqs.filter((r) => requirementProblem(r as Requirement, m, quoted, opts.cap) === null));
  client.onBeforePaymentCreation(async ({ selectedRequirements }) => {
    const bad = requirementProblem(selectedRequirements as Requirement, m, quoted, opts.cap);
    return bad ? { abort: true as const, reason: `refusing to pay: ${bad}` } : undefined;
  });
  client.onAfterPaymentCreation(async ({ selectedRequirements }) => {
    opts.onSigned?.(BigInt(String((selectedRequirements as Requirement).amount ?? "0")));
  });
  return client;
}

export type BuyResult = {
  callId: string;
  direction: "up" | "down";
  up: boolean;
  horizon: number;
  expiry: number;
  expiryIso: string;
  startPriceUsd: number | null;
  seller: string;
  payer: string;
  paymentTx: string;
  coverTx: string | null;
  links: { payment: string; cover: string | null; contract?: string; calls?: string; account: string };
  terms?: string;
  demo?: boolean;
  /** HBAR actually signed over x402. */
  amountHbar: number;
  /** Verification material (markets from 4 Dec 14:40 IST on): check commitOf(sellerEvm, up, salt) == getCall(id).commit. */
  salt: string | null;
  commit: string | null;
  sellerEvm: string | null;
  payerEvm: string | null;
  contract: { address: string; contractId: string } | null;
  coverHbar: number | null;
  bondHbar: number | null;
};

/** A buy error; `paid` is true when x402 settled a payment that was not refunded (it counts toward the spend cap). */
export class BuyError extends Error {
  paid: boolean;
  paymentTx?: string;
  /** The market's refund tx, when it says it refunded (prove it on the mirror node before trusting it). */
  refundTx?: string;
  /** The facilitator rejected the payment before submitting it (preflight): nothing can have been paid. */
  rejectedBeforeSettlement: boolean;
  constructor(message: string, paid: boolean, paymentTx?: string, refundTx?: string, rejectedBeforeSettlement = false) {
    super(message);
    this.paid = paid;
    this.paymentTx = paymentTx;
    this.refundTx = refundTx;
    this.rejectedBeforeSettlement = rejectedBeforeSettlement;
  }
}

/** HBAR kept on top of the price for network fees when checking a buyer's balance. */
export const BUY_FEE_HEADROOM_HBAR = 0.05;

const mirrorId = (tx: string) => (tx.includes("@") ? tx.replace("@", "-").replace(/\.(\d+)$/, "-$1") : tx);

/** Pay 1 HBAR over x402 for `callId` and return the revealed-to-you call. */
export async function buyCall(m: Market, callId: string, creds: Creds, log: (s: string) => void = () => {}, opts: { onSigned?: (amountTinybar: bigint) => void } = {}): Promise<BuyResult> {
  const t = await paymentTerms(m, callId);
  const bad = checkTerms(t, m);
  if (bad) throw new Error(`refusing to pay: ${bad}`);
  log(`paying ${Number(t.amountTinybar) / 1e8} HBAR to ${t.payTo} for call #${callId} (${m.source === "ens" ? "endpoint from ENS" : "endpoint from CALLWISE_API"})`);

  const signer = createClientHederaSigner(creds.accountId, parseKey(creds.privateKey), { network: KIT.network });
  const client = guardClient(
    x402Client.fromConfig({
      schemes: [{ network: KIT.network, client: new ExactHederaScheme(signer) }],
      spendControls: { allowedAssets: [{ network: KIT.network, asset: "0.0.0", maxAmountPerPayment: t.amountTinybar.toString() }] },
    } as never),
    m,
    t,
    { onSigned: opts.onSigned },
  );
  const paidFetch = wrapFetchWithPayment(fetch, client);
  const url = `${m.api}/calls/${callId}/buy`;
  const need = Number(t.amountTinybar) / 1e8 + BUY_FEE_HEADROOM_HBAR;
  let res: Response;
  try {
    res = await paidFetch(url, { signal: AbortSignal.timeout(180_000) });
  } catch (e) {
    const msg = (e as Error).message ?? String(e);
    if (isPreflightFailure(msg)) throw new BuyError(fundHint(creds.accountId, need), false, undefined, undefined, true);
    if (/fetch failed|ECONNREFUSED|ENOTFOUND|TimeoutError|aborted/i.test(`${msg} ${(e as Error).name}`)) throw marketUnreachable(m, url, e);
    throw e;
  }
  const text = await res.text();
  if (!res.ok && isPreflightFailure(text)) throw new BuyError(fundHint(creds.accountId, need), false, undefined, undefined, true);
  const ph = res.headers.get("PAYMENT-RESPONSE");
  const settle = ph ? (decodePaymentResponseHeader(ph) as { transaction?: string; payer?: string }) : null;
  let body: Record<string, any>;
  try {
    body = JSON.parse(text);
  } catch {
    throw new BuyError(`market returned HTTP ${res.status}: ${text.slice(0, 200)}`, Boolean(settle?.transaction), settle?.transaction);
  }
  if (!res.ok) {
    const extra = body.refundTx ? ` (refund tx ${body.refundTx})` : "";
    throw new BuyError(`buy failed, HTTP ${res.status}: ${body.error ?? text.slice(0, 200)}${extra}`, Boolean(settle?.transaction ?? body.paymentTx) && !body.refundTx, body.paymentTx ?? settle?.transaction, body.refundTx ?? undefined);
  }
  const paymentTx = String(body.paymentTx ?? settle?.transaction ?? "");
  return {
    callId: String(body.callId ?? callId),
    up: Boolean(body.up),
    direction: body.up ? "up" : "down",
    horizon: Number(body.horizon),
    expiry: Number(body.expiry),
    expiryIso: new Date(Number(body.expiry) * 1000).toISOString(),
    startPriceUsd: body.startPriceUsd ?? null,
    seller: String(body.seller ?? ""),
    payer: String(body.payer ?? settle?.payer ?? creds.accountId),
    paymentTx,
    coverTx: body.coverTx ?? null,
    links: {
      payment: hashscan.tx(mirrorId(paymentTx)),
      cover: body.links?.cover ?? (body.coverTx ? hashscan.tx(body.coverTx) : null),
      contract: body.links?.contract,
      calls: body.links?.calls,
      account: hashscan.account(creds.accountId),
    },
    terms: body.terms,
    demo: body.demo,
    amountHbar: Number(t.amountTinybar) / 1e8,
    salt: typeof body.salt === "string" ? body.salt : null,
    commit: typeof body.commit === "string" ? body.commit : null,
    sellerEvm: typeof body.sellerEvm === "string" ? body.sellerEvm.toLowerCase() : null,
    payerEvm: typeof body.payerEvm === "string" && body.payerEvm ? body.payerEvm.toLowerCase() : null,
    contract: body.contract?.address && body.contract?.contractId ? { address: String(body.contract.address), contractId: String(body.contract.contractId) } : null,
    coverHbar: typeof body.coverHbar === "number" ? body.coverHbar : null,
    bondHbar: typeof body.bondHbar === "number" ? body.bondHbar : null,
  };
}

/** Wait (bounded) for the mirror node to show a tx and return its consensus-timestamp HashScan link. The mirror can lag > 60 s. */
export async function paymentLink(txId: string, timeoutMs = 90_000): Promise<string | null> {
  const id = mirrorId(txId);
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const r = await fetch(`${KIT.mirror}/transactions/${id}`);
      if (r.ok) {
        const j = (await r.json()) as { transactions?: Array<{ consensus_timestamp: string; result: string }> };
        const tx = j.transactions?.[0];
        if (tx) return `${hashscan.tx(tx.consensus_timestamp)} (${tx.result})`;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 5000));
  }
  return null;
}

/**
 * Is `refundTx` a successful transfer that credited `account` at least `tinybar`, per the mirror node? Only a
 * refund proven this way releases a spend-cap reservation.
 */
export async function refundProven(refundTx: string, account: string, tinybar: bigint, fetchFn: typeof fetch = fetch): Promise<boolean> {
  const r = await fetchFn(`${KIT.mirror}/transactions/${mirrorId(refundTx)}`, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) return false;
  const j = (await r.json()) as { transactions?: Array<{ result?: string; transfers?: Array<{ account: string; amount: number }> }> };
  return (j.transactions ?? []).some((t) => t.result === "SUCCESS" && (t.transfers ?? []).some((x) => x.account === account && BigInt(x.amount) >= tinybar));
}
