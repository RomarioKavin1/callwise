// Realised P&L per bought call: the call leg, the measured swap leg, the HCS record and the running summary.
// No network: the chain, the mirror node and the HCS writer are fakes.
import { describe, expect, it } from "vitest";
import { callLeg, decodeAmounts, fillFrom, positionRecord, summarise, swapLeg, type PositionRecord, type SwapFill } from "../src/pnl.ts";
import { closeDue, fetchFill, mirrorTxId, summaryOf, type CloseDeps, type Position } from "../src/positions.ts";
import { compact, decisionBase } from "../src/ledger.ts";
import { positionsFrom, summaryFrom } from "../src/summary.ts";

const HOUSE = { priceHbar: 1, coverHbar: 0.6, bondHbar: 0.6 };
// `call_result` of a real buy_hbar swap on testnet (0.0.11720119@1796396714.358918832): amounts = [2500038 USDC units, 99399345 tinybar]
const REAL_RESULT =
  "0x0000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000002625c60000000000000000000000000000000000000000000000000000000005ecb6b1";

describe("decision records", () => {
  it("every record carries budgetHbar and spentHbar", () => {
    const r = decisionBase({ ts: 1, root: "r.eth", tradeEdge: 2, budgetHbar: 15, spentHbar: 7.5, sellers: [] });
    expect(r).toMatchObject({ kind: "decision", agent: "callwise-buyer", te: 2, budgetHbar: 15, spentHbar: 7.5 });
    expect(r).not.toHaveProperty("dry");
    expect(decisionBase({ ts: 1, root: "r.eth", tradeEdge: 2, budgetHbar: 15, spentHbar: 0, sellers: [], dryRun: true }).dry).toBe(true);
  });
});

describe("call leg", () => {
  it("HIT loses the price; MISS returns cover + bond; a v2 VOID returns the price; a v1 VOID only the cover", () => {
    expect(callLeg("hit", HOUSE)).toEqual({ priceHbar: 1, backHbar: 0, pnlHbar: -1 });
    expect(callLeg("miss", HOUSE)).toEqual({ priceHbar: 1, backHbar: 1.2, pnlHbar: 0.2 });
    expect(callLeg("void", HOUSE)).toEqual({ priceHbar: 1, backHbar: 1, pnlHbar: 0 });
    expect(callLeg("void", { ...HOUSE, v1: true })).toEqual({ priceHbar: 1, backHbar: 0.6, pnlHbar: -0.4 });
  });
  it("uses the call's own terms (an outside seller's bigger bond)", () => {
    expect(callLeg("miss", { priceHbar: 1, coverHbar: 0.6, bondHbar: 1 }).pnlHbar).toBe(0.6);
  });
});

describe("swap fill from the mirror node", () => {
  it("decodes the router's amounts[] and the fee", () => {
    expect(decodeAmounts(REAL_RESULT)).toEqual({ first: 2500038n, last: 99399345n });
    const f = fillFrom("buy_hbar", "0.0.1@2.3", { result: "SUCCESS", call_result: REAL_RESULT }, 153229824);
    expect(f).toEqual({ side: "buy_hbar", tx: "0.0.1@2.3", status: "SUCCESS", in: 2.500038, inUnit: "USDC", out: 0.99399345, outUnit: "HBAR", feeHbar: 1.53229824 });
  });
  it("a sell_hbar fill is HBAR in, USDC out", () => {
    const enc = "0x" + [32n, 2n, 100_000_000n, 2_480_000n].map((x) => x.toString(16).padStart(64, "0")).join("");
    expect(fillFrom("sell_hbar", "t", { result: "SUCCESS", call_result: enc }, null)).toMatchObject({ in: 1, inUnit: "HBAR", out: 2.48, outUnit: "USDC", feeHbar: null });
  });
  it("a reverted swap is a FAILED fill that still carries its fee", () => {
    expect(fillFrom("sell_hbar", "t", { result: "CONTRACT_REVERT_EXECUTED", call_result: "0x" }, 5_000_000)).toMatchObject({ status: "FAILED", in: 0, out: 0, feeHbar: 0.05 });
  });
  it("fetchFill reads the contract result and the top-level transaction's fee; 404 means not there yet", async () => {
    expect(mirrorTxId("0.0.11720119@1796396714.358918832")).toBe("0.0.11720119-1796396714-358918832");
    const urls: string[] = [];
    const fake = async (url: string) => {
      urls.push(url);
      const body = url.includes("/contracts/results/") ? { result: "SUCCESS", call_result: REAL_RESULT } : { transactions: [{ nonce: 1, charged_tx_fee: 0 }, { nonce: 0, charged_tx_fee: 153229824 }] };
      return { ok: true, status: 200, json: async () => body };
    };
    const f = await fetchFill("0.0.11720119@1796396714.358918832", "buy_hbar", fake);
    expect(f).toMatchObject({ status: "SUCCESS", in: 2.500038, out: 0.99399345, feeHbar: 1.53229824 });
    expect(urls[0]).toMatch(/contracts\/results\/0\.0\.11720119-1796396714-358918832$/);
    expect(await fetchFill("0.0.1@2.3", "buy_hbar", async () => ({ ok: false, status: 404, json: async () => ({}) }))).toBeNull();
  });
});

