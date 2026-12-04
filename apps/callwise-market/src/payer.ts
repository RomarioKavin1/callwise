// Who paid: from the x402 PAYMENT-RESPONSE, and their EVM address from the mirror node.
import { decodePaymentResponseHeader } from "@x402/core/http";

export type Payment = { payer: string; transaction: string; network?: string };
const ACCOUNT = /^0\.0\.\d+$/;

/** Read {payer, transaction} from a PAYMENT-RESPONSE header (base64 JSON) or an already-decoded settle response. */
export function payerFromPaymentResponse(h: string | Record<string, unknown> | null | undefined): Payment {
  if (!h) throw new Error("no PAYMENT-RESPONSE");
  const s = (typeof h === "string" ? decodePaymentResponseHeader(h) : h) as Record<string, unknown>;
  if (s.success === false) throw new Error(`settlement failed: ${String(s.errorReason ?? "?")}`);
  const payer = String(s.payer ?? "");
  const transaction = String(s.transaction ?? "");
  if (!ACCOUNT.test(payer)) throw new Error(`bad payer in PAYMENT-RESPONSE: ${payer.slice(0, 40)}`);
  if (!transaction) throw new Error("no transaction in PAYMENT-RESPONSE");
  return { payer, transaction, network: s.network as string | undefined };
}

/** 0.0.1@1700000000.000000123 -> 0.0.1-1700000000-000000123 (mirror-node form). */
export function mirrorTxId(txId: string): string {
  if (!txId.includes("@")) return txId;
  const [acct, ts] = txId.split("@");
  const [s, n] = ts.split(".");
  return `${acct}-${s}-${n}`;
}

/** Long-zero EVM address of a 0.0.N account (used when the account has no EVM alias). */
export function longZero(accountId: string): string {
  const num = BigInt(accountId.split(".")[2]);
  return "0x" + num.toString(16).padStart(40, "0");
}

type FetchLike = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** Resolve a Hedera account's EVM address via the mirror node (`evm_address`, else long-zero). */
export async function resolveEvm(accountId: string, mirrorBase: string, fetchFn: FetchLike = fetch as unknown as FetchLike): Promise<string> {
  if (!ACCOUNT.test(accountId)) throw new Error(`bad account id ${accountId.slice(0, 40)}`);
  const res = await fetchFn(`${mirrorBase}/accounts/${accountId}`);
  if (!res.ok) throw new Error(`mirror /accounts/${accountId}: HTTP ${res.status}`);
  const body = (await res.json()) as { account?: string; evm_address?: string | null };
  if (body.account && body.account !== accountId) throw new Error("mirror returned a different account");
  const evm = (body.evm_address ?? "").toLowerCase();
  if (/^0x[0-9a-f]{40}$/.test(evm)) return evm;
  return longZero(accountId);
}

/**
 * True when the account's first transaction (its creation, or the transfer that auto-created it) was paid for by a
 * house account. Catches test buyers we created ourselves, so they are never counted as outside payers.
 */
export async function createdByHouse(accountId: string, house: Set<string>, mirrorBase: string, fetchFn: FetchLike = fetch as unknown as FetchLike): Promise<boolean> {
  if (!ACCOUNT.test(accountId)) return false;
  // The mirror node answers an unbounded `order=asc` query with an empty first page (plus a "next" link), so start
  // the search at the account's creation time.
  let from = "";
  const acc = await fetchFn(`${mirrorBase}/accounts/${accountId}?transactions=false`).catch(() => null);
  if (acc?.ok) {
    const created = ((await acc.json()) as { created_timestamp?: string | null }).created_timestamp;
    if (created && /^\d+\.\d+$/.test(created)) from = `&timestamp=gte:${created}`;
  }
  const res = await fetchFn(`${mirrorBase}/transactions?account.id=${accountId}${from}&order=asc&limit=1`);
  if (!res.ok) return false;
  const body = (await res.json()) as { transactions?: { transaction_id?: string }[] };
  const payer = body.transactions?.[0]?.transaction_id?.split("-")[0];
  return !!payer && payer !== accountId && house.has(payer.toLowerCase());
}
