// `GET /calls?status=`: each filter returns only calls whose `status` (or `buyable`) matches it. No network.
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STATUS_FILTERS, callStatus, matchesStatus, startApi } from "../src/api.ts";
import { ECON } from "../src/config.ts";
import { Store, type CallRec } from "../src/store.ts";

const T = Math.floor(Date.now() / 1000);
const buyer = { account: "0.0.999", evm: "0x9", paymentTx: "t", at: 1 };
function rec(id: string, over: Partial<CallRec> = {}): CallRec {
  return {
    id, seller: "0x" + "1".repeat(40), sellerName: "momo", commit: "0x" + "0".repeat(64), horizon: 3600, postedAt: T - 60, buyDeadline: T + 840, expiry: T + 3540, revealDeadline: T + 5340,
    up: true, salt: "0x" + "2".repeat(64), coverPerBuyer: ECON.cover.toString(), bondPerBuyer: ECON.bond.toString(), maxBuyers: 3, buyers: [], hcs: {}, ...over,
  } as CallRec;
}
const calls: Record<string, CallRec> = {
  "1001": rec("1001"), // open, buyable
  "1002": rec("1002", { sellerName: undefined, salt: undefined, up: undefined }), // open, outside and not sealed: not buyable
  "1003": rec("1003", { buyDeadline: T - 10 }), // closed: buy window over
  "1004": rec("1004", { buyers: [buyer, buyer, buyer] }), // closed: full
  "1005": rec("1005", { buyDeadline: T - 3000, expiry: T - 100 }), // expired, not settled yet
  "1006": rec("1006", { buyDeadline: T - 7000, expiry: T - 4000, settled: true, outcome: "hit" }), // settled
};

describe("matchesStatus", () => {
  const ids = (want: Parameters<typeof matchesStatus>[1]) => Object.values(calls).filter((c) => matchesStatus(c, want, T)).map((c) => c.id);
  it("open, closed, expired and settled are exact", () => {
    expect(ids("open")).toEqual(["1001", "1002"]);
    expect(ids("closed")).toEqual(["1003", "1004"]);
    expect(ids("expired")).toEqual(["1005"]);
    expect(ids("settled")).toEqual(["1006"]);
    for (const s of ["open", "closed", "expired", "settled"] as const) for (const id of ids(s)) expect(callStatus(calls[id], T)).toBe(s);
  });
  it("buyable is open and sellable; unsettled is everything not settled; no filter is everything", () => {
    expect(ids("buyable")).toEqual(["1001"]);
    expect(ids("unsettled")).toEqual(["1001", "1002", "1003", "1004", "1005"]);
    expect(ids(null)).toHaveLength(6);
  });
});

describe("GET /calls?status=", () => {
  const store = new Store(null);
  Object.assign(store.state.calls, calls);
  const stub = { store, market: { id: "0.0.11720116" }, escrow: () => ({ contractId: "0.0.1" }), topics: () => null, outsideLabel: () => undefined };
  let base = "";
  let server: ReturnType<typeof startApi>;
  beforeAll(async () => {
    server = startApi(stub as never, 0);
    await new Promise((ok) => server.once("listening", ok));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());
  const get = async (q: string) => {
    const r = await fetch(`${base}/calls${q}`);
    return { status: r.status, body: (await r.json()) as { items?: { id: string; status: string; buyable: boolean }[]; error?: string } };
  };

  it("status=open returns only calls whose status is open (never closed ones)", async () => {
    const { body } = await get("?status=open");
    expect(body.items!.map((i) => i.id).sort()).toEqual(["1001", "1002"]);
    expect(body.items!.every((i) => i.status === "open")).toBe(true);
  });
  it("every exact filter returns only items carrying that status", async () => {
    for (const s of ["open", "closed", "expired", "settled"]) {
      const { body } = await get(`?status=${s}`);
      expect(body.items!.length).toBeGreaterThan(0);
      expect(body.items!.every((i) => i.status === s), s).toBe(true);
    }
  });
  it("status=buyable returns only items with buyable: true", async () => {
    const { body } = await get("?status=buyable");
    expect(body.items!.map((i) => i.id)).toEqual(["1001"]);
    expect(body.items![0]).toMatchObject({ status: "open", buyable: true });
  });
  it("status=unsettled is every call still waiting for its outcome; no filter returns all", async () => {
    expect((await get("?status=unsettled")).body.items!.map((i) => i.id).sort()).toEqual(["1001", "1002", "1003", "1004", "1005"]);
    expect((await get("")).body.items).toHaveLength(6);
  });
  it("an unknown status is a 400 that lists the filters", async () => {
    const { status, body } = await get("?status=live");
    expect(status).toBe(400);
    for (const f of STATUS_FILTERS) expect(body.error).toContain(f);
  });
});
