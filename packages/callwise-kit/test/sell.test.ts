// Seller kit: commit + secrets-file flow, sealing (and surviving a market without /seal), reveal timing.
// Fake chain and fetch; the secrets file lives in a temp dir (CALLWISE_SELLER_FILE).
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { AbiCoder, Wallet, hexlify, keccak256, randomBytes, verifyMessage } from "ethers";
import { commitOf } from "../src/chain.ts";
import { createHash } from "node:crypto";
import { hbarToTinybar, loadCalls, loadSellerAccount, postCall, registerMessage, registerSeller, revealCalls, saveCalls, sealCall, sealMessage, sellerFile, settleCalls, type ChainCall, type SellCtx, type SellerEscrow } from "../src/sell.ts";
import type { Round } from "../src/settlePath.ts";

const key = hexlify(randomBytes(32));
const wallet = new Wallet(key);
let file = "";

beforeEach(() => {
  file = join(mkdtempSync(join(tmpdir(), "cw-sell-")), "nested", "seller-calls.json");
});

type Posted = { commit: string; horizon: number; cover: bigint; bond: bigint; maxBuyers: number; value: bigint; fileAtSend: string };

const V2 = "0x28cba10ee0E2F0f521E045dF1a4A4FD147E43941";
const V1 = "0x62d62c85678A7538A1ed234967983c344238538F";
const PH = 1n << 64n;

/** A fake CallEscrow v2: ids from 1000, a feed of `rounds`, and a settle that records what it was given. */
function fakeEscrow(onPost?: (p: Posted) => void) {
  const posted: Posted[] = [];
  const calls = new Map<string, ChainCall>();
  const reveals: unknown[][] = [];
  const settles: [string, bigint, bigint][] = [];
  const feed: { rounds: Round[] } = { rounds: [{ roundId: PH + 1n, updatedAt: 1, answer: 5_000_000n }] };
  let t = 1_000_000;
  const e: SellerEscrow & { posted: Posted[]; calls: Map<string, ChainCall>; reveals: unknown[][]; settles: [string, bigint, bigint][]; feed: { rounds: Round[] } } = {
    address: V2,
    posted, calls, reveals, settles, feed,
    listingFee: async () => 10_000_000n,
    minBond: async () => 60_000_000n,
    nextCallId: async () => 1000n + BigInt(calls.size),
    async postCall(commit, horizon, cover, bond, maxBuyers, value) {
      const p = { commit, horizon, cover, bond, maxBuyers, value, fileAtSend: readFileSync(file, "utf8") };
      posted.push(p);
      onPost?.(p);
      const id = String(1000 + calls.size);
      calls.set(id, { id, seller: wallet.address.toLowerCase(), commit, postedAt: t, expiry: t + horizon, buyDeadline: t + 900, revealDeadline: t + horizon + 1800, revealed: false, up: false, outcome: "open", buyers: 0, bondPerBuyer: bond, coverPerBuyer: cover, startRound: 0n, startPrice: 0n, endRound: 0n, endPrice: 0n });
      return { id, hash: "0x" + "ab".repeat(32) };
    },
    getCall: async (id) => {
      const c = calls.get(id);
      if (!c) throw new Error("getCall: UnknownCall");
      return c;
    },
    async reveal(id, up, salt) {
      reveals.push([id, up, salt]);
      Object.assign(calls.get(id)!, { revealed: true, up });
      return "0xrev";
    },
    async settle(id, startRound, endRound) {
      settles.push([id, startRound, endRound]);
      const c = calls.get(id)!;
      const price = (r: bigint) => feed.rounds.find((x) => x.roundId === r)?.answer ?? 0n;
      const sp = price(startRound);
      const ep = price(endRound);
      Object.assign(c, { startRound, startPrice: sp, endRound, endPrice: ep, outcome: !c.revealed ? "miss" : startRound === 0n || sp === ep ? "void" : ep > sp === c.up ? "hit" : "miss" });
      return "0xset";
    },
    sellerStats: async () => ({ posted: 0n, hits: 0n, misses: 0n, voids: 0n, unrevealed: 0n, earned: 0n, slashed: 0n }),
    owed: async () => 0n,
    latestRound: async () => feed.rounds[feed.rounds.length - 1],
    getRound: async (id) => feed.rounds.find((r) => r.roundId === id) ?? null,
  };
  return { e, setNow: (n: number) => (t = n) };
}

