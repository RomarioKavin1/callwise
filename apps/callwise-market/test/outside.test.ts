// Outside sellers: seal verification, the buy refusal for unsealed calls, and register validation. No network:
// the chain is a fake, and the API runs on an ephemeral local port with a stub agent.
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Wallet, hexlify, randomBytes } from "ethers";
import { CallwiseAgent } from "../src/agent.ts";
import { callView, startApi } from "../src/api.ts";
import { ECON, HORIZON_S } from "../src/config.ts";
import { isRejection, parseSealBody, registerMessage, sealMessage, termsProblem, validateRegister, verifySeal, type RegisterDeps } from "../src/outside.ts";
import { commitOf } from "../src/strategy.ts";
import { Store, type CallRec } from "../src/store.ts";

const seller = new Wallet(hexlify(randomBytes(32)));
const other = new Wallet(hexlify(randomBytes(32)));
const now = () => Math.floor(Date.now() / 1000);

async function sealFor(w: Wallet, callId: string, up: boolean, salt: string) {
  return { up, salt, signature: await w.signMessage(sealMessage(callId, up, salt)) };
}

function rec(id: string, over: Partial<CallRec> = {}): CallRec {
  const t = now();
  return {
    id, seller: seller.address.toLowerCase(), commit: "0x" + "0".repeat(64), horizon: HORIZON_S, postedAt: t, expiry: t + HORIZON_S, buyDeadline: t + 900, revealDeadline: t + HORIZON_S + 1800,
    startPrice: "9000000", coverPerBuyer: ECON.cover.toString(), bondPerBuyer: ECON.bond.toString(), maxBuyers: ECON.maxBuyers, buyers: [], hcs: {}, ...over,
  };
}

describe("seal verification", () => {
  const salt = hexlify(randomBytes(32));
  const cc = { seller: seller.address.toLowerCase(), commit: commitOf(seller.address, true, salt) };

  it("accepts the seller's signature with the matching (up, salt)", async () => {
    const b = parseSealBody(await sealFor(seller, "7", true, salt));
    expect(isRejection(b)).toBe(false);
    expect(verifySeal("7", b as never, cc)).toBeNull();
  });
  it("rejects a signature from anyone but the on-chain seller (403)", async () => {
    const b = parseSealBody(await sealFor(other, "7", true, salt));
    expect(verifySeal("7", b as never, cc)).toMatchObject({ status: 403 });
  });
  it("rejects an (up, salt) that does not match the commit (422)", async () => {
    const wrongDir = parseSealBody(await sealFor(seller, "7", false, salt));
    expect(verifySeal("7", wrongDir as never, cc)).toMatchObject({ status: 422 });
    const s2 = hexlify(randomBytes(32));
    expect(verifySeal("7", parseSealBody(await sealFor(seller, "7", true, s2)) as never, cc)).toMatchObject({ status: 422 });
  });
  it("binds the signature to the call id (a seal for #8 replayed on #7 fails)", async () => {
    const b = await sealFor(seller, "8", true, salt);
    expect(verifySeal("7", parseSealBody(b) as never, cc)).toMatchObject({ status: 403 });
  });
  it("rejects malformed bodies (400)", () => {
    expect(parseSealBody({ up: "yes", salt: "0x00", signature: "0x" })).toMatchObject({ status: 400 });
    expect(parseSealBody({ up: true, salt: "0x1234", signature: "0x" + "1".repeat(130) })).toMatchObject({ status: 400 });
    expect(parseSealBody(null)).toMatchObject({ status: 400 });
  });
  it("standard terms only: the market escrows exactly ECON.cover per buyer", () => {
    expect(termsProblem(rec("1"))).toBeNull();
    expect(termsProblem(rec("1", { coverPerBuyer: (ECON.cover * 10n).toString() }))).toMatch(/coverPerBuyer/);
    expect(termsProblem(rec("1", { bondPerBuyer: "1" }))).toMatch(/bondPerBuyer/);
    expect(termsProblem(rec("1", { bondPerBuyer: (ECON.bond * 2n).toString() }))).toBeNull(); // a bigger bond is fine
    expect(termsProblem(rec("1", { maxBuyers: 5 }))).toMatch(/maxBuyers/);
    expect(termsProblem(rec("1", { horizon: 60 }))).toMatch(/horizon/);
  });
});

