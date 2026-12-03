import { describe, expect, it } from "vitest";
import { GENESIS, buildLine, isOutside, pnl, sha256Hex, verifyChain, type LedgerLine } from "../src/ledger.ts";
import { Books } from "../src/market.ts";
import { Store } from "../src/store.ts";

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