describe("swap leg", () => {
  const buy: SwapFill = { side: "buy_hbar", tx: "t", status: "SUCCESS", in: 2.5, inUnit: "USDC", out: 1, outUnit: "HBAR", feeHbar: 0.1 };
  const sell: SwapFill = { side: "sell_hbar", tx: "t", status: "SUCCESS", in: 1, inUnit: "HBAR", out: 2.5, outUnit: "USDC", feeHbar: 0.02 };
  const at = (px: number, src: "swap" | "call-start" = "swap") => ({ px, src });
  const end = (px: number) => ({ px, src: "call-end" as const });
  it("buying HBAR gains when the oracle price rises and loses when it falls, net of the fee", () => {
    const up = swapLeg(buy, at(0.05), end(0.0505));
    expect(up.markHbar).toBeCloseTo(1 - 0.05 / 0.0505, 8);
    expect(up.pnlHbar).toBeCloseTo(up.markHbar - 0.1, 8);
    expect(swapLeg(buy, at(0.05), end(0.0495)).markHbar).toBeLessThan(0);
  });
  it("selling HBAR gains when the oracle price falls", () => {
    const down = swapLeg(sell, at(0.05), end(0.0495));
    expect(down.markHbar).toBeCloseTo(0.05 / 0.0495 - 1, 8);
    expect(down.pnlHbar).toBeCloseTo(down.markHbar - 0.02, 8);
    expect(swapLeg(sell, at(0.05), end(0.0505)).markHbar).toBeLessThan(0);
  });
  it("records the amounts, the size, the pool price and where each oracle price came from", () => {
    expect(swapLeg(buy, at(0.05, "call-start"), end(0.05))).toMatchObject({ in: 2.5, inUnit: "USDC", out: 1, outUnit: "HBAR", sizeHbar: 1, poolPx: 2.5, pxIn: 0.05, pxInSrc: "call-start", pxEnd: 0.05, pxEndSrc: "call-end", markHbar: 0, pnlHbar: -0.1 });
  });
  it("with a price missing the mark is 0 and says so; the fee still counts", () => {
    expect(swapLeg(buy, { px: null, src: "call-start" }, end(0.05))).toMatchObject({ markHbar: 0, pxIn: null, pxInSrc: null, pnlHbar: -0.1 });
  });
  it("a failed swap has no size: only its fee", () => {
    expect(swapLeg({ ...sell, status: "FAILED", in: 0, out: 0 }, at(0.05), end(0.04))).toMatchObject({ st: "FAILED", sizeHbar: 0, poolPx: null, markHbar: 0, pnlHbar: -0.02 });
  });
});

