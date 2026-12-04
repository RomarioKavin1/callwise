import { describe, expect, it } from "vitest";
import { GENESIS, buildLine, isOutside, misclassified, pnl, reclassifyNote, sha256Hex, verifyChain, type LedgerLine } from "../src/ledger.ts";
import { Books } from "../src/market.ts";
import { Store, type CallRec } from "../src/store.ts";
import { ledgerView, statsView } from "../src/api.ts";

const house = new Set(["0.0.11720116", "0.0.111", "0xabc0000000000000000000000000000000000001"]);

describe("ledger hash chain", () => {
  it("chains each line to the sha256 of the previous JSON", () => {
    const a = buildLine({ kind: "revenue", what: "x402 buy call #1", amountTinybar: 100_000_000n, counterparty: "0.0.999", tx: "t1" }, 0, null, house);
    const b = buildLine({ kind: "cost", what: "cover call #1", amountTinybar: 80_000_000n, counterparty: "0.0.999", tx: "t2" }, 1, a.json, house);
    expect(a.line.prev).toBe(GENESIS);
    expect(b.line.prev).toBe(sha256Hex(a.json));
    expect(verifyChain([a.json, b.json]).ok).toBe(true);
  });

  it("detects a tampered line and a gap", () => {
    const a = buildLine({ kind: "revenue", what: "x", amountTinybar: 1n, counterparty: "0.0.1", tx: null }, 0, null, house);
    const b = buildLine({ kind: "cost", what: "y", amountTinybar: 1n, counterparty: "0.0.1", tx: null }, 1, a.json, house);
    const c = buildLine({ kind: "cost", what: "z", amountTinybar: 1n, counterparty: "0.0.1", tx: null }, 2, b.json, house);
    const forged = a.json.replace('"amountTinybar":"1"', '"amountTinybar":"9"');
    expect(verifyChain([forged, b.json, c.json])).toEqual({ ok: false, badAt: 1 });
    expect(verifyChain([a.json, c.json]).ok).toBe(false);
  });

  it("marks outside counterparties (case-insensitive on EVM addresses)", () => {
    expect(isOutside("0.0.999", house)).toBe(true);
    expect(isOutside("0.0.111", house)).toBe(false);
    expect(isOutside("0xABC0000000000000000000000000000000000001", house)).toBe(false);
    const l = buildLine({ kind: "revenue", what: "x402", amountTinybar: 1n, counterparty: "0.0.111", tx: null }, 0, null, house);
    expect(l.line.outside).toBe(false);
  });

  it("rejects negative amounts and keeps lines under 1024 bytes", () => {
    expect(() => buildLine({ kind: "cost", what: "x", amountTinybar: -1n, counterparty: "0.0.1", tx: null }, 0, null, house)).toThrow();
    const big = buildLine({ kind: "cost", what: "w".repeat(5000), amountTinybar: 1n, counterparty: "c".repeat(500), tx: "t".repeat(500) }, 0, null, house);
    expect(Buffer.byteLength(big.json)).toBeLessThanOrEqual(1024);
  });

  it("sums a P&L with outside and house payers", () => {
    const lines: LedgerLine[] = [];
    let prev: string | null = null;
    const add = (kind: "revenue" | "cost", what: string, amt: bigint, cp: string) => {
      const r = buildLine({ kind, what, amountTinybar: amt, counterparty: cp, tx: null }, lines.length, prev, house);
      lines.push(r.line);
      prev = r.json;
    };
    add("revenue", "x402 buy call #1", 100_000_000n, "0.0.999");
    add("revenue", "x402 buy call #1", 100_000_000n, "0.0.111");
    add("revenue", "listing fee call #1", 10_000_000n, "0.0.111");
    add("cost", "cover call #1", 80_000_000n, "0.0.999");
    add("cost", "cover call #1", 80_000_000n, "0.0.111");
    add("cost", "fees: 3 hcs", 300_000n, "hedera-network-fees");
    const p = pnl(lines);
    expect(p.revenueHbar).toBe(2.1);
    expect(p.costHbar).toBeCloseTo(1.603, 8);
    expect(p.netTinybar).toBe(String(210_000_000 - 160_300_000));
    expect(p.outsidePayers).toBe(1);
    expect(p.housePayers).toBe(1);
    expect(p.outsideRevenueHbar).toBe(1);
  });
});

