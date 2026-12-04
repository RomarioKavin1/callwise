// Hedera I/O for the market account: SDK client, HCS topics and messages, HBAR transfers, mirror-node reads.
import { AccountId, Client, Hbar, HbarUnit, PrivateKey, TopicCreateTransaction, TopicMessageSubmitTransaction, TransferTransaction } from "@hiero-ledger/sdk";
import { ethers } from "ethers";
import { TESTNET, type Agent } from "./config.ts";
import { mirrorTxId } from "./payer.ts";

export const sdkKey = (a: Agent) => PrivateKey.fromStringECDSA(a.key);
export const sdkClient = (a: Agent) => Client.forTestnet().setOperator(AccountId.fromString(a.id), sdkKey(a));
export const provider = new ethers.JsonRpcProvider(TESTNET.rpc, TESTNET.chainId, { staticNetwork: true, batchMaxCount: 1 });
export const evmWallet = (a: Agent) => new ethers.NonceManager(new ethers.Wallet("0x" + sdkKey(a).toStringRaw(), provider));

export async function mirror<T = any>(path: string): Promise<T | null> {
  const res = await fetch(`${TESTNET.mirror}${path}`, { signal: AbortSignal.timeout(15_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`mirror ${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

export async function waitFor<T>(fn: () => Promise<T | null | undefined>, label: string, timeoutMs = 90_000, stepMs = 2500): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await fn().catch(() => null);
    if (v != null) return v;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error(`${label}: not ready after ${timeoutMs} ms`);
}

export class Hedera {
  readonly client: Client;
  constructor(readonly acct: Agent) {
    this.client = sdkClient(acct);
  }

  async createTopic(memo: string): Promise<{ topicId: string; txId: string }> {
    const tx = await new TopicCreateTransaction().setTopicMemo(memo).setSubmitKey(sdkKey(this.acct).publicKey).setAdminKey(sdkKey(this.acct).publicKey).execute(this.client);
    const rc = await tx.getReceipt(this.client);
    return { topicId: rc.topicId!.toString(), txId: tx.transactionId.toString() };
  }

  async submit(topicId: string, message: string): Promise<{ seq: number; txId: string }> {
    if (topicId === process.env.HCS_TOPIC_ID) throw new Error("refusing to write to the Hearsay topic");
    const tx = await new TopicMessageSubmitTransaction().setTopicId(topicId).setMessage(message).execute(this.client);
    const rc = await tx.getReceipt(this.client);
    return { seq: Number(rc.topicSequenceNumber), txId: tx.transactionId.toString() };
  }

  /** Direct HBAR transfer from the market (refunds; the memo names the payment). Returns the SDK transaction id. */
  async transfer(to: string, tinybar: bigint, memo = "callwise refund"): Promise<string> {
    const amt = Hbar.from(tinybar.toString(), HbarUnit.Tinybar);
    const tx = await new TransferTransaction().addHbarTransfer(this.acct.id, amt.negated()).addHbarTransfer(to, amt).setTransactionMemo(memo.slice(0, 100)).execute(this.client);
    const rc = await tx.getReceipt(this.client);
    if (rc.status.toString() !== "SUCCESS") throw new Error(`transfer ${rc.status.toString()}`);
    return tx.transactionId.toString();
  }

  close() {
    this.client.close();
  }
}

/** Charged fee (tinybar) and consensus timestamp of an SDK transaction id, or null if not on the mirror yet. */
export async function sdkTxFee(txId: string): Promise<{ fee: bigint; consensus: string } | null> {
  const b = await mirror<any>(`/transactions/${mirrorTxId(txId)}`);
  const tx = b?.transactions?.find((t: any) => !t.scheduled && t.nonce === 0) ?? b?.transactions?.[0];
  return tx ? { fee: BigInt(tx.charged_tx_fee), consensus: tx.consensus_timestamp } : null;
}

/** Charged fee (tinybar) and consensus timestamp of an EVM tx hash, or null if not on the mirror yet. */
export async function evmTxFee(hash: string): Promise<{ fee: bigint; consensus: string } | null> {
  const r = await mirror<any>(`/contracts/results/${hash}`);
  if (!r?.timestamp) return null;
  const txs = await mirror<any>(`/transactions?timestamp=${r.timestamp}`);
  const tx = txs?.transactions?.[0];
  return tx ? { fee: BigInt(tx.charged_tx_fee), consensus: r.timestamp } : null;
}

/** HashScan link for an SDK tx id ("0.0.x@s.n") or an EVM hash. */
export const txLink = (id: string) => `https://hashscan.io/testnet/transaction/${id.includes("@") ? mirrorTxId(id) : id}`;
