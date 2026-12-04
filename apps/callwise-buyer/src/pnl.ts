// Realised P&L of one bought call, in HBAR, measured after the fact. Pure: no network, no keys.
//
//   Call leg: -price, then what came back: 0 on a HIT, cover + bond on a MISS, the full price on a v2 VOID
//             (ids from 1000) and the cover only on a v1 VOID.
//   Swap leg: the swap's real amounts in and out are recorded, and its network fee is real. The position is then
//             marked on the Chainlink HBAR/USD move from the swap to the call's expiry:
//               buy_hbar  (call said UP):   size * (1 - pxIn / pxEnd)     size = HBAR received
//               sell_hbar (call said DOWN): size * (pxIn / pxEnd - 1)     size = HBAR sold
//             minus the fee. `pxEnd` is the call's on-chain end price.
//
// Why the mark uses the oracle move and not "USDC out / end price": the SaucerSwap testnet pool trades HBAR at
// about 2.5 USDC while Chainlink says about 0.05 USD, so pricing the USDC leg in oracle dollars would report tens
// of HBAR that nobody made or lost. The pool's own price is kept in each record as `poolPx`. Pool fee and slippage
// are therefore not in the mark; the network fee is.
import { AbiCoder } from "ethers";
import type { SwapSide } from "./policy.ts";

const r8 = (x: number) => Math.round(x * 1e8) / 1e8;
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;

export type Outcome = "hit" | "miss" | "void";
export type CallTerms = { priceHbar: number; coverHbar: number; bondHbar: number; v1?: boolean };

/** What the buyer gets back for one call, and the call leg's P&L. */
export function callLeg(outcome: Outcome, t: CallTerms): { priceHbar: number; backHbar: number; pnlHbar: number } {
  const backHbar = outcome === "hit" ? 0 : outcome === "miss" ? t.coverHbar + t.bondHbar : t.v1 ? t.coverHbar : t.priceHbar;
  return { priceHbar: t.priceHbar, backHbar: r8(backHbar), pnlHbar: r8(backHbar - t.priceHbar) };
}

/** A swap as it executed. `in`/`out` are the router's own `amounts[]` (first and last), in whole units. */
export type SwapFill = {
  side: SwapSide;
  tx: string;
  status: "SUCCESS" | "FAILED";
  in: number;
  inUnit: "HBAR" | "USDC";
  out: number;
  outUnit: "HBAR" | "USDC";
  /** Network fee charged for the swap transaction (HBAR); null when the mirror node did not report it. */
  feeHbar: number | null;
};

/** First and last of the `uint256[] amounts` a SaucerSwap V1 swap returns (the mirror node's `call_result`). */
export function decodeAmounts(callResult: string): { first: bigint; last: bigint } {
  const [a] = AbiCoder.defaultAbiCoder().decode(["uint256[]"], callResult) as unknown as [bigint[]];
  if (!a.length) throw new Error("empty amounts[]");
  return { first: BigInt(a[0]), last: BigInt(a[a.length - 1]) };
}

/** Build a fill from the mirror node's contract result and the transaction's charged fee (tinybar). */
export function fillFrom(side: SwapSide, tx: string, result: { result?: string; call_result?: string | null }, feeTinybar: number | null): SwapFill {
  const units = side === "sell_hbar" ? { inUnit: "HBAR" as const, outUnit: "USDC" as const } : { inUnit: "USDC" as const, outUnit: "HBAR" as const };
  const feeHbar = feeTinybar === null ? null : r8(feeTinybar / 1e8);
  if (result.result !== "SUCCESS" || !result.call_result || result.call_result === "0x") return { side, tx, status: "FAILED", in: 0, out: 0, ...units, feeHbar };
  const { first, last } = decodeAmounts(result.call_result);
  const dp = (u: "HBAR" | "USDC") => (u === "HBAR" ? 1e8 : 1e6);
  return { side, tx, status: "SUCCESS", in: Number(first) / dp(units.inUnit), out: Number(last) / dp(units.outUnit), ...units, feeHbar };
}