describe("position record and summary", () => {
  it("total = call leg + swap leg, and the running summary includes this position", () => {
    const swap = swapLeg({ side: "sell_hbar", tx: "t", status: "SUCCESS", in: 1, inUnit: "HBAR", out: 2.5, outUnit: "USDC", feeHbar: 0.05 }, { px: 0.05, src: "swap" }, { px: 0.04, src: "call-end" });
    const r = positionRecord({ id: "1001", up: false, outcome: "hit", terms: HOUSE, swap, before: [{ callPnlHbar: 0.2, swapPnlHbar: -0.5 }], ts: 9 });
    expect(r).toMatchObject({ kind: "position", agent: "callwise-buyer", id: "1001", up: false, outcome: "hit", call: { pnlHbar: -1 } });
    expect(r.swap!.pnlHbar).toBeCloseTo(0.2, 8);
    expect(r.pnlHbar).toBeCloseTo(-0.8, 8);
    expect(r.sum).toEqual({ positions: 2, swapPnlHbar: -0.3, callPnlHbar: -0.8, totalHbar: -1.1 });
    expect(Buffer.byteLength(compact(r as never))).toBeLessThan(1024); // fits one HCS message
  });
  it("summarise adds legs", () => {
    expect(summarise([])).toEqual({ positions: 0, swapPnlHbar: 0, callPnlHbar: 0, totalHbar: 0 });
  });
  it("the summary script rebuilds the totals from raw HCS messages, one record per call", () => {
    const msg = (o: unknown) => ({ message: Buffer.from(JSON.stringify(o)).toString("base64") });
    const pos = (id: string, call: number, swap: number | null) => ({ kind: "position", id, outcome: "hit", call: { pnlHbar: call }, swap: swap === null ? null : { pnlHbar: swap } });
    const ps = positionsFrom([msg({ kind: "decision" }), msg(pos("1", -1, -0.5)), { message: "bm90IGpzb24=" }, msg(pos("2", 0.2, null)), msg(pos("1", -1, -0.4))]);
    expect(ps.map((p) => p.id)).toEqual(["1", "2"]);
    expect(summaryFrom(ps)).toEqual({ positions: 2, swapPnlHbar: -0.4, callPnlHbar: -0.8, totalHbar: -1.2 });
  });
});