function ctx(escrow: SellerEscrow, fetchImpl: typeof fetch, now = () => 1_000_000): SellCtx {
  return { account: { id: "0.0.123", key, evm: wallet.address }, signer: wallet, escrow, market: "http://market.test", file, fetch: fetchImpl, now, log: () => {} };
}

/** A fake market: /health gives the horizon, /seal records the body and answers `sealStatus`. */
function fakeMarket(sealStatus = 200) {
  const seals: { path: string; body: any }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    if (url.endsWith("/health")) return new Response(JSON.stringify({ horizon: 3600 }));
    if (url.includes("/seal")) {
      seals.push({ path: new URL(url).pathname, body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify(sealStatus === 200 ? { sealed: true, buyable: true } : { error: "not found" }), { status: sealStatus });
    }
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  return { f, seals };
}

describe("seller post flow", () => {
  it("saves the secret (mode 600) before postCall, sends bond*3 + listing fee, then seals with a valid signature", async () => {
    const { e } = fakeEscrow();
    const m = fakeMarket();
    const r = await postCall(ctx(e, m.f), true, "0.6");

    // The secret was on disk when the tx went out.
    const p = e.posted[0];
    const atSend = JSON.parse(p.fileAtSend).calls[0];
    expect(atSend.commit).toBe(p.commit);
    expect(atSend.callId).toBeUndefined();
    // Terms and units: tinybar to the contract; value = 0.6 * 3 + 0.1 = 1.9 HBAR.
    expect(p).toMatchObject({ horizon: 3600, cover: 60_000_000n, bond: 60_000_000n, maxBuyers: 3, value: 190_000_000n });
    // commit = keccak256(abi.encode(seller, up, salt))
    const saved = loadCalls(file)[0];
    expect(saved).toMatchObject({ callId: "1000", up: true, tx: r.tx, sealed: true });
    expect(saved.commit).toBe(keccak256(AbiCoder.defaultAbiCoder().encode(["address", "bool", "bytes32"], [wallet.address, true, saved.salt])));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(file)).mode & 0o777).toBe(0o700);
    // The seal: POST /calls/1000/seal, EIP-191 over the exact message, by the seller's key.
    expect(m.seals).toHaveLength(1);
    const s = m.seals[0];
    expect(s.path).toBe("/calls/1000/seal");
    expect(s.body).toMatchObject({ up: true, salt: saved.salt });
    expect(verifyMessage(`callwise seal 1000 up ${saved.salt}`, s.body.signature)).toBe(wallet.address);
    expect(r).toMatchObject({ callId: "1000", sealed: true, valueHbar: 1.9 });
  });

  it("survives a market without /seal (404): the post stands, and `seal` retries later", async () => {
    const { e } = fakeEscrow();
    const r = await postCall(ctx(e, fakeMarket(404).f), false);
    expect(r.sealed).toBe(false);
    expect(r.sealNote).toMatch(/market not reachable yet; run `npx tsx cli.ts sell seal 1000` later/);
    expect(loadCalls(file)[0]).toMatchObject({ callId: "1000", sealed: false });
    const again = await sealCall(ctx(e, fakeMarket(200).f), "1000");
    expect(again.sealed).toBe(true);
    expect(loadCalls(file)[0].sealed).toBe(true);
  });

  it("survives no market at all (ENS has no endpoint)", async () => {
    const { e } = fakeEscrow();
    const c = { ...ctx(e, fakeMarket().f), market: null, marketError: "no endpoint" };
    const r = await postCall(c, true);
    expect(r).toMatchObject({ callId: "1000", sealed: false });
    expect(r.sealNote).toMatch(/sell seal 1000/);
  });

  it("refuses a bond under the market's floor before touching the chain or the file", async () => {
    const { e } = fakeEscrow();
    await expect(postCall(ctx(e, fakeMarket().f), true, "0.5")).rejects.toThrow(/at least 0.6/);
    expect(e.posted).toHaveLength(0);
    expect(loadCalls(file)).toHaveLength(0);
  });

  it("keeps the secret if postCall fails", async () => {
    const { e } = fakeEscrow(() => {
      throw new Error("postCall: BadValue");
    });
    await expect(postCall(ctx(e, fakeMarket().f), true)).rejects.toThrow(/BadValue/);
    const saved = loadCalls(file);
    expect(saved).toHaveLength(1);
    expect(saved[0].callId).toBeUndefined();
  });
});

