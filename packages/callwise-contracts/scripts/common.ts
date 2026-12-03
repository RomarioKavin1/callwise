import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { PrivateKey } from "@hiero-ledger/sdk";
import { ethers } from "ethers";
import { CALL_ESCROW_ABI } from "../src/abi.ts";
import { TESTNET } from "../src/constants.ts";

export const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");
dotenv.config({ path: join(PKG, "..", "..", ".env"), quiet: true });
if ((process.env.HEDERA_NETWORK || "testnet") !== "testnet") throw new Error("testnet only");

export function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`missing env ${name}`);
  return v;
}

export const provider = new ethers.JsonRpcProvider(TESTNET.rpc, TESTNET.chainId, { staticNetwork: true });

/** Wallet from a Hedera ECDSA key held in env var `name`. The key is never printed. */
export function walletFromEnv(name: string): ethers.Wallet {
  return new ethers.Wallet("0x" + PrivateKey.fromStringECDSA(need(name)).toStringRaw(), provider);
}

export const iface = new ethers.Interface(CALL_ESCROW_ABI as any);

export function artifact(): { abi: unknown[]; bytecode: string } {
  const a = JSON.parse(readFileSync(join(PKG, "contracts/out/CallEscrow.sol/CallEscrow.json"), "utf8"));
  return { abi: a.abi, bytecode: a.bytecode.object };
}

export async function mirror<T = any>(path: string): Promise<T | null> {
  const res = await fetch(`${TESTNET.mirror}${path}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`mirror ${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

export async function waitMirror<T>(fn: () => Promise<T | null | undefined>, label: string, timeoutMs = 90_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await fn().catch(() => null);
    if (v != null) return v;
    await sleep(2500);
  }
  throw new Error(`${label}: not on mirror after ${timeoutMs} ms`);
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface TxInfo {
  hash: string;
  status: "SUCCESS" | "REVERTED";
  result: string;
  revert?: string;
  gasUsed: number;
  gasLimit: number;
  feeHbar: number;
  consensus: string;
  link: string;
}

/** Look a tx up on the mirror node: result, decoded revert error, gas and the fee actually charged. */
export async function txInfo(hash: string): Promise<TxInfo> {
  const r = await waitMirror(() => mirror<any>(`/contracts/results/${hash}`), hash);
  const txs = await mirror<any>(`/transactions?timestamp=${r.timestamp}`);
  const fee = Number(txs?.transactions?.[0]?.charged_tx_fee ?? 0) / 1e8;
  let revert: string | undefined;
  if (r.error_message && /^0x[0-9a-f]{8}/i.test(r.error_message)) {
    try {
      const e = iface.parseError(r.error_message);
      if (e) revert = `${e.name}(${e.args.join(",")})`;
    } catch {}
  }
  revert ??= r.error_message || undefined;
  return {
    hash,
    status: r.result === "SUCCESS" ? "SUCCESS" : "REVERTED",
    result: r.result,
    revert,
    gasUsed: Number(r.gas_used),
    gasLimit: Number(r.gas_limit),
    feeHbar: fee,
    consensus: r.timestamp,
    link: `https://hashscan.io/testnet/transaction/${r.timestamp}`,
  };
}