describe("Books", () => {
  it("appends to the chain and queues every line for HCS", async () => {
    const store = new Store(null);
    store.state.topics = { calls: "0.0.1", ledger: "0.0.2" };
    const sent: [string, string][] = [];
    const books = new Books(store, house, { submit: async (t, m) => (sent.push([t, m]), { seq: sent.length, txId: `0.0.11720116@1.${sent.length}` }) });
    books.book({ kind: "revenue", what: "x402", amountTinybar: 1n, counterparty: "0.0.9", tx: null });
    books.announce({ t: "post", callId: "0" });
    books.book({ kind: "cost", what: "cover", amountTinybar: 1n, counterparty: "0.0.9", tx: null });
    expect(store.state.outbox).toHaveLength(3);
    await books.flush();
    expect(store.state.outbox).toHaveLength(0);
    expect(sent.map((s) => s[0])).toEqual(["0.0.2", "0.0.1", "0.0.2"]);
    expect(store.state.ledger.map((r) => r.seq)).toEqual([1, 3]);
    expect(verifyChain(store.state.ledger.map((r) => r.json)).ok).toBe(true);
    // each HCS submit is a market-paid fee, booked later as one cost line
    expect(store.state.fees).toHaveLength(3);
    // HCS-only fees wait for the hourly batch (a fee line is itself an HCS message: no trickle)
    expect(await books.bookFees(async () => ({ fee: 1000n, consensus: "1.1" }), { minAgeS: 0 })).toBeNull();
    const line = await books.bookFees(async () => ({ fee: 1000n, consensus: "1.1" }), { minAgeS: 0, force: true });
    expect(line?.amountTinybar).toBe("3000");
    expect(line?.outside).toBe(true);
    expect(store.state.fees).toHaveLength(0);
  });

  it("keeps the outbox when HCS fails and retries in order", async () => {
    const store = new Store(null);
    store.state.topics = { calls: "0.0.1", ledger: "0.0.2" };
    let fail = true;
    const books = new Books(store, house, { submit: async () => { if (fail) throw new Error("down"); return { seq: 1, txId: "a@1.1" }; } });
    books.book({ kind: "revenue", what: "x", amountTinybar: 1n, counterparty: "0.0.9", tx: null });
    await books.flush();
    expect(store.state.outbox).toHaveLength(1);
    fail = false;
    await books.flush();
    expect(store.state.outbox).toHaveLength(0);
  });
});

