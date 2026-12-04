// Close the buyer's positions: for each bought call that has settled on-chain, read what the swap really did
// (mirror node), mark it at the call's end price, and log one `position` record to the decisions topic.
// Measuring only: nothing here trades, unwinds or moves funds.
import { Contract, JsonRpcProvider } from "ethers";
import { callEscrow, deploymentOf, getCall, isV1CallId, loadDeployment, type Call } from "callwise-contracts";
import { TESTNET } from "./config.ts";
import { fillFrom, positionRecord, summarise, swapLeg, type Outcome, type PositionRecord, type Summary, type SwapFill } from "./pnl.ts";
import type { SwapSide } from "./policy.ts";

/** What the buyer keeps per bought call (`<stateDir>/state.json`). Entries written before 4 Dec 2026 have only the first five. */
export type Position = {
  at: number;
  up: boolean;
  paymentTx: string;
  coverTx: string | null;
  swapTx?: string | null;
  exp?: number;
  priceHbar?: number;
  /** The swap made on this call: side, tx, the Chainlink price read at the swap, and the fill once the mirror has it. */
  swap?: { side: SwapSide; tx: string; pxIn: number | null; fill?: SwapFill };
  closed?: { at: number; outcome: Outcome; callPnlHbar: number; swapPnlHbar: number; seq?: string };
};

/** `0.0.x@sec.nanos` -> the mirror node's `0.0.x-sec-nanos`. */
export const mirrorTxId = (tx: string) => tx.replace("@", "-").replace(/\.(\d+)$/, "-$1");

type Fetch = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** The swap's amounts in and out and its fee, from the mirror node. null while the mirror does not have it yet. */
export async function fetchFill(tx: string, side: SwapSide, fetcher: Fetch = fetch): Promise<SwapFill | null> {
  const id = mirrorTxId(tx);
  const r = await fetcher(`${TESTNET.mirror}/contracts/results/${id}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`mirror contracts/results/${id}: HTTP ${r.status}`);
  const result = (await r.json()) as { result?: string; call_result?: string | null };
  let fee: number | null = null;
  const t = await fetcher(`${TESTNET.mirror}/transactions/${id}`);
  if (t.ok) {
    const j = (await t.json()) as { transactions?: { nonce?: number; charged_tx_fee?: number }[] };
    const top = j.transactions?.find((x) => (x.nonce ?? 0) === 0);
    if (typeof top?.charged_tx_fee === "number") fee = top.charged_tx_fee;
  }
  return fillFrom(side, tx, result, fee);
}

/** fetchFill, retried while the mirror node catches up (it lags consensus by a few seconds). */
export async function fetchFillSoon(tx: string, side: SwapSide, tries = 4, waitMs = 2500): Promise<SwapFill | null> {
  for (let i = 0; i < tries; i++) {
    const f = await fetchFill(tx, side).catch(() => null);
    if (f) return f;
    await new Promise((ok) => setTimeout(ok, waitMs));
  }
  return null;
}

const FEED_ABI = ["function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)"];
let rpc: JsonRpcProvider | null = null;
const hashio = () => (rpc ??= new JsonRpcProvider(TESTNET.rpc, 296, { staticNetwork: true }));

/** Chainlink HBAR/USD now (USD per HBAR). */
export async function chainlinkNow(): Promise<number> {
  const r = await new Contract(loadDeployment().feed, FEED_ABI, hashio()).latestRoundData();
  return Number(r[1]) / 1e8;
}

export type CloseDeps = {
  /** The call as the contract stores it. */
  getCall(id: string): Promise<Pick<Call, "outcome" | "expiry" | "coverPerBuyer" | "bondPerBuyer" | "startPrice" | "endPrice">>;
  fetchFill(tx: string, side: SwapSide): Promise<SwapFill | null>;
  chainlinkNow(): Promise<number>;
  /** Write the record to HCS (the existing decisions writer). A missing `seq` means it did not land: retried next cycle. */
  log(rec: PositionRecord): Promise<{ seq?: string }>;
  now(): number;
};

export const liveDeps = (log: CloseDeps["log"]): CloseDeps => ({
  getCall: (id) => getCall(callEscrow(hashio(), deploymentOf(id)), BigInt(id)),
  fetchFill,
  chainlinkNow,
  log,
  now: () => Math.floor(Date.now() / 1000),
});

const closedOf = (bought: Record<string, Position>) => Object.values(bought).flatMap((p) => (p.closed ? [p.closed] : []));
export const summaryOf = (bought: Record<string, Position>): Summary => summarise(closedOf(bought));

/**
 * Close every bought call that has settled, oldest first, at most `max` per run. Mutates `bought` (sets `closed`,
 * and `swap.fill` when it had to be fetched) and returns the records it logged. A position is left open, to be
 * tried again next cycle, when the call is not settled yet, the mirror has no result for its swap yet, or the HCS
 * write did not land.
 */
export async function closeDue(bought: Record<string, Position>, deps: CloseDeps, max = 6): Promise<PositionRecord[]> {
  const out: PositionRecord[] = [];
  const ids = Object.keys(bought).filter((id) => !bought[id].closed).sort((a, b) => Number(a) - Number(b));
  for (const id of ids) {
    if (out.length >= max) break;
    const p = bought[id];
    if (p.exp !== undefined && deps.now() < p.exp) continue;
    const c = await deps.getCall(id);
    if (c.outcome === "OPEN") continue;
    const outcome = c.outcome.toLowerCase() as Outcome;

    // The swap, if one was sent: old entries only kept `swapTx` (the side follows the call's direction).
    const sw = p.swap ?? (p.swapTx ? { side: (p.up ? "buy_hbar" : "sell_hbar") as SwapSide, tx: p.swapTx, pxIn: null } : null);
    let leg = null;
    if (sw) {
      const fill = sw.fill ?? (await deps.fetchFill(sw.tx, sw.side));
      if (!fill) continue;
      if (p.swap) p.swap.fill = fill;
      const start = Number(c.startPrice) / 1e8, end = Number(c.endPrice) / 1e8;
      const pxIn = sw.pxIn ? { px: sw.pxIn, src: "swap" as const } : { px: start > 0 ? start : null, src: "call-start" as const };
      const pxEnd = end > 0 ? { px: end, src: "call-end" as const } : { px: await deps.chainlinkNow().catch(() => null), src: "latest" as const };
      leg = swapLeg(fill, pxIn, pxEnd);
    }
    const rec = positionRecord({
      id,
      up: p.up,
      outcome,
      terms: { priceHbar: p.priceHbar ?? 1, coverHbar: Number(c.coverPerBuyer) / 1e8, bondHbar: Number(c.bondPerBuyer) / 1e8, v1: isV1CallId(id) },
      swap: leg,
      before: closedOf(bought),
      ts: deps.now(),
    });
    const l = await deps.log(rec);
    if (!l.seq) break; // HCS is not taking writes: stop, and try all of them again next cycle
    p.closed = { at: rec.ts, outcome, callPnlHbar: rec.call.pnlHbar, swapPnlHbar: leg?.pnlHbar ?? 0, seq: l.seq };
    out.push(rec);
  }
  return out;
}