describe("CallwiseAgent.seal (fake chain)", () => {
  const salt = hexlify(randomBytes(32));
  const chainCall = { id: 3n, seller: seller.address.toLowerCase(), commit: commitOf(seller.address, false, salt), outcome: "open" as const };
  function fake() {
    const store = new Store(null);
    const self = {
      store,
      escrow: () => ({ exists: async (id: bigint) => id < 4n, getCall: async () => chainCall }),
      adopt: async () => {
        store.state.calls["3"] = rec("3", { commit: chainCall.commit });
      },
    };
    return { store, seal: (id: string, b: unknown) => CallwiseAgent.prototype.seal.call(self as never, id, b) };
  }

  it("stores the secret privately, idempotently, and the public view never shows it", async () => {
    const { store, seal } = fake();
    const body = await sealFor(seller, "3", false, salt);
    const r1 = await seal("3", body);
    expect(r1).toMatchObject({ sealed: true, already: false, buyable: true });
    expect(store.state.calls["3"]).toMatchObject({ up: false, salt, sealed: true });
    expect(await seal("3", body)).toMatchObject({ sealed: true, already: true });
    const v = callView(store.state.calls["3"], "root.eth", null) as Record<string, unknown>;
    expect(v.buyable).toBe(true);
    expect(v.up).toBeUndefined();
    expect(JSON.stringify(v)).not.toContain(salt.slice(2));
  });
  it("refuses a wrong signer, a wrong commit and an unknown call without storing anything", async () => {
    const { store, seal } = fake();
    expect(await seal("3", await sealFor(other, "3", false, salt))).toMatchObject({ status: 403 });
    expect(await seal("3", await sealFor(seller, "3", true, salt))).toMatchObject({ status: 422 });
    expect(await seal("9", await sealFor(seller, "9", false, salt))).toMatchObject({ status: 404 });
    expect(store.state.calls["3"]).toBeUndefined();
  });
});

