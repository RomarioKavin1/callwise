// The market's hash-chained P&L ledger (mirrored to the `callwise-ledger` HCS topic).
// Each line: {n, kind, what, amountTinybar, counterparty, outside, tx, prev}, prev = sha256 of the previous line's JSON.
import { createHash } from "node:crypto";

export const HCS_MAX_BYTES = 1024;
export const GENESIS = "0".repeat(64);

export type LedgerKind = "revenue" | "cost" | "decision";
export type LedgerLine = {
  n: number;
  kind: LedgerKind;
  what: string;
  amountTinybar: string; // decimal string (bigint-safe)
  counterparty: string;
  outside: boolean;
  tx: string | null;
  callId?: string;
  demo?: true;
  ts: number;
  prev: string;
};
export type LedgerInput = Omit<LedgerLine, "n" | "prev" | "ts" | "outside" | "amountTinybar"> & { amountTinybar: bigint; ts?: number };

export const sha256Hex = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** outside = the counterparty is not one of our CW_* accounts (ids or EVM addresses, case-insensitive). */
export const isOutside = (counterparty: string, house: Set<string>) => !house.has(counterparty.toLowerCase());

/** Build the next ledger line. `prevJson` is the exact JSON of the previous line (null for the first). */
export function buildLine(input: LedgerInput, n: number, prevJson: string | null, house: Set<string>): { line: LedgerLine; json: string } {
  if (input.amountTinybar < 0n) throw new Error("amountTinybar must be >= 0 (kind carries the sign)");
  const line: LedgerLine = {
    n,
    kind: input.kind,
    what: input.what.slice(0, 120),
    amountTinybar: input.amountTinybar.toString(),
    counterparty: input.counterparty.slice(0, 64),
    outside: isOutside(input.counterparty, house),
    tx: input.tx ? input.tx.slice(0, 96) : null,
    ...(input.callId !== undefined ? { callId: input.callId } : {}),
    ...(input.demo ? { demo: true as const } : {}),
    ts: input.ts ?? Math.floor(Date.now() / 1000),
    prev: prevJson === null ? GENESIS : sha256Hex(prevJson),
  };
  const json = JSON.stringify(line);
  const bytes = Buffer.byteLength(json, "utf8");
  if (bytes > HCS_MAX_BYTES) throw new Error(`ledger line is ${bytes} bytes, over ${HCS_MAX_BYTES}`);
  return { line, json };
}

/** Verify a sequence of line JSONs: n increments from the first and each prev is the sha256 of the previous JSON. */
export function verifyChain(jsons: string[]): { ok: boolean; badAt?: number } {
  let prev: string | null = null;
  let n0: number | null = null;
  for (let i = 0; i < jsons.length; i++) {
    const l = JSON.parse(jsons[i]) as LedgerLine;
    if (n0 === null) n0 = l.n;
    const want = prev === null ? (l.n === 0 ? GENESIS : l.prev) : sha256Hex(prev);
    if (l.prev !== want || l.n !== n0 + i) return { ok: false, badAt: i };
    prev = jsons[i];
  }
  return { ok: true };
}

export type PnL = {
  revenueTinybar: string;
  costTinybar: string;
  netTinybar: string;
  revenueHbar: number;
  costHbar: number;
  netHbar: number;
  outsideRevenueHbar: number;
  houseRevenueHbar: number;
  outsidePayers: number;
  housePayers: number;
  byWhat: Record<string, { kind: LedgerKind; count: number; hbar: number }>;
  lines: number;
};

const hbar = (t: bigint) => Number(t) / 1e8;

/** Sum the ledger into a P&L. Payers are the distinct counterparties of x402 revenue lines. */
export function pnl(lines: LedgerLine[], knownHouse?: Set<string>): PnL {
  let rev = 0n, cost = 0n, outRev = 0n, houseRev = 0n;
  const outside = new Set<string>(), house = new Set<string>();
  const byWhat: PnL["byWhat"] = {};
  for (const line of lines) {
    if (line.kind === "decision") continue;
    // Re-classify with the current house set: a stored `outside: true` can be corrected (never the other way).
    const l = knownHouse && line.outside && knownHouse.has(line.counterparty.toLowerCase()) ? { ...line, outside: false } : line;
    const a = BigInt(l.amountTinybar);
    const key = l.what.split(/[ :]/)[0];
    const b = (byWhat[`${l.kind}:${key}`] ??= { kind: l.kind, count: 0, hbar: 0 });
    b.count++;
    b.hbar = Math.round((b.hbar + hbar(a)) * 1e8) / 1e8;
    if (l.kind === "revenue") {
      rev += a;
      if (l.outside) outRev += a;
      else houseRev += a;
      if (key === "x402") (l.outside ? outside : house).add(l.counterparty.toLowerCase());
    } else cost += a;
  }
  return {
    revenueTinybar: rev.toString(),
    costTinybar: cost.toString(),
    netTinybar: (rev - cost).toString(),
    revenueHbar: hbar(rev),
    costHbar: hbar(cost),
    netHbar: hbar(rev - cost),
    outsideRevenueHbar: hbar(outRev),
    houseRevenueHbar: hbar(houseRev),
    outsidePayers: outside.size,
    housePayers: house.size,
    byWhat,
    lines: lines.length,
  };
}
