// The market's hash-chained P&L ledger (mirrored to the `callwise-ledger` HCS topic).
// Each line: {n, kind, what, amountTinybar, counterparty, outside, tx, prev}, prev = sha256 of the previous line's JSON.
import { createHash } from "node:crypto";

export const HCS_MAX_BYTES = 1024;
export const GENESIS = "0".repeat(64);

/** `note` carries no amount (e.g. a reclassification of earlier lines); it never counts in the P&L. */
export type LedgerKind = "revenue" | "cost" | "decision" | "note";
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
    outside: input.kind === "note" ? false : isOutside(input.counterparty, house),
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

/**
 * How a ledger line counts in the P&L. Stored lines only carry `kind` (revenue | cost); two kinds of stored `cost`
 * line are not costs but money handed back, so they are subtracted from revenue instead:
 *   - `refund ...`  an x402 payment returned to its payer (the cover failed, or a seller bought its own call)
 *   - `voidfee ...` the market's fee returned to the buyer of a VOID call
 */
export type CountedAs = "revenue" | "negative-revenue" | "cost";
export const countedAs = (l: Pick<LedgerLine, "kind" | "what">): CountedAs | null => {
  if (l.kind === "revenue") return "revenue";
  if (l.kind !== "cost") return null;
  const key = whatKey(l.what);
  return key === "refund" || key === "voidfee" ? "negative-revenue" : "cost";
};
const whatKey = (what: string) => what.split(/[ :]/)[0];

export type PnL = {
  /** Revenue net of the negative-revenue lines (payment refunds and returned void fees). */
  revenueTinybar: string;
  /** Costs only: cover, network fees. Payment refunds and returned void fees are not in here. */
  costTinybar: string;
  netTinybar: string;
  revenueHbar: number;
  costHbar: number;
  netHbar: number;
  outsideRevenueHbar: number;
  houseRevenueHbar: number;
  /** x402 payments the market returned to the payer. Negative revenue: already subtracted from revenueHbar. */
  paymentRefundsHbar: number;
  /** How many x402 payments were returned. */
  paymentRefunds: number;
  /** Market fees returned to buyers of VOID calls. Negative revenue: already subtracted from revenueHbar. */
  voidFeesReturnedHbar: number;
  outsidePayers: number;
  housePayers: number;
  /**
   * Totals per line type. The key is `<stored kind>:<first word of what>`, exactly as the lines are stored;
   * `countedAs` says how the P&L treats them (`cost:refund` and `cost:voidfee` are `negative-revenue`).
   * `hbar` is always the positive sum of the lines' amounts.
   */
  byWhat: Record<string, { kind: LedgerKind; countedAs: CountedAs; count: number; hbar: number }>;
  lines: number;
};

const hbar = (t: bigint) => Number(t) / 1e8;

/** A line's outside flag under the current house set (stored lines are never rewritten; views reclassify). */
export const currentOutside = (l: Pick<LedgerLine, "kind" | "counterparty" | "outside">, house?: Set<string>) =>
  l.kind === "note" ? false : house ? isOutside(l.counterparty, house) : l.outside;

/** Lines whose stored outside flag differs from the current house set. */
export const misclassified = (lines: LedgerLine[], house: Set<string>) =>
  lines.filter((l) => (l.kind === "revenue" || l.kind === "cost") && l.outside !== currentOutside(l, house));

/** One `note` line recording a reclassification (null when nothing differs). `fp` identifies this exact change. */
export function reclassifyNote(lines: LedgerLine[], house: Set<string>): { input: LedgerInput; fp: string } | null {
  const bad = misclassified(lines, house);
  if (!bad.length) return null;
  const toHouse = bad.filter((l) => l.outside).map((l) => l.n);
  const toOut = bad.filter((l) => !l.outside).map((l) => l.n);
  const list = (ns: number[]) => ns.slice(0, 12).map((n) => `#${n}`).join(",") + (ns.length > 12 ? `+${ns.length - 12}` : "");
  const what = `reclassify ${bad.length} line(s) by current house set:${toHouse.length ? ` house ${list(toHouse)}` : ""}${toOut.length ? ` outside ${list(toOut)}` : ""}`;
  return { input: { kind: "note", what, amountTinybar: 0n, counterparty: "callwise-ledger", tx: null }, fp: sha256Hex(bad.map((l) => `${l.n}:${l.outside ? "h" : "o"}`).join(",")) };
}

/**
 * Sum the ledger into a P&L. Refunds and returned void fees (`cost` lines whose `what` starts with "refund" or
 * "voidfee") are negative revenue, not costs (see `countedAs`): a refunded payment adds nothing to revenue and its
 * payer is not counted. Payers are the counterparties
 * with more x402 payments than refunds. With `knownHouse`, outside/house uses the current house set.
 */
export function pnl(lines: LedgerLine[], knownHouse?: Set<string>): PnL {
  let rev = 0n, cost = 0n, outRev = 0n, houseRev = 0n, refunded = 0n, refunds = 0, voidFees = 0n;
  const payers = new Map<string, { n: number; outside: boolean }>();
  const byWhat: PnL["byWhat"] = {};
  for (const line of lines) {
    if (line.kind !== "revenue" && line.kind !== "cost") continue;
    const outside = currentOutside(line, knownHouse);
    const a = BigInt(line.amountTinybar);
    const key = whatKey(line.what);
    const b = (byWhat[`${line.kind}:${key}`] ??= { kind: line.kind, countedAs: countedAs(line)!, count: 0, hbar: 0 });
    b.count++;
    b.hbar = Math.round((b.hbar + hbar(a)) * 1e8) / 1e8;
    const cp = line.counterparty.toLowerCase();
    const payer = payers.get(cp) ?? { n: 0, outside };
    if (line.kind === "revenue") {
      rev += a;
      if (outside) outRev += a;
      else houseRev += a;
      if (key === "x402") payers.set(cp, { n: payer.n + 1, outside });
    } else if (key === "voidfee") {
      // The market's fee handed back on a VOID call: less revenue, but the buyer still bought (stays a payer).
      rev -= a;
      voidFees += a;
      if (outside) outRev -= a;
      else houseRev -= a;
    } else if (key === "refund") {
      rev -= a;
      refunded += a;
      refunds++;
      if (outside) outRev -= a;
      else houseRev -= a;
      payers.set(cp, { n: payer.n - 1, outside });
    } else cost += a;
  }
  const count = (o: boolean) => [...payers.values()].filter((p) => p.n > 0 && p.outside === o).length;
  return {
    revenueTinybar: rev.toString(),
    costTinybar: cost.toString(),
    netTinybar: (rev - cost).toString(),
    revenueHbar: hbar(rev),
    costHbar: hbar(cost),
    netHbar: hbar(rev - cost),
    outsideRevenueHbar: hbar(outRev),
    houseRevenueHbar: hbar(houseRev),
    paymentRefundsHbar: hbar(refunded),
    paymentRefunds: refunds,
    voidFeesReturnedHbar: hbar(voidFees),
    outsidePayers: count(true),
    housePayers: count(false),
    byWhat,
    lines: lines.length,
  };
}
