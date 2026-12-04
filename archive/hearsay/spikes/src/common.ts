import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { AccountId, Client, PrivateKey } from "@hiero-ledger/sdk";
import { ethers } from "ethers";

const here = dirname(fileURLToPath(import.meta.url));
export const SPIKES_DIR = join(here, "..");
dotenv.config({ path: join(SPIKES_DIR, "..", ".env"), quiet: true });

if ((process.env.HEDERA_NETWORK || "testnet") !== "testnet") throw new Error("spikes run on testnet only");

export const TESTNET = {
  rpc: "https://testnet.hashio.io/api",
  chainId: 296,
  mirror: "https://testnet.mirrornode.hedera.com/api/v1",
  usdc: "0.0.5449", // 6 dp
  chainlinkHbarUsd: "0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a",
  facilitator: "https://api.testnet.blocky402.com",
};

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`missing env ${name}`);
  return v;
}

/** Operator credentials. Never printed. */
export const operator = () => ({ id: need("HEDERA_OPERATOR_ID"), key: PrivateKey.fromStringECDSA(need("HEDERA_OPERATOR_KEY")) });

export function sdkClient(acct = operator()): Client {
  return Client.forTestnet().setOperator(AccountId.fromString(acct.id), acct.key);
}

export const provider = new ethers.JsonRpcProvider(TESTNET.rpc, TESTNET.chainId, { staticNetwork: true });
export const evmWallet = (key: PrivateKey) => new ethers.Wallet("0x" + key.toStringRaw(), provider);

/** Local, gitignored state (addresses, the spike buyer key, salts). */
const STATE_DIR = join(SPIKES_DIR, ".state");
export function loadState<T extends object>(name: string): Partial<T> {
  const p = join(STATE_DIR, `${name}.json`);
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : {};
}
export function saveState(name: string, s: object): void {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(join(STATE_DIR, `${name}.json`), JSON.stringify(s, null, 2) + "\n", { mode: 0o600 });
}

export async function mirror<T = any>(path: string): Promise<T | null> {
  const res = await fetch(`${TESTNET.mirror}${path}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`mirror ${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** Poll the mirror node until fn returns non-null. */
export async function waitMirror<T>(fn: () => Promise<T | null | undefined>, label: string, timeoutMs = 60_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await fn().catch(() => null);
    if (v != null) return v;
    await new Promise((r) => setTimeout(r, 2500));
  }
  throw new Error(`${label}: not on mirror after ${timeoutMs} ms`);
}

/** 0.0.1@1700000000.000000123 -> 0.0.1-1700000000-000000123 */
export const mirrorTxId = (txId: string) => {
  const [acct, ts] = txId.split("@");
  const [s, n] = ts.split(".");
  return `${acct}-${s}-${n}`;
};

/** Fee in HBAR of an SDK transaction id, from the mirror node. */
export async function sdkTxFee(txId: string) {
  const body = await waitMirror(() => mirror<any>(`/transactions/${mirrorTxId(txId)}`), txId);
  const tx = body.transactions[0];
  return { feeHbar: Number(tx.charged_tx_fee) / 1e8, consensus: tx.consensus_timestamp as string, result: tx.result as string, link: hashscanTx(tx.consensus_timestamp) };
}

/** Fee in HBAR and gas of an EVM tx hash, from the mirror node. */
export async function evmTxFee(hash: string) {
  const r = await waitMirror(() => mirror<any>(`/contracts/results/${hash}`), hash);
  const txs = await mirror<any>(`/transactions?timestamp=${r.timestamp}`);
  const fee = Number(txs?.transactions?.[0]?.charged_tx_fee ?? 0) / 1e8;
  return { gasUsed: Number(r.gas_used), gasLimit: Number(r.gas_limit), feeHbar: fee, result: r.result as string, consensus: r.timestamp as string, link: `https://hashscan.io/testnet/transaction/${r.timestamp}` };
}

export const hashscanTx = (consensusTs: string) => `https://hashscan.io/testnet/transaction/${consensusTs}`;
export const log = (...a: unknown[]) => console.log(...a);