describe("buy refuses unsealed outside calls before any payment", () => {
  const store = new Store(null);
  store.state.calls["1"] = rec("1"); // outside, not sealed
  store.state.calls["2"] = rec("2", { up: true, salt: hexlify(randomBytes(32)), sealed: true }); // outside, sealed
  store.state.calls["4"] = rec("4", { up: true, salt: hexlify(randomBytes(32)), sealed: true, coverPerBuyer: "500000000" }); // sealed, cover too big
  const stub = {
    store,
    market: { id: "0.0.11720116" },
    escrow: () => ({ contractId: "0.0.1" }),
    topics: () => null,
    outsideLabel: () => undefined,
  };
  let base = "";
  let server: ReturnType<typeof startApi>;
  beforeAll(async () => {
    server = startApi(stub as never, 0);
    await new Promise((ok) => server.once("listening", ok));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());

  it("409 with no x402 challenge for an unsealed call", async () => {
    const r = await fetch(`${base}/calls/1/buy`);
    expect(r.status).toBe(409);
    expect(r.headers.get("payment-required")).toBeNull();
    expect(await r.json()).toEqual({ error: "seller has not sealed this call with the market" });
  });
  it("409 for non-standard terms even when sealed", async () => {
    const r = await fetch(`${base}/calls/4/buy`);
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatch(/non-standard terms/);
  });
  it("GET /calls marks buyable per call", async () => {
    const r = (await (await fetch(`${base}/calls`)).json()) as { items: { id: string; buyable: boolean }[] };
    const by = Object.fromEntries(r.items.map((i) => [i.id, i.buyable]));
    expect(by).toEqual({ "1": false, "2": true, "4": false });
  });
  it("POST /calls/:id/seal rejects a non-JSON body with 400", async () => {
    const r = await fetch(`${base}/calls/1/seal`, { method: "POST", body: "nope" });
    expect(r.status).toBe(400);
  });
});

describe("register validation", () => {
  const deps = (over: Partial<RegisterDeps> = {}): RegisterDeps => ({
    checkLabel: (l) => (/^[a-z0-9][a-z0-9-]{1,18}[a-z0-9]$/.test(l) ? (["momo", "newsy", "market"].includes(l) ? "reserved" : null) : "bad label"),
    labelTaken: async () => false,
    posted: async () => 1n,
    labelOfEvm: () => null,
    evmOfLabel: () => null,
    ...over,
  });
  const body = async (label: string, w = seller, evm = seller.address, extra: Record<string, unknown> = {}) => ({
    label, evm, description: "trend follower", signature: await w.signMessage(registerMessage(label, evm)), ...extra,
  });

  it("accepts a fresh label signed by the address, with at least one posted call", async () => {
    const r = await validateRegister(await body("alpha-1"), deps());
    expect(r).toMatchObject({ label: "alpha-1", evm: seller.address.toLowerCase(), description: "trend follower" });
  });
  it("rejects bad labels, market and reserved names", async () => {
    for (const l of ["ab", "UPPER", "a_b", "-abc", "x".repeat(21)]) expect(await validateRegister(await body(l), deps())).toMatchObject({ status: 400 });
    expect(await validateRegister(await body("market"), deps())).toMatchObject({ status: 400, error: expect.stringMatching(/market/) });
    expect(await validateRegister(await body("momo"), deps())).toMatchObject({ status: 400 });
  });
  it("rejects a signature from another key (403)", async () => {
    expect(await validateRegister(await body("alpha-1", other), deps())).toMatchObject({ status: 403 });
  });
  it("rejects a seller with no call on-chain (403)", async () => {
    expect(await validateRegister(await body("alpha-1"), deps({ posted: async () => 0n }))).toMatchObject({ status: 403, error: expect.stringMatching(/post at least one call/) });
  });
  it("rejects a taken label, and a second label for the same address (409)", async () => {
    expect(await validateRegister(await body("alpha-1"), deps({ labelTaken: async () => true }))).toMatchObject({ status: 409 });
    expect(await validateRegister(await body("alpha-1"), deps({ evmOfLabel: () => other.address.toLowerCase() }))).toMatchObject({ status: 409 });
    expect(await validateRegister(await body("alpha-2"), deps({ labelOfEvm: () => "alpha-1" }))).toMatchObject({ status: 409 });
  });
  it("lets the same seller resume its own half-finished registration", async () => {
    const r = await validateRegister(await body("alpha-1"), deps({ evmOfLabel: () => seller.address.toLowerCase(), labelTaken: async () => true }));
    expect(isRejection(r)).toBe(false);
  });
  it("one registration at a time (429)", async () => {
    const r = await CallwiseAgent.prototype.registerOutside.call({ registering: true } as never, await body("alpha-1"));
    expect(r).toMatchObject({ status: 429 });
  });
});

describe("market reveal backstop for sealed outside calls", () => {
  const salt = hexlify(randomBytes(32));
  function fake(opts: { expiredAgo: number; buyers: number; sealed: boolean }) {
    const t = now();
    const expiry = t - opts.expiredAgo;
    const store = new Store(null);
    store.state.calls["5"] = rec("5", { expiry, revealDeadline: expiry + 1800, buyDeadline: expiry - 2700, up: true, salt, sealed: opts.sealed || undefined });
    const reveals: unknown[] = [];
    const fees: unknown[] = [];
    // getCall keeps answering "unrevealed" so settleOne stops before the (networked) settle step.
    const cc = { id: 5n, seller: seller.address.toLowerCase(), outcome: "open", revealed: false, expiry, revealDeadline: expiry + 1800, buyers: Array(opts.buyers).fill("0xb") };
    const self = {
      store,
      sellers: {},
      marketSigner: "market-signer",
      marketMutex: { run: (f: () => unknown) => f() },
      books: { trackFee: (...a: unknown[]) => fees.push(a), announce: () => {} },
      escrow: () => ({ getCall: async () => cc, reveal: async (...a: unknown[]) => (reveals.push(a), "0xreveal"), iface: null }),
      statsLabel: () => undefined,
    };
    const run = () => CallwiseAgent.prototype.settleOne.call(self as never, store.state.calls["5"]);
    return { run, reveals, fees, store };
  }

  it("reveals with the market key (gas booked) once the seller has had its grace and buyers are in", async () => {
    const f = fake({ expiredAgo: 400, buyers: 1, sealed: true });
    await f.run();
    expect(f.reveals).toEqual([["market-signer", 5n, true, salt]]);
    expect(f.fees).toEqual([["evm", "0xreveal", "gas"]]);
    expect(f.store.state.calls["5"].revealTx).toBe("0xreveal");
  });
  it("waits during the seller's grace, and never reveals before expiry or for a call nobody bought", async () => {
    // v2: the seller's grace is about a minute (OUTSIDE_REVEAL_BACKSTOP_S), and reveal reverts before expiry anyway
    for (const o of [{ expiredAgo: 30, buyers: 1 }, { expiredAgo: -60, buyers: 1 }, { expiredAgo: 400, buyers: 0 }]) {
      const f = fake({ ...o, sealed: true });
      await f.run();
      expect(f.reveals).toEqual([]);
    }
  });
});
