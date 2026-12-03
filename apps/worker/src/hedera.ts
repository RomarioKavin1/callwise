import { AccountId, Client, PrivateKey } from "@hiero-ledger/sdk";
import { TESTNET, mirrorTxId, operatorId, operatorKey } from "./config.js";

export function makeClient(): { client: Client; key: PrivateKey; accountId: string } {
  const raw = operatorKey().replace(/^0x/, "");
  const key = PrivateKey.fromStringECDSA(raw);
  const accountId = operatorId();
  const client = Client.forTestnet().setOperator(AccountId.fromString(accountId), key);
  return { client, key, accountId };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function mirrorGet<T = any>(path: string): Promise<{ status: number; body: T | null }> {
  const res = await fetch(`${TESTNET.mirror}${path}`);
  if (res.status === 404) return { status: 404, body: null };
  if (!res.ok) throw new Error(`mirror ${path}: HTTP ${res.status}`);
  return { status: res.status, body: (await res.json()) as T };
}

export type AccountState = { evmAlias: string; hbar: number; tokens: Record<string, bigint> };

export async function accountState(accountId: string): Promise<AccountState> {
  const { body } = await mirrorGet<any>(`/accounts/${accountId}`);
  if (!body) throw new Error(`account ${accountId} not found on mirror`);
  const tokens: Record<string, bigint> = {};
  for (const t of body.balance?.tokens ?? []) tokens[t.token_id] = BigInt(t.balance);
  return { evmAlias: String(body.evm_address).toLowerCase(), hbar: Number(body.balance.balance) / 1e8, tokens };
}

export type MirrorTx = { result: string; consensus_timestamp: string; charged_tx_fee: number; name: string };

/** Poll the mirror node for our own tx id (lag is 3–8 s). */
export async function waitForTx(txId: string, timeoutMs = 45_000): Promise<MirrorTx> {
  const id = mirrorTxId(txId);
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const { body } = await mirrorGet<any>(`/transactions/${id}`);
    const tx = body?.transactions?.[0];
    if (tx) return tx as MirrorTx;
    await sleep(2000);
  }
  throw new Error(`tx ${txId} not on mirror after ${timeoutMs} ms`);
}

/** Poll for one HCS message and return its exact bytes as a UTF-8 string. */
export async function waitForTopicMessage(topicId: string, seq: number, timeoutMs = 45_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const { body } = await mirrorGet<any>(`/topics/${topicId}/messages/${seq}`);
    if (body?.message) {
      return { text: Buffer.from(body.message, "base64").toString("utf8"), consensus: String(body.consensus_timestamp) };
    }
    await sleep(2000);
  }
  throw new Error(`topic ${topicId} seq ${seq} not on mirror after ${timeoutMs} ms`);
}