describe("P&L honesty (fix 4)", () => {
  const chain = (house: Set<string>) => {
    const lines: LedgerLine[] = [];
    let prev: string | null = null;
    const add = (kind: "revenue" | "cost", what: string, amt: bigint, cp: string) => {
      const r = buildLine({ kind, what, amountTinybar: amt, counterparty: cp, tx: null }, lines.length, prev, house);
      lines.push(r.line);
      prev = r.json;
    };
    return { lines, add };
  };

  it("a refunded payment is negative revenue: no revenue, no payer", () => {
    const { lines, add } = chain(house);
    add("revenue", "x402 buy call #1", 100_000_000n, "0.0.999"); // refunded below
    add("cost", "refund call #1: execution reverted", 100_000_000n, "0.0.999");
    add("revenue", "x402 buy call #2", 100_000_000n, "0.0.555"); // kept
    add("cost", "cover call #2", 60_000_000n, "0.0.555");
    const p = pnl(lines, house);
    expect(p.revenueHbar).toBe(1);
    expect(p.costHbar).toBe(0.6);
    expect(p.netHbar).toBeCloseTo(0.4, 8);
    expect(p.paymentRefundsHbar).toBe(1);
    expect(p.paymentRefunds).toBe(1);
    // the stored line stays `cost`; the label says how it is counted
    expect(p.byWhat["cost:refund"]).toEqual({ kind: "cost", countedAs: "negative-revenue", count: 1, hbar: 1 });
    expect(p.byWhat["cost:cover"]).toEqual({ kind: "cost", countedAs: "cost", count: 1, hbar: 0.6 });
    expect(p.byWhat["revenue:x402"]).toEqual({ kind: "revenue", countedAs: "revenue", count: 2, hbar: 2 });
    expect(lines[1].kind).toBe("cost");
    expect(p.outsideRevenueHbar).toBe(1);
    expect(p.outsidePayers).toBe(1); // 0.0.999 was refunded: not a payer
  });

  it("a payer who paid twice and was refunded once still counts", () => {
    const { lines, add } = chain(house);
    add("revenue", "x402 buy call #1", 100_000_000n, "0.0.999");
    add("revenue", "x402 buy call #2", 100_000_000n, "0.0.999");
    add("cost", "refund call #2 (retry): x", 100_000_000n, "0.0.999");
    expect(pnl(lines, house).outsidePayers).toBe(1);
  });

  it("outside/house follows the current house set both ways; the stored lines are untouched", () => {
    const { lines, add } = chain(new Set(["0.0.111"]));
    add("revenue", "x402 buy call #1", 100_000_000n, "0.0.111"); // stored house
    add("revenue", "x402 buy call #1", 100_000_000n, "0.0.222"); // stored outside
    const now = new Set(["0.0.222"]); // 0.0.111 left the house, 0.0.222 joined
    const p = pnl(lines, now);
    expect([p.outsidePayers, p.housePayers]).toEqual([1, 1]);
    expect(lines.map((l) => l.outside)).toEqual([false, true]);
    expect(misclassified(lines, now).map((l) => l.n)).toEqual([0, 1]);
    const note = reclassifyNote(lines, now)!;
    expect(note.input).toMatchObject({ kind: "note", amountTinybar: 0n });
    expect(note.input.what).toMatch(/house #1.*outside #0/);
    expect(reclassifyNote(lines, new Set(["0.0.111"]))).toBeNull();
  });

  it("Books.reclassify publishes one note per change, the chain stays valid, and notes don't count", () => {
    const store = new Store(null);
    const h = new Set(["0.0.11720116"]);
    const books = new Books(store, h, null);
    books.book({ kind: "revenue", what: "x402 buy call #1", amountTinybar: 100_000_000n, counterparty: "0.0.999", tx: null });
    expect(books.reclassify()).toBeNull();
    h.add("0.0.999");
    const note = books.reclassify()!;
    expect(note.kind).toBe("note");
    expect(note.outside).toBe(false);
    expect(books.reclassify()).toBeNull();
    expect(verifyChain(store.state.ledger.map((r) => r.json)).ok).toBe(true);
    expect(books.pnl()).toMatchObject({ revenueHbar: 1, housePayers: 1, outsidePayers: 0 });
  });

  it("/stats and /ledger report the same totals; /ledger shows the current flag and the stored one", () => {
    const store = new Store(null);
    const h = new Set(["0.0.11720116"]);
    const books = new Books(store, h, null);
    books.book({ kind: "revenue", what: "x402 buy call #1", amountTinybar: 100_000_000n, counterparty: "0.0.999", tx: null });
    books.book({ kind: "cost", what: "cover call #1", amountTinybar: 60_000_000n, counterparty: "0.0.999", tx: null });
    books.book({ kind: "revenue", what: "x402 buy call #2", amountTinybar: 100_000_000n, counterparty: "0.0.888", tx: null });
    books.book({ kind: "cost", what: "refund call #2: x", amountTinybar: 100_000_000n, counterparty: "0.0.888", tx: null });
    h.add("0.0.999");
    const calls: CallRec[] = [
      { ...callRec("1"), settled: true, outcome: "hit", coverPerBuyer: "60000000", bondPerBuyer: "90000000", buyers: [buyer] },
      { ...callRec("2"), settled: true, outcome: "miss", coverPerBuyer: "60000000", bondPerBuyer: "90000000", buyers: [buyer, buyer] },
    ];
    const st = statsView(books.pnl(), calls, 0.1);
    const lv = ledgerView(store.state.ledger, books.house, books.pnl(), 200, null);
    for (const k of ["revenueTinybar", "costTinybar", "netTinybar", "outsidePayers", "housePayers", "outsideRevenueHbar", "houseRevenueHbar"] as const) expect(st[k]).toEqual(lv.totals[k]);
    expect(st).toMatchObject({ revenueHbar: 1, netHbar: 0.4, housePayers: 1, outsidePayers: 0, paymentRefundsHbar: 1, paymentRefunds: 1 });
    // the refund figure is one field with one meaning in both bodies
    expect(st.paymentRefundsHbar).toBe(lv.totals.paymentRefundsHbar);
    expect(st).not.toHaveProperty("refundedHbar");
    expect(lv.totals).not.toHaveProperty("refundedHbar");
    // escrow payouts, per-call terms, not ECON: hit pays the seller 1 x 0.6 cover; miss pays buyers 2 x (0.6 + 0.9)
    expect(st.sellerPayoutsHbar).toBe(0.6);
    expect(st.buyerPayoutsHbar).toBe(3);
    expect(st.sellerPayoutsUsd).toBe(0.06);
    expect(st.buyerPayoutsUsd).toBe(0.3);
    expect(lv.items[0]).toMatchObject({ outside: false, storedOutside: true });
    expect(lv.items[2]).not.toHaveProperty("storedOutside");
    expect(lv.verified).toBe(true);
  });
});

describe("/stats field names", () => {
  it("every ledger total is identical in /stats and /ledger", () => {
    const store = new Store(null);
    const books = new Books(store, new Set(["0.0.11720116"]), null);
    books.book({ kind: "revenue", what: "x402 buy call #1", amountTinybar: 100_000_000n, counterparty: "0.0.999", tx: null });
    books.book({ kind: "cost", what: "refund call #1: x", amountTinybar: 100_000_000n, counterparty: "0.0.999", tx: null });
    books.book({ kind: "revenue", what: "x402 buy call #2", amountTinybar: 100_000_000n, counterparty: "0.0.888", tx: null });
    books.book({ kind: "cost", what: "voidfee call #2", amountTinybar: 40_000_000n, counterparty: "0.0.888", tx: null });
    books.book({ kind: "cost", what: "fees: 2 hcs", amountTinybar: 1_000_000n, counterparty: "hedera-network-fees", tx: null });
    const p = books.pnl();
    const st = statsView(p, [], null) as Record<string, unknown>;
    const lv = ledgerView(store.state.ledger, books.house, p, 200, null);
    for (const [k, v] of Object.entries(lv.totals)) expect(st[k], k).toEqual(v);
    expect(p).toMatchObject({ revenueHbar: 0.6, costHbar: 0.01, paymentRefundsHbar: 1, paymentRefunds: 1, voidFeesReturnedHbar: 0.4 });
    expect(p.byWhat["cost:voidfee"]).toMatchObject({ kind: "cost", countedAs: "negative-revenue", hbar: 0.4 });
    expect(p.byWhat["cost:fees"]).toMatchObject({ kind: "cost", countedAs: "cost" });
    // revenue - negative revenue = revenueHbar; only countedAs "cost" lines make costHbar
    const sum = (as: string) => Object.values(p.byWhat).filter((b) => b.countedAs === as).reduce((a, b) => a + b.hbar, 0);
    expect(sum("revenue") - sum("negative-revenue")).toBeCloseTo(p.revenueHbar, 8);
    expect(sum("cost")).toBeCloseTo(p.costHbar, 8);
  });

  it("callsSettled counts every settled call; hitRate is over decided (hit + miss) calls only", () => {
    const calls: CallRec[] = [
      { ...callRec("1"), settled: true, outcome: "hit", buyers: [buyer] },
      { ...callRec("2"), settled: true, outcome: "hit" },
      { ...callRec("3"), settled: true, outcome: "miss", buyers: [buyer] },
      { ...callRec("4"), settled: true, outcome: "void", buyers: [buyer] },
      { ...callRec("5") }, // not settled
    ];
    const st = statsView(pnl([]), calls, null);
    expect(st).toMatchObject({ callsSettled: 4, callsDecided: 3, callsHit: 2, callsMiss: 1, callsVoid: 1, hitRate: 0.6667 });
    expect(st.callsSettled).toBe(st.callsHit + st.callsMiss + st.callsVoid);
    // a VOID pays neither side from the escrow totals
    expect(st).toMatchObject({ sellerPayoutsHbar: 0.6, buyerPayoutsHbar: 1.2, sellerPayoutsUsd: null });
  });
});

const buyer = { account: "0.0.999", evm: "0x9", paymentTx: "t", at: 1 };
function callRec(id: string): CallRec {
  return { id, seller: "0x1", commit: "0x", horizon: 3600, postedAt: 1, expiry: 2, buyDeadline: 1, revealDeadline: 3, coverPerBuyer: "60000000", bondPerBuyer: "60000000", maxBuyers: 3, buyers: [], hcs: {} };
}
