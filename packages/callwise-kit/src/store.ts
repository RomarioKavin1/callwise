// Local kit state under ~/.callwise (override with CALLWISE_HOME): wallet.json, receipts.json, spend.json.
// Every file is written atomically (tmp + rename) with mode 600 in a mode-700 directory.
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Resolved on every call so tests (and users) can point HOME or CALLWISE_HOME elsewhere. `process.env.HOME` is read
 * directly: `os.homedir()` ignores a changed HOME inside worker threads, which once sent a test to the real
 * ~/.callwise.
 */
export const callwiseDir = () => process.env.CALLWISE_HOME || join(process.env.HOME || homedir(), ".callwise");
export const kitPath = (name: "wallet.json" | "receipts.json" | "spend.json" | "spend.lock") => join(callwiseDir(), name);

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
//
// CALLWISE_MAX_SPEND caps HBAR per rolling 24 h across every kit process on this machine (CLI, MCP, house buyer).
// By design the cap is read from the environment, so whoever controls the env (the user, or an MCP client config)
// can raise it: it guards against a runaway agent, not against the machine's owner.
//
// Check-and-reserve is atomic: a lock file (`spend.lock`, O_EXCL, stale after SPEND_LOCK_STALE_MS) serialises
// every read-modify-write of spend.json. A buy reserves its maximum before paying; the reservation becomes a spend
// once anything was signed, and is released only on a pre-payment failure or a refund proven on-chain.

export type SpendEntry = { at: number; hbar: number; callId: string; tx?: string; id?: string; status?: "reserved" | "spent"; what?: string };
const DAY_MS = 24 * 3600 * 1000;
export const SPEND_LOCK_STALE_MS = 30_000;
const SPEND_LOCK_WAIT_MS = 10_000;

/** CALLWISE_MAX_SPEND in HBAR per rolling 24 h (default 5). */
export function spendCap(env: NodeJS.ProcessEnv = process.env): number {
  const v = Number(env.CALLWISE_MAX_SPEND ?? 5);
  return Number.isFinite(v) && v >= 0 ? v : 5;
}

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Run `fn` holding the spend lock: `spend.lock` created with O_EXCL (`wx`). A lock older than SPEND_LOCK_STALE_MS
 * is from a crashed process and is broken. Waits up to SPEND_LOCK_WAIT_MS, then throws.
 */
export function withSpendLock<T>(fn: () => T, opts: { staleMs?: number; waitMs?: number } = {}): T {
  const { staleMs = SPEND_LOCK_STALE_MS, waitMs = SPEND_LOCK_WAIT_MS } = opts;
  mkdirSync(callwiseDir(), { recursive: true, mode: 0o700 });
  const lock = kitPath("spend.lock");
  const end = Date.now() + waitMs;
  let fd: number | null = null;
  while (fd === null) {
    try {
      fd = openSync(lock, "wx", 0o600);
      writeSync(fd, `${process.pid} ${Date.now()}\n`);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try {
        if (Date.now() - statSync(lock).mtimeMs > staleMs) {
          unlinkSync(lock); // stale: its holder crashed
          continue;
        }
      } catch {
        continue; // released between our open and stat
      }
      if (Date.now() > end) throw new Error(`spend cap: ${lock} is held by another Callwise process; retry, or delete it if no other process is running`);
      sleepSync(25);
    }
  }
  try {
    return fn();
  } finally {
    closeSync(fd);
    try {
      unlinkSync(lock);
    } catch {}
  }
}

const loadSpend = (now: number) => readJson<SpendEntry[]>(kitPath("spend.json"), []).filter((e) => now - e.at < DAY_MS);

/** Spent plus reserved in the last 24 h (reservations count: they may already be paying). */
export function spentLast24h(now = Date.now()): { hbar: number; entries: SpendEntry[] } {
  const entries = loadSpend(now);
  return { hbar: Math.round(entries.reduce((a, e) => a + e.hbar, 0) * 1e8) / 1e8, entries };
}

function capError(spent: number, hbar: number, cap: number, entries: SpendEntry[]): Error {
  const next = entries.length ? new Date(Math.min(...entries.map((e) => e.at)) + DAY_MS).toISOString() : "now";
  return new Error(`spend cap reached: ${spent} HBAR spent in the last 24 h, this buy is ${hbar} HBAR, the cap is ${cap} HBAR (CALLWISE_MAX_SPEND). The oldest spend rolls off at ${next}.`);
}

/** Throws a plain-language error if spending `hbar` now would go over the cap. (A check only: use reserveSpend to pay.) */
export function assertUnderCap(hbar: number, now = Date.now(), cap = spendCap()): void {
  const { hbar: spent, entries } = spentLast24h(now);
  if (spent + hbar > cap + 1e-9) throw capError(spent, hbar, cap, entries);
}

/**
 * Atomically check the cap and reserve `hbar` (under the spend lock). Returns the reservation id. Throws the cap
 * error when it doesn't fit.
 */
export function reserveSpend(hbar: number, callId: string, opts: { now?: number; cap?: number; what?: string } = {}): string {
  const now = opts.now ?? Date.now();
  const cap = opts.cap ?? spendCap();
  return withSpendLock(() => {
    const entries = loadSpend(now);
    const spent = Math.round(entries.reduce((a, e) => a + e.hbar, 0) * 1e8) / 1e8;
    if (spent + hbar > cap + 1e-9) throw capError(spent, hbar, cap, entries);
    const id = randomBytes(8).toString("hex");
    entries.push({ at: now, hbar, callId: String(callId), id, status: "reserved", ...(opts.what ? { what: opts.what } : {}) });
    writePrivateJson(kitPath("spend.json"), entries);
    return id;
  });
}

/** Turn a reservation into a spend (optionally with the actual amount and tx). Unknown ids are recorded as new spends. */
export function confirmSpend(id: string, patch: { hbar?: number; tx?: string; callId?: string } = {}, now = Date.now()): void {
  withSpendLock(() => {
    const entries = loadSpend(now);
    const e = entries.find((x) => x.id === id);
    if (e) Object.assign(e, { status: "spent" as const, ...(patch.hbar !== undefined ? { hbar: patch.hbar } : {}), ...(patch.tx ? { tx: patch.tx } : {}), ...(patch.callId ? { callId: patch.callId } : {}) });
    else entries.push({ at: now, hbar: patch.hbar ?? 0, callId: patch.callId ?? "?", tx: patch.tx, id, status: "spent" });
    writePrivateJson(kitPath("spend.json"), entries);
  });
}

/** Drop a reservation: only for a failure before anything was signed, or a refund proven on-chain. */
export function releaseSpend(id: string, now = Date.now()): void {
  withSpendLock(() => {
    writePrivateJson(kitPath("spend.json"), loadSpend(now).filter((x) => x.id !== id));
  });
}

/** Record a spend; old entries (> 24 h) are pruned. */
export function recordSpend(e: SpendEntry, now = Date.now()): void {
  withSpendLock(() => {
    const keep = loadSpend(now);
    keep.push({ status: "spent", ...e });
    writePrivateJson(kitPath("spend.json"), keep);
  });
}
