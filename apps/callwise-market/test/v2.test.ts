// CallEscrow v2 in the market: the gas cap, the cut-over sync, the settle policy and the settle path wiring.
// The chain and the feed are fakes; `CallwiseAgent` methods run against a stub `this`.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FeedRound } from "../src/escrow.ts";

const feedState: { rounds: FeedRound[] } = { rounds: [] };
vi.mock("../src/escrow.ts", async (orig) => ({
  ...(await orig<typeof import("../src/escrow.ts")>()),
  latestRound: async () => feedState.rounds[feedState.rounds.length - 1],
  getRound: async (id: bigint) => feedState.rounds.find((r) => r.roundId === id) ?? null,
}));

const { CallwiseAgent } = await import("../src/agent.ts");
const { callView } = await import("../src/api.ts");
const { gasLimitFor } = await import("../src/escrow.ts");
const { GAS_CAP } = await import("../src/config.ts");
const { Store } = await import("../src/store.ts");
type CallRec = import("../src/store.ts").CallRec;

const now = () => Math.floor(Date.now() / 1000);
const PH = 1n << 64n;
const SELLER = "0x" + "5e".repeat(20);
/** Feed rounds 1..n of phase 1 at the given times; the price of round i is 5_000_000 + i. */
const setFeed = (times: number[]) => (feedState.rounds = times.map((u, i) => ({ roundId: PH + BigInt(i + 1), answer: 5_000_000n + BigInt(i + 1), updatedAt: u })));

function rec(id: string, over: Partial<CallRec> = {}): CallRec {
  const t = now();
  return { id, v: 2, seller: SELLER, commit: "0x" + "c".repeat(64), horizon: 3600, postedAt: t - 3700, expiry: t - 100, buyDeadline: t - 2800, revealDeadline: t + 1700, coverPerBuyer: "60000000", bondPerBuyer: "60000000", maxBuyers: 3, buyers: [], hcs: {}, ...over };
}

describe("gas cap on market txs", () => {
  it("estimate + 15 % (+ head-room), never above the cap", () => {
    expect(gasLimitFor(200_000n)).toBe(230_000n);
    expect(gasLimitFor(200_000n, 90_000n)).toBe(320_000n);
    expect(gasLimitFor(GAS_CAP - 10n)).toBe(GAS_CAP);
    expect(GAS_CAP).toBe(1_500_000n);
  });
  it("a call that needs more than the cap is not sent", () => {
    expect(() => gasLimitFor(14_000_000n)).toThrow(/over the 1500000 cap/);
  });
});

describe("call view on v2", () => {
  it("startPrice is null until the first round after posting, then set with its round", () => {
    const c = rec("1000", { expiry: now() + 3000, buyDeadline: now() + 600, sellerName: "momo", up: true, salt: "0x" + "1".repeat(64) });
    const v = callView(c, "root.eth", 0.05, undefined, { v1: "0.0.1", v2: "0.0.2" });
    expect(v).toMatchObject({ startPrice: null, startRound: null, startPriceUsd: null, contractVersion: "v2", contractId: "0.0.2", status: "open", buyable: true });
    expect(JSON.parse(JSON.stringify(v)).startPrice).toBeNull();
    const w = callView({ ...c, startPrice: "5000003", startRound: (PH + 3n).toString() }, "root.eth", 0.05);
    expect(w).toMatchObject({ startPrice: "5000003", startRound: (PH + 3n).toString(), startPriceUsd: 0.05000003 });
  });
  it("a v1 call is labelled with the v1 contract", () => {
    expect(callView(rec("7", { v: 1, startPrice: "5000000" }), null, null, undefined, { v1: "0.0.1", v2: "0.0.2" })).toMatchObject({ contractVersion: "v1", contractId: "0.0.1", startPrice: "5000000" });
  });
});