export type SwapLeg = {
  side: SwapSide;
  tx: string;
  st: "SUCCESS" | "FAILED";
  in: number;
  inUnit: "HBAR" | "USDC";
  out: number;
  outUnit: "HBAR" | "USDC";
  /** The HBAR side of the swap: the position's size. */
  sizeHbar: number;
  /** The price the pool gave, USDC per HBAR. Not the oracle price (see the header). */
  poolPx: number | null;
  /** Chainlink HBAR/USD at entry and where it came from: read at the swap, or the call's start price. */
  pxIn: number | null;
  pxInSrc: "swap" | "call-start" | null;
  /** Chainlink HBAR/USD at expiry: the call's on-chain end price, or the latest round if the call has none. */
  pxEnd: number | null;
  pxEndSrc: "call-end" | "latest" | null;
  /** size * oracle move in the called direction (HBAR). 0 when a price is missing or the swap failed. */
  markHbar: number;
  feeHbar: number | null;
  /** markHbar - feeHbar. */
  pnlHbar: number;
};

export type Px = { px: number | null; src: SwapLeg["pxInSrc"] | SwapLeg["pxEndSrc"] };

export function swapLeg(f: SwapFill, pxIn: { px: number | null; src: SwapLeg["pxInSrc"] }, pxEnd: { px: number | null; src: SwapLeg["pxEndSrc"] }): SwapLeg {
  const ok = f.status === "SUCCESS";
  const sizeHbar = ok ? (f.side === "sell_hbar" ? f.in : f.out) : 0;
  const usdc = f.side === "sell_hbar" ? f.out : f.in;
  const can = ok && !!pxIn.px && !!pxEnd.px && pxIn.px > 0 && pxEnd.px > 0;
  const ratio = can ? pxIn.px! / pxEnd.px! : 1;
  const markHbar = can ? sizeHbar * (f.side === "buy_hbar" ? 1 - ratio : ratio - 1) : 0;
  return {
    side: f.side,
    tx: f.tx,
    st: f.status,
    in: f.in,
    inUnit: f.inUnit,
    out: f.out,
    outUnit: f.outUnit,
    sizeHbar: r8(sizeHbar),
    poolPx: ok && sizeHbar > 0 ? r4(usdc / sizeHbar) : null,
    pxIn: pxIn.px,
    pxInSrc: pxIn.px ? pxIn.src : null,
    pxEnd: pxEnd.px,
    pxEndSrc: pxEnd.px ? pxEnd.src : null,
    markHbar: r8(markHbar),
    feeHbar: f.feeHbar,
    pnlHbar: r8(markHbar - (f.feeHbar ?? 0)),
  };
}

export type Summary = { positions: number; swapPnlHbar: number; callPnlHbar: number; totalHbar: number };
export const EMPTY: Summary = { positions: 0, swapPnlHbar: 0, callPnlHbar: 0, totalHbar: 0 };

/** Running totals over closed positions. */
export function summarise(closed: { callPnlHbar: number; swapPnlHbar: number }[]): Summary {
  const swap = closed.reduce((a, c) => a + c.swapPnlHbar, 0);
  const call = closed.reduce((a, c) => a + c.callPnlHbar, 0);
  return { positions: closed.length, swapPnlHbar: r8(swap), callPnlHbar: r8(call), totalHbar: r8(swap + call) };
}

/** The HCS record for one closed position (`kind: "position"` on the decisions topic). */
export type PositionRecord = {
  kind: "position";
  agent: "callwise-buyer";
  ts: number;
  id: string;
  up: boolean;
  outcome: Outcome;
  call: { priceHbar: number; backHbar: number; pnlHbar: number };
  /** null: no swap was made for this call (it failed before a transaction, or trading was off). */
  swap: SwapLeg | null;
  pnlHbar: number;
  /** Running totals, this position included. */
  sum: Summary;
};

export function positionRecord(o: { id: string; up: boolean; outcome: Outcome; terms: CallTerms; swap: SwapLeg | null; before: { callPnlHbar: number; swapPnlHbar: number }[]; ts: number }): PositionRecord {
  const call = callLeg(o.outcome, o.terms);
  const swapPnl = o.swap?.pnlHbar ?? 0;
  return {
    kind: "position",
    agent: "callwise-buyer",
    ts: o.ts,
    id: o.id,
    up: o.up,
    outcome: o.outcome,
    call,
    swap: o.swap,
    pnlHbar: r8(call.pnlHbar + swapPnl),
    sum: summarise([...o.before, { callPnlHbar: call.pnlHbar, swapPnlHbar: swapPnl }]),
  };
}
