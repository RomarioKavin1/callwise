// Local kit state under ~/.callwise (override with CALLWISE_HOME): wallet.json, receipts.json, spend.json.
// Every file is written atomically (tmp + rename) with mode 600 in a mode-700 directory.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Resolved on every call so tests (and users) can point HOME or CALLWISE_HOME elsewhere. */
export const callwiseDir = () => process.env.CALLWISE_HOME || join(homedir(), ".callwise");
export const kitPath = (name: "wallet.json" | "receipts.json" | "spend.json") => join(callwiseDir(), name);

export function readJson<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch (e) {
    throw new Error(`${path} is not valid JSON (${(e as Error).message}); fix or move it`);
  }
}

export function writePrivateJson(path: string, value: unknown): void {
  const dir = callwiseDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

// ------------------------------------------------------------------ receipts

/** Everything needed to re-verify a purchase later without the market or a key. */
export type Receipt = {
  v: 1;
  callId: string;
  network: "hedera:testnet";
  contract: { address: string; contractId: string };
  buyerAccount: string;
  buyerEvm: string;
  seller: string;
  sellerEvm: string | null;
  /** What the market told you after payment. */
  up: boolean;
  salt: string | null;
  commit: string | null;
  expiry: number;
  priceHbar: number;
  coverHbar: number | null;
  bondHbar: number | null;
  paymentTx: string;
  coverTx: string | null;
  market: string;
  boughtAt: string;
  /** Result of the automatic post-buy checks. */
  checks?: Record<string, boolean | null>;
};

export const loadReceipts = (): Receipt[] => readJson<Receipt[]>(kitPath("receipts.json"), []);

/** Insert or replace (same call and buyer) and persist. */
export function saveReceipt(r: Receipt): Receipt[] {
  const all = loadReceipts().filter((x) => !(x.callId === r.callId && x.buyerEvm.toLowerCase() === r.buyerEvm.toLowerCase()));
  all.push(r);
  writePrivateJson(kitPath("receipts.json"), all);
  return all;
}

export const findReceipt = (callId: string): Receipt | null => loadReceipts().filter((r) => r.callId === String(callId)).at(-1) ?? null;

// ------------------------------------------------------------------ spend cap

export type SpendEntry = { at: number; hbar: number; callId: string; tx?: string };
const DAY_MS = 24 * 3600 * 1000;

/** CALLWISE_MAX_SPEND in HBAR per rolling 24 h (default 5). */
export function spendCap(env: NodeJS.ProcessEnv = process.env): number {
  const v = Number(env.CALLWISE_MAX_SPEND ?? 5);
  return Number.isFinite(v) && v >= 0 ? v : 5;
}

export function spentLast24h(now = Date.now()): { hbar: number; entries: SpendEntry[] } {
  const entries = readJson<SpendEntry[]>(kitPath("spend.json"), []).filter((e) => now - e.at < DAY_MS);
  return { hbar: Math.round(entries.reduce((a, e) => a + e.hbar, 0) * 1e8) / 1e8, entries };
}

/** Throws a plain-language error if spending `hbar` now would go over the cap. */
export function assertUnderCap(hbar: number, now = Date.now(), cap = spendCap()): void {
  const { hbar: spent, entries } = spentLast24h(now);
  if (spent + hbar > cap + 1e-9) {
    const next = entries.length ? new Date(Math.min(...entries.map((e) => e.at)) + DAY_MS).toISOString() : "now";
    throw new Error(
      `spend cap reached: ${spent} HBAR spent in the last 24 h, this buy is ${hbar} HBAR, the cap is ${cap} HBAR (CALLWISE_MAX_SPEND). The oldest spend rolls off at ${next}.`,
    );
  }
}

/** Record a spend; old entries (> 24 h) are pruned. */
export function recordSpend(e: SpendEntry, now = Date.now()): void {
  const keep = readJson<SpendEntry[]>(kitPath("spend.json"), []).filter((x) => now - x.at < DAY_MS);
  keep.push(e);
  writePrivateJson(kitPath("spend.json"), keep);
}