describe("cut-over sync", () => {
  function fake(v1History: boolean) {
    const store = new Store(null);
    if (v1History) {
      store.state.calls["0"] = rec("0", { v: undefined, settled: true });
      store.state.calls["1"] = rec("1", { v: undefined });
      store.state.syncedCallCount = 2;
    }
    const adopted: [bigint, number][] = [];
    const v1Reads: bigint[] = [];
    const self = {
      store,
      escrow: () => ({ version: 2, contractId: "0.0.2", firstCallId: 1000n, nextCallId: async () => 1002n, getCall: async (id: bigint) => ({ id, outcome: "open" }) }),
      escrowV1: () => ({ contractId: "0.0.1", callCount: async () => 3n, getCall: async (id: bigint) => (v1Reads.push(id), { id, outcome: "open" }) }),
      adopt: async (cc: { id: bigint }, v: number) => {
        adopted.push([cc.id, v]);
        store.state.calls[cc.id.toString()] = rec(cc.id.toString(), { v: v as 1 | 2, listingBooked: true, hcs: { post: true }, sellerName: "momo" });
      },
    };
    return { store, adopted, v1Reads, sync: () => CallwiseAgent.prototype.sync.call(self as never) };
  }

  it("marks stored calls v1, catches up v1 once, freezes it, and syncs v2 from id 1000", async () => {
    const f = fake(true);
    await f.sync();
    expect(f.store.state.calls["0"].v).toBe(1);
    expect(f.store.state.calls["1"].v).toBe(1);
    expect(f.adopted).toEqual([[2n, 1], [1000n, 2], [1001n, 2]]);
    expect(f.store.state).toMatchObject({ v1Frozen: true, syncedCallCount: 3, syncedNextId: 1002 });
    // afterwards v1 is never read again, and v2 continues from its cursor
    f.v1Reads.length = 0;
    f.adopted.length = 0;
    await f.sync();
    expect(f.v1Reads).toEqual([]);
    expect(f.adopted).toEqual([]);
  });
  it("a fresh store takes nothing from v1", async () => {
    const f = fake(false);
    await f.sync();
    expect(f.adopted).toEqual([[1000n, 2], [1001n, 2]]);
    expect(f.v1Reads).toEqual([]);
    expect(f.store.state.v1Frozen).toBe(true);
  });
});