describe("reveal", () => {
  it("never reveals before expiry; reveals the saved (up, salt) after", async () => {
    const { e } = fakeEscrow();
    const t = { v: 1_000_000 };
    const c = ctx(e, fakeMarket().f, () => t.v);
    await postCall(c, false);
    expect((await revealCalls(c, "all"))[0]).toMatchObject({ action: "wait" });
    expect(e.reveals).toHaveLength(0);
    t.v = 1_000_000 + 3600 + 5;
    const r = await revealCalls(c, "all");
    expect(r[0]).toMatchObject({ callId: "1000", action: "revealed", tx: "0xrev" });
    expect(e.reveals).toEqual([["1000", false, loadCalls(file)[0].salt]]);
  });
});

describe("v2 terms", () => {
  it("refuses a market horizon under the contract's 30 min floor before touching the chain or the file", async () => {
    const { e } = fakeEscrow();
    const short = (async (url: string) => new Response(JSON.stringify(url.endsWith("/health") ? { horizon: 180 } : {}))) as unknown as typeof fetch;
    await expect(postCall(ctx(e, short), true)).rejects.toThrow(/at least 1800s/);
    expect(e.posted).toHaveLength(0);
    expect(loadCalls(file)).toHaveLength(0);
  });
  it("refuses a bond under the contract's minBond", async () => {
    const { e } = fakeEscrow();
    e.minBond = async () => 100_000_000n;
    await expect(postCall(ctx(e, fakeMarket().f), true, "0.6")).rejects.toThrow(/at least 1 HBAR per buyer \(the contract's minBond\)/);
    expect(e.posted).toHaveLength(0);
  });
});

describe("settle (v2: start = first round after posting, end = round in force at expiry)", () => {
  const T0 = 1_000_000;
  const EXP = T0 + 3600;
  async function posted(up: boolean) {
    const { e } = fakeEscrow();
    const t = { v: T0 };
    const c = ctx(e, fakeMarket().f, () => t.v);
    await postCall(c, up);
    return { e, t, c };
  }
  const round = (n: bigint, updatedAt: number, answer: bigint): Round => ({ roundId: PH + n, updatedAt, answer });

  it("waits for expiry, then for the reveal, then settles with both rounds", async () => {
    const { e, t, c } = await posted(true);
    e.feed.rounds = [round(1n, T0 - 900, 5_000_000n), round(2n, T0 + 120, 5_010_000n), round(3n, EXP - 60, 5_020_000n), round(4n, EXP + 30, 4_000_000n)];
    expect((await settleCalls(c, "all"))[0]).toMatchObject({ action: "wait" });
    t.v = EXP + 60;
    expect((await settleCalls(c, "all"))[0]).toMatchObject({ action: "wait", note: expect.stringMatching(/reveal first/) });
    expect(e.settles).toHaveLength(0);
    await revealCalls(c, "all");
    const r = await settleCalls(c, "all");
    expect(e.settles).toEqual([["1000", PH + 2n, PH + 3n]]); // not the stale round 1, not the post-expiry round 4
    expect(r[0]).toMatchObject({ callId: "1000", action: "settled", tx: "0xset", note: expect.stringMatching(/^HIT \(0.0501 -> 0.0502 USD\)/) });
    expect(loadCalls(file)[0]).toMatchObject({ outcome: "hit", settleTx: "0xset" });
  });

  it("no round during the call: settle(id, 0, endRound) -> VOID", async () => {
    const { e, t, c } = await posted(false);
    e.feed.rounds = [round(1n, T0 - 900, 5_000_000n), round(2n, EXP + 30, 4_000_000n)];
    t.v = EXP + 60;
    await revealCalls(c, "all");
    const r = await settleCalls(c, "1000");
    expect(e.settles).toEqual([["1000", 0n, PH + 1n]]);
    expect(r[0].note).toMatch(/^VOID via settle\(0, end .*no Chainlink round during the call/);
  });

  it("never revealed: only after the reveal deadline, as settle(id, 0, 0) -> MISS", async () => {
    const { e, t, c } = await posted(true);
    t.v = EXP + 1800 + 5;
    const r = await settleCalls(c, "all");
    expect(e.settles).toEqual([["1000", 0n, 0n]]);
    expect(r[0].note).toMatch(/^MISS via settle\(0, 0\)/);
  });

});

/** A fake CallEscrow v1 at V1: same getCall and reveal, settle(id, roundId) / settleAtLatest(id) via settleV1. */
function fakeV1(feed: Round[]) {
  const calls = new Map<string, ChainCall>();
  const reveals: unknown[][] = [];
  const settles: [string, bigint | null][] = [];
  const e: SellerEscrow & { calls: typeof calls; reveals: typeof reveals; settles: typeof settles } = {
    address: V1,
    version: 1,
    calls, reveals, settles,
    listingFee: async () => 10_000_000n,
    minBond: async () => { throw new Error("v1 has no minBond"); },
    nextCallId: async () => { throw new Error("v1 has no nextCallId"); },
    postCall: async () => { throw new Error("never post on v1"); },
    getCall: async (id) => {
      const c = calls.get(id);
      if (!c) throw new Error("getCall: UnknownCall");
      return c;
    },
    async reveal(id, up, salt) {
      reveals.push([id, up, salt]);
      Object.assign(calls.get(id)!, { revealed: true, up });
      return "0xrev1";
    },
    settle: async () => { throw new Error("v2 settle sent to v1"); },
    async settleV1(id, roundId) {
      settles.push([id, roundId]);
      Object.assign(calls.get(id)!, { outcome: calls.get(id)!.revealed ? "hit" : "miss", endRound: roundId ?? 0n, endPrice: feed.find((r) => r.roundId === roundId)?.answer ?? 0n });
      return "0xset1";
    },
    sellerStats: async () => ({ posted: 0n, hits: 0n, misses: 0n, voids: 0n, unrevealed: 0n, earned: 0n, slashed: 0n }),
    owed: async () => 0n,
    latestRound: async () => feed[feed.length - 1],
    getRound: async (id) => feed.find((r) => r.roundId === id) ?? null,
  };
  return e;
}

describe("calls on the retired CallEscrow v1 (after the cut-over to v2)", () => {
  const T0 = 1_000_000;
  const EXP = T0 + 3600;
  const v1Call = (id: string, commit: string): ChainCall => ({ id, seller: wallet.address.toLowerCase(), commit, postedAt: T0, expiry: EXP, buyDeadline: T0 + 900, revealDeadline: EXP + 1800, revealed: false, up: false, outcome: "open", buyers: 1, bondPerBuyer: 60_000_000n, coverPerBuyer: 60_000_000n, startRound: PH + 1n, startPrice: 5_000_000n, endRound: 0n, endPrice: 0n });
  async function setup() {
    const { e } = fakeEscrow();
    const feed = [{ roundId: PH + 1n, updatedAt: T0 - 100, answer: 5_000_000n }, { roundId: PH + 2n, updatedAt: EXP - 50, answer: 5_100_000n }, { roundId: PH + 3n, updatedAt: EXP + 20, answer: 5_200_000n }];
    const v1 = fakeV1(feed);
    const t = { v: T0 };
    const c: SellCtx = { ...ctx(e, fakeMarket().f, () => t.v), escrowFor: (a) => (a.toLowerCase() === V1.toLowerCase() ? v1 : e), v1Address: V1 };
    await postCall(c, true); // #1000 on v2
    const salt = "0x" + "22".repeat(32);
    const commit = commitOf(wallet.address, true, salt);
    saveCalls([...loadCalls(file), { callId: "12", up: true, salt, commit, seller: wallet.address, contract: V1, bondTinybar: "60000000", at: 1, sealed: true }], file);
    v1.calls.set("12", v1Call("12", commit));
    v1.calls.set("13", v1Call("13", "0x" + "44".repeat(32))); // a v1 call that is not in the local file
    return { e, v1, t, c };
  }

  it("reveal sends each call to its own contract: the v1 call to v1, the v2 call to v2", async () => {
    const { e, v1, t, c } = await setup();
    t.v = EXP + 5;
    const r = await revealCalls(c, "all");
    expect(r.map((x) => [x.callId, x.action])).toEqual([["1000", "revealed"], ["12", "revealed"]]);
    expect(v1.reveals).toEqual([["12", true, "0x" + "22".repeat(32)]]);
    expect(e.reveals.map((x) => x[0])).toEqual(["1000"]);
    expect(r[1].note).toMatch(/v1/);
  });

  it("settle uses the v1 path on v1 (first round at/after expiry), by file entry or by id", async () => {
    const { e, v1, t, c } = await setup();
    t.v = EXP + 5;
    await revealCalls(c, "12");
    t.v = EXP + 60;
    const r = await settleCalls(c, "12");
    expect(v1.settles).toEqual([["12", PH + 3n]]); // round 3 is the first at/after expiry, round 2 is before it
    expect(r[0]).toMatchObject({ callId: "12", action: "settled", tx: "0xset1", note: expect.stringMatching(/^HIT \(0\.05 -> 0\.052 USD\) via v1 settle\(round/) });
    expect(loadCalls(file).find((x) => x.callId === "12")).toMatchObject({ outcome: "hit", settleTx: "0xset1" });
    // an id below 1000 that is not in the file is routed to v1 by its id; past its reveal deadline it settles as a MISS
    t.v = EXP + 1800 + 5;
    expect((await settleCalls(c, "13"))[0]).toMatchObject({ action: "settled", note: expect.stringMatching(/settleAtLatest: never revealed/) });
    expect(v1.settles[1]).toEqual(["13", null]);
    expect(e.settles).toEqual([]); // nothing went to v2
  });

  it("`settle all` and `status` include v1 calls; a v1 call is never sent to the market to seal", async () => {
    const { e, v1, t, c } = await setup();
    t.v = EXP + 5;
    await revealCalls(c, "all");
    t.v = EXP + 60;
    e.feed.rounds = [{ roundId: PH + 1n, updatedAt: T0 - 100, answer: 5_000_000n }, { roundId: PH + 2n, updatedAt: T0 + 100, answer: 5_100_000n }, { roundId: PH + 3n, updatedAt: EXP + 20, answer: 5_200_000n }];
    const r = await settleCalls(c, "all");
    expect(r.map((x) => [x.callId, x.action])).toEqual([["1000", "settled"], ["12", "settled"]]);
    expect(v1.settles.map((s) => s[0])).toEqual(["12"]);
    expect(e.settles.map((s) => s[0])).toEqual(["1000"]);
    expect((await sealCall(c, "12")).note).toMatch(/retired contract/);
  });
});

describe("seller secrets follow CALLWISE_HOME", () => {
  it("sellerFile(): CALLWISE_SELLER_FILE, else CALLWISE_HOME/seller-calls.json, else ~/.callwise", () => {
    const before = { home: process.env.CALLWISE_HOME, file: process.env.CALLWISE_SELLER_FILE };
    try {
      delete process.env.CALLWISE_SELLER_FILE;
      delete process.env.CALLWISE_HOME;
      expect(sellerFile()).toBe(join(process.env.HOME!, ".callwise", "seller-calls.json"));
      process.env.CALLWISE_HOME = "/tmp/cw-home-test";
      expect(sellerFile()).toBe("/tmp/cw-home-test/seller-calls.json");
      process.env.CALLWISE_SELLER_FILE = "/tmp/elsewhere.json";
      expect(sellerFile()).toBe("/tmp/elsewhere.json");
    } finally {
      for (const [k, v] of [["CALLWISE_HOME", before.home], ["CALLWISE_SELLER_FILE", before.file]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

describe("post checks the balance first", () => {
  it("a wallet short of bond x 3 + listing fee + gas is refused before anything is saved or sent", async () => {
    const { e } = fakeEscrow();
    const c: SellCtx = { ...ctx(e, fakeMarket().f), balanceHbar: async () => 1.5 };
    await expect(postCall(c, true)).rejects.toThrow(/^wallet has 1\.5 HBAR; posting .* needs about 2\.4\. Fund 0\.0\.123 and retry/);
    expect(e.posted).toHaveLength(0);
    expect(loadCalls(file)).toHaveLength(0);
    const ok: SellCtx = { ...ctx(e, fakeMarket().f), balanceHbar: async () => 2.4 };
    await expect(postCall(ok, true)).resolves.toMatchObject({ callId: "1000" });
    const unknown: SellCtx = { ...ctx(e, fakeMarket().f), balanceHbar: async () => null }; // mirror down: not blocked
    await expect(postCall(unknown, false)).resolves.toMatchObject({ callId: "1001" });
  });
});

describe("units, commit and key", () => {
  it("hbar -> tinybar without float error, refuses sub-tinybar", () => {
    expect(hbarToTinybar("0.6")).toBe(60_000_000n);
    expect(hbarToTinybar(1.25)).toBe(125_000_000n);
    expect(() => hbarToTinybar("0.000000001")).toThrow(/sub-tinybar/);
  });
  it("commitOf matches the contract's abi.encode layout; sealMessage is the agreed text", () => {
    const salt = "0x" + "11".repeat(32);
    expect(commitOf(wallet.address, true, salt)).toBe(keccak256(AbiCoder.defaultAbiCoder().encode(["address", "bool", "bytes32"], [wallet.address, true, salt])));
    expect(sealMessage("12", false, salt)).toBe(`callwise seal 12 down ${salt}`);
  });
  it("loads the seller from HEDERA_ACCOUNT_ID / HEDERA_PRIVATE_KEY and derives its EVM address", async () => {
    const a = await loadSellerAccount({ HEDERA_ACCOUNT_ID: "0.0.42", HEDERA_PRIVATE_KEY: key } as NodeJS.ProcessEnv);
    expect(a).toMatchObject({ id: "0.0.42", evm: wallet.address });
  });
  it("defaults the secrets file to ~/.callwise/seller-calls.json", () => {
    const prev = process.env.CALLWISE_SELLER_FILE;
    delete process.env.CALLWISE_SELLER_FILE;
    const home = process.env.HOME;
    process.env.HOME = "/tmp/fakehome";
    try {
      expect(sellerFile()).toBe("/tmp/fakehome/.callwise/seller-calls.json");
    } finally {
      // restore even when the expectation fails, so later tests never inherit a fake (or real) HOME
      if (home === undefined) delete process.env.HOME;
      else process.env.HOME = home;
      if (prev !== undefined) process.env.CALLWISE_SELLER_FILE = prev;
    }
  });
});

describe("register signs the pitch", () => {
  it("signs `callwise register <label> <evm> <sha256(description|url)>` and sends the same strings", async () => {
    const sent: any[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/sellers/register")) {
        sent.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ label: "alpha-1", name: "alpha-1.root.eth", status: "done", txs: {} }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    const { e } = fakeEscrow();
    await registerSeller(ctx(e, f), "alpha-1", "trend follower", "https://me.example");
    const b = sent[0];
    const h = createHash("sha256").update("trend follower|https://me.example").digest("hex");
    expect(registerMessage("alpha-1", b.evm, b.description, b.url)).toBe(`callwise register alpha-1 ${b.evm} ${h}`);
    expect(verifyMessage(`callwise register alpha-1 ${b.evm} ${h}`, b.signature)).toBe(wallet.address);
    // no url: hashed as "" and not sent
    expect(registerMessage("a", "0x1", "d")).toBe(`callwise register a 0x1 ${createHash("sha256").update("d|").digest("hex")}`);
  });
  it("uses the same message format as the market (source check; importing the market would load its .env)", () => {
    const market = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "apps", "callwise-market", "src", "outside.ts");
    if (!existsSync(market)) return; // kit installed outside the monorepo
    const src = readFileSync(market, "utf8");
    expect(src).toContain("`callwise register ${label} ${evm} ${pitchHash(description, url)}`");
    expect(src).toContain('createHash("sha256").update(`${description}|${url ?? ""}`, "utf8").digest("hex")');
  });
});

describe("settle path", () => {
  it("the kit's copy of settlePath.ts matches the market's", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const market = join(here, "..", "..", "..", "apps", "callwise-market", "src", "settlePath.ts");
    if (!existsSync(market)) return; // kit installed outside the monorepo
    const kit = readFileSync(join(here, "..", "src", "settlePath.ts"), "utf8").split("\n").slice(2).join("\n");
    expect(kit).toBe(readFileSync(market, "utf8"));
  });
});

describe("settle path v1", () => {
  it("the kit's copy of settlePathV1.ts matches the market's", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const market = join(here, "..", "..", "..", "apps", "callwise-market", "src", "settlePathV1.ts");
    if (!existsSync(market)) return; // kit installed outside the monorepo
    const kit = readFileSync(join(here, "..", "src", "settlePathV1.ts"), "utf8").split("\n").slice(2).join("\n");
    expect(kit).toBe(readFileSync(market, "utf8"));
  });
});

describe("buyer side ignores calls the market can't sell", async () => {
  const { rankCalls } = await import("../src/market.ts");
  it("rankCalls drops buyable:false (an unsealed outside call)", () => {
    const base = { seller: "x", sellerEvm: "0x", sellerEns: null, status: "open" as const, expiry: 5000, buyDeadline: 2000, priceHbar: 1, coverHbar: 0.6, bondHbar: 0.6, buyers: 0, maxBuyers: 3 };
    const r = rankCalls([{ ...base, id: "1", buyable: false }, { ...base, id: "2", buyable: true }, { ...base, id: "3" }], [], 0.5, 1000);
    expect(r.map((q) => q.callId).sort()).toEqual(["2", "3"]);
  });
});