describe("closing positions", () => {
  const call = (outcome: string, over: Record<string, unknown> = {}) => ({ outcome, expiry: 100, coverPerBuyer: 60_000_000n, bondPerBuyer: 60_000_000n, startPrice: 5_000_000n, endPrice: 5_050_000n, ...over });
  const fill: SwapFill = { side: "buy_hbar", tx: "0.0.1@1.1", status: "SUCCESS", in: 2.5, inUnit: "USDC", out: 1, outUnit: "HBAR", feeHbar: 0.1 };
  function setup(calls: Record<string, ReturnType<typeof call>>, over: Partial<CloseDeps> = {}) {
    const logged: PositionRecord[] = [];
    const deps: CloseDeps = {
      getCall: async (id) => calls[id] as never,
      fetchFill: async () => fill,
      chainlinkNow: async () => 0.051,
      log: async (r) => (logged.push(r), { seq: String(logged.length) }),
      now: () => 1000,
      ...over,
    };
    return { deps, logged };
  }
  const base = { at: 1, paymentTx: "p", coverTx: "c" };

  it("logs one record per settled call and leaves open calls alone", async () => {
    const bought: Record<string, Position> = {
      "1001": { ...base, up: true, exp: 100, priceHbar: 1, swap: { side: "buy_hbar", tx: "0.0.1@1.1", pxIn: 0.05 } },
      "1002": { ...base, up: true, exp: 100, priceHbar: 1 }, // no swap was made
      "1003": { ...base, up: false, exp: 100, priceHbar: 1 }, // not settled on-chain yet
      "1004": { ...base, up: false, exp: 5000, priceHbar: 1 }, // not expired: the chain is not even read
    };
    const reads: string[] = [];
    const calls = { "1001": call("HIT"), "1002": call("MISS"), "1003": call("OPEN") };
    const { deps, logged } = setup(calls, { getCall: async (id) => (reads.push(id), calls[id as keyof typeof calls] as never) });
    const out = await closeDue(bought, deps);
    expect(out.map((r) => r.id)).toEqual(["1001", "1002"]);
    expect(reads).toEqual(["1001", "1002", "1003"]);
    expect(logged).toHaveLength(2);
    // #1001: HIT (-1) and a 1 HBAR long marked from the swap-time price 0.05 to the call's end price 0.0505, less the fee
    expect(out[0]).toMatchObject({ outcome: "hit", call: { pnlHbar: -1 }, swap: { pxIn: 0.05, pxInSrc: "swap", pxEnd: 0.0505, pxEndSrc: "call-end", feeHbar: 0.1 } });
    expect(out[0].swap!.markHbar).toBeCloseTo(1 - 0.05 / 0.0505, 8);
    // #1002: MISS pays 1.2 back, no swap
    expect(out[1]).toMatchObject({ outcome: "miss", call: { backHbar: 1.2, pnlHbar: 0.2 }, swap: null, pnlHbar: 0.2 });
    expect(out[1].sum.positions).toBe(2);
    expect(bought["1001"].closed).toMatchObject({ outcome: "hit", callPnlHbar: -1, seq: "1" });
    expect(bought["1001"].swap!.fill).toEqual(fill);
    expect(bought["1003"].closed).toBeUndefined();
    expect(summaryOf(bought)).toEqual(out[1].sum);
    // a second run closes nothing twice
    expect(await closeDue(bought, deps)).toEqual([]);
    expect(logged).toHaveLength(2);
  });

  it("an entry from before the change (only swapTx) is measured from the mirror node and the call's start price", async () => {
    const bought: Record<string, Position> = { "1006": { ...base, up: true, swapTx: "0.0.1@1.1" } };
    const asked: [string, string][] = [];
    const { deps } = setup({ "1006": call("VOID") }, { fetchFill: async (tx, side) => (asked.push([tx, side]), fill) });
    const [r] = await closeDue(bought, deps);
    expect(asked).toEqual([["0.0.1@1.1", "buy_hbar"]]);
    expect(r).toMatchObject({ outcome: "void", call: { backHbar: 1, pnlHbar: 0 }, swap: { pxIn: 0.05, pxInSrc: "call-start" } });
  });

  it("a v1 VOID returns the cover only; a call with no end price is marked at the latest Chainlink round", async () => {
    const bought: Record<string, Position> = { "7": { ...base, up: true, swapTx: "0.0.1@1.1" } };
    const { deps } = setup({ "7": call("VOID", { endPrice: 0n }) });
    const [r] = await closeDue(bought, deps);
    expect(r.call).toEqual({ priceHbar: 1, backHbar: 0.6, pnlHbar: -0.4 });
    expect(r.swap).toMatchObject({ pxEnd: 0.051, pxEndSrc: "latest" });
  });

  it("waits when the mirror has no swap result yet, and when HCS does not take the write", async () => {
    const bought: Record<string, Position> = { "1001": { ...base, up: true, exp: 100, swapTx: "0.0.1@1.1" } };
    const a = setup({ "1001": call("HIT") }, { fetchFill: async () => null });
    expect(await closeDue(bought, a.deps)).toEqual([]);
    expect(a.logged).toHaveLength(0);
    const b = setup({ "1001": call("HIT") }, { log: async () => ({}) });
    expect(await closeDue(bought, b.deps)).toEqual([]);
    expect(bought["1001"].closed).toBeUndefined();
  });

  it("closes at most `max` positions per run, oldest first", async () => {
    const bought: Record<string, Position> = Object.fromEntries(["1003", "1001", "1002"].map((id) => [id, { ...base, up: true, exp: 100 }]));
    const { deps } = setup({ "1001": call("HIT"), "1002": call("HIT"), "1003": call("HIT") });
    expect((await closeDue(bought, deps, 2)).map((r) => r.id)).toEqual(["1001", "1002"]);
    expect((await closeDue(bought, deps, 2)).map((r) => r.id)).toEqual(["1003"]);
  });
});