describe("settleOne on v2", () => {
  type Sent = { fn: string; args: unknown[] };
  function fake(r: CallRec, chain: { revealed: boolean; buyers: number }) {
    const store = new Store(null);
    store.state.calls[r.id] = r;
    const sent: Sent[] = [];
    const fees: unknown[] = [];
    const cc: Record<string, unknown> = { id: BigInt(r.id), seller: r.seller, outcome: "open", revealed: chain.revealed, up: true, postedAt: r.postedAt, expiry: r.expiry, revealDeadline: r.revealDeadline, buyers: Array(chain.buyers).fill("0xb"), startRound: 0n, startPrice: 0n, endRound: 0n, endPrice: 0n };
    const mk = (version: 1 | 2) => ({
      version,
      iface: null,
      getCall: async () => cc,
      reveal: async (...a: unknown[]) => (sent.push({ fn: `v${version}.reveal`, args: a }), (cc.revealed = true), "0xreveal"),
      settle: async (...a: unknown[]) => {
        sent.push({ fn: "v2.settle", args: a });
        const [, , start, end] = a as [unknown, bigint, bigint, bigint];
        const price = (id: bigint) => feedState.rounds.find((x) => x.roundId === id)?.answer ?? 0n;
        Object.assign(cc, { outcome: start === 0n ? (cc.revealed ? "void" : "miss") : "hit", startRound: start, startPrice: price(start), endRound: end, endPrice: price(end) });
        return "0xsettle";
      },
      settleAtLatestV1: async (...a: unknown[]) => (sent.push({ fn: "v1.settleAtLatest", args: a }), (cc.outcome = "void"), "0xsettlev1"),
      settleV1: async (...a: unknown[]) => (sent.push({ fn: "v1.settle", args: a }), (cc.outcome = "hit"), "0xsettlev1"),
    });
    const v2 = mk(2);
    const v1 = mk(1);
    const self = {
      store,
      sellers: { momo: { signer: "momo-signer", mutex: { run: (f: () => unknown) => f() } } },
      marketSigner: "market-signer",
      marketMutex: { run: (f: () => unknown) => f() },
      books: { trackFee: (...a: unknown[]) => fees.push(a), announce: () => {} },
      escrow: () => v2,
      escrowV1: () => v1,
      statsLabel: () => undefined,
    };
    return { store, sent, fees, cc, run: () => CallwiseAgent.prototype.settleOne.call(self as never, store.state.calls[r.id]) };
  }
  let base: CallRec;
  beforeEach(() => {
    base = rec("1005");
    // rounds: 1 before the post, 2 and 3 during the call, 4 after expiry
    setFeed([base.postedAt - 500, base.postedAt + 60, base.expiry - 30, base.expiry + 20]);
  });

  it("a house call: the seller reveals after expiry, then settles with the start and end rounds", async () => {
    const f = fake({ ...base, sellerName: "momo", up: true, salt: "0xsalt" }, { revealed: false, buyers: 0 });
    await f.run();
    expect(f.sent).toEqual([
      { fn: "v2.reveal", args: ["momo-signer", 1005n, true, "0xsalt"] },
      { fn: "v2.settle", args: ["momo-signer", 1005n, PH + 2n, PH + 3n] },
    ]);
    expect(f.fees).toEqual([]); // the house seller's gas is not the market's
    expect(f.store.state.calls["1005"]).toMatchObject({ settled: true, outcome: "hit", startRound: (PH + 2n).toString(), startPrice: "5000002", endRound: (PH + 3n).toString(), endPrice: "5000003", settlePath: `settle(${PH + 2n},${PH + 3n})` });
  });

  it("never reveals before expiry + grace, even for a house call", async () => {
    const t = now();
    const f = fake({ ...base, expiry: t + 5, revealDeadline: t + 1805, sellerName: "momo", up: true, salt: "0xsalt" }, { revealed: false, buyers: 1 });
    await f.run();
    expect(f.sent).toEqual([]);
    const g = fake({ ...base, expiry: t - 3, revealDeadline: t + 1797, sellerName: "momo", up: true, salt: "0xsalt" }, { revealed: false, buyers: 1 });
    await g.run();
    expect(g.sent).toEqual([]);
  });

  it("an outside call with buyers: the market settles it and books the gas", async () => {
    const f = fake(base, { revealed: true, buyers: 2 });
    await f.run();
    expect(f.sent).toEqual([{ fn: "v2.settle", args: ["market-signer", 1005n, PH + 2n, PH + 3n] }]);
    expect(f.fees).toEqual([["evm", "0xsettle", "gas"]]);
  });

  it("policy: an outside call nobody bought is left to its seller (no tx), revealed or not", async () => {
    const f = fake(base, { revealed: true, buyers: 0 });
    await f.run();
    expect(f.sent).toEqual([]);
    const t = now();
    const g = fake({ ...base, expiry: t - 4000, revealDeadline: t - 2200, up: true, salt: "0xsalt", sealed: true }, { revealed: false, buyers: 0 });
    await g.run();
    expect(g.sent).toEqual([]);
    expect(g.store.state.calls["1005"].settled).toBeUndefined();
  });

  it("...but its outcome is recorded once the seller settles it", async () => {
    const f = fake(base, { revealed: true, buyers: 0 });
    Object.assign(f.cc, { outcome: "miss", startRound: PH + 2n, startPrice: 5_000_002n, endRound: PH + 3n, endPrice: 5_000_001n });
    await f.run();
    expect(f.sent).toEqual([]);
    expect(f.store.state.calls["1005"]).toMatchObject({ settled: true, outcome: "miss", startPrice: "5000002", endPrice: "5000001" });
  });

  it("no round during the call: settle(id, 0, endRound) and the record has no start price", async () => {
    setFeed([base.postedAt - 500, base.expiry + 20]);
    const f = fake({ ...base, startPrice: "123", startRound: "9" }, { revealed: true, buyers: 1 });
    await f.run();
    expect(f.sent).toEqual([{ fn: "v2.settle", args: ["market-signer", 1005n, 0n, PH + 1n] }]);
    const r = f.store.state.calls["1005"];
    expect(r).toMatchObject({ settled: true, outcome: "void", endRound: (PH + 1n).toString() });
    expect(r.startPrice).toBeUndefined();
    expect(r.startRound).toBeUndefined();
  });

  it("unrevealed past the reveal deadline with buyers: settle(id, 0, 0) is a MISS", async () => {
    const t = now();
    const f = fake({ ...base, expiry: t - 4000, revealDeadline: t - 2200 }, { revealed: false, buyers: 1 });
    await f.run();
    expect(f.sent).toEqual([{ fn: "v2.settle", args: ["market-signer", 1005n, 0n, 0n] }]);
    expect(f.store.state.calls["1005"].outcome).toBe("miss");
  });

  it("a v1 call left open at the cut-over settles on the v1 contract with the v1 path", async () => {
    setFeed([base.postedAt - 500]); // no round since expiry -> v1 settleAtLatest
    const f = fake({ ...base, id: "7", v: 1, startPrice: "5000001" }, { revealed: true, buyers: 0 });
    await f.run();
    expect(f.sent).toEqual([{ fn: "v1.settleAtLatest", args: ["market-signer", 7n] }]);
    expect(f.store.state.calls["7"]).toMatchObject({ settled: true, startPrice: "5000001", settlePath: "v1 settleAtLatest" });
  });
});

describe("start price of a running call", () => {
  it("is filled from the first round after posting, and only for open v2 calls", async () => {
    const t = now();
    const store = new Store(null);
    store.state.calls["1000"] = rec("1000", { postedAt: t - 600, expiry: t + 3000 });
    store.state.calls["1001"] = rec("1001", { postedAt: t - 100, expiry: t + 3500 });
    store.state.calls["3"] = rec("3", { v: 1, postedAt: t - 600, expiry: t + 3000 });
    store.state.calls["1002"] = rec("1002", { postedAt: t - 4000, expiry: t - 400 }); // expired with no round in it
    setFeed([t - 5000, t - 300, t - 200]);
    await CallwiseAgent.prototype.fillStartPrices.call({ store } as never);
    expect(store.state.calls["1000"]).toMatchObject({ startRound: (PH + 2n).toString(), startPrice: "5000002" });
    expect(store.state.calls["1001"].startPrice).toBeUndefined(); // no round after its post yet
    expect(store.state.calls["3"].startPrice).toBeUndefined(); // v1: untouched
    expect(store.state.calls["1002"].startPrice).toBeUndefined(); // its first round came after expiry: it will be VOID
  });
});

describe("register eligibility across contracts", () => {
  it("counts a settled call with a buyer on v2 (ids from 1000) and in v1 history", async () => {
    const { settledCallsWithBuyers } = await import("../src/outside.ts");
    const a = "0x" + "a".repeat(40);
    const b = "0x" + "b".repeat(40);
    const c = "0x" + "c".repeat(40);
    type CallRecLike = Parameters<typeof settledCallsWithBuyers>[0][number];
    const calls = ([
      { id: "7", v: 1, seller: a, settled: true, buyers: [{}] }, // v1 history
      { id: "1003", v: 2, seller: b, settled: true, buyers: [{}] }, // v2
      { id: "1004", v: 2, seller: c, settled: true, buyers: [] }, // nobody bought
      { id: "1005", v: 2, seller: c, settled: false, buyers: [{}] }, // still open
    ] as unknown) as CallRecLike[];
    expect(settledCallsWithBuyers(calls, a)).toBe(1);
    expect(settledCallsWithBuyers(calls, b.toUpperCase().replace("0X", "0x"))).toBe(1);
    expect(settledCallsWithBuyers(calls, c)).toBe(0);
  });
});
