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
import { hbarToTinybar, loadCalls, loadSellerAccount, postCall, registerMessage, registerSeller, revealCalls, sealCall, sealMessage, sellerFile, type ChainCall, type SellCtx, type SellerEscrow } from "../src/sell.ts";

const key = hexlify(randomBytes(32));
const wallet = new Wallet(key);
let file = "";

beforeEach(() => {
  file = join(mkdtempSync(join(tmpdir(), "cw-sell-")), "nested", "seller-calls.json");
});

type Posted = { commit: string; horizon: number; cover: bigint; bond: bigint; maxBuyers: number; value: bigint; fileAtSend: string };

function fakeEscrow(onPost?: (p: Posted) => void) {
  const posted: Posted[] = [];
  const calls = new Map<string, ChainCall>();
  const reveals: unknown[][] = [];
  let t = 1_000_000;
  const e: SellerEscrow & { posted: Posted[]; calls: Map<string, ChainCall>; reveals: unknown[][] } = {
    address: "0x62d62c85678A7538A1ed234967983c344238538F",
    posted, calls, reveals,
    listingFee: async () => 10_000_000n,
    callCount: async () => BigInt(calls.size),
    async postCall(commit, horizon, cover, bond, maxBuyers, value) {
      const p = { commit, horizon, cover, bond, maxBuyers, value, fileAtSend: readFileSync(file, "utf8") };
      posted.push(p);
      onPost?.(p);
      const id = String(calls.size);
      calls.set(id, { id, seller: wallet.address.toLowerCase(), commit, expiry: t + horizon, buyDeadline: t + 900, revealDeadline: t + horizon + 1800, revealed: false, up: false, outcome: "open", buyers: 0, bondPerBuyer: bond, coverPerBuyer: cover, startPrice: 1n, endPrice: 0n });
      return { id, hash: "0x" + "ab".repeat(32) };
    },
    getCall: async (id) => calls.get(id)!,
    async reveal(id, up, salt) {
      reveals.push([id, up, salt]);
      return "0xrev";
    },
    settle: async () => "0xset",
    settleAtLatest: async () => "0xset",
    sellerStats: async () => ({ posted: 0n, hits: 0n, misses: 0n, voids: 0n, unrevealed: 0n, earned: 0n, slashed: 0n }),
    owed: async () => 0n,
    latestRound: async () => ({ roundId: 1n, updatedAt: t }),
    getRound: async () => null,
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
    expect(saved).toMatchObject({ callId: "0", up: true, tx: r.tx, sealed: true });
    expect(saved.commit).toBe(keccak256(AbiCoder.defaultAbiCoder().encode(["address", "bool", "bytes32"], [wallet.address, true, saved.salt])));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(file)).mode & 0o777).toBe(0o700);
    // The seal: POST /calls/0/seal, EIP-191 over the exact message, by the seller's key.
    expect(m.seals).toHaveLength(1);
    const s = m.seals[0];
    expect(s.path).toBe("/calls/0/seal");
    expect(s.body).toMatchObject({ up: true, salt: saved.salt });
    expect(verifyMessage(`callwise seal 0 up ${saved.salt}`, s.body.signature)).toBe(wallet.address);
    expect(r).toMatchObject({ callId: "0", sealed: true, valueHbar: 1.9 });
  });

  it("survives a market without /seal (404): the post stands, and `seal` retries later", async () => {
    const { e } = fakeEscrow();
    const r = await postCall(ctx(e, fakeMarket(404).f), false);
    expect(r.sealed).toBe(false);
    expect(r.sealNote).toMatch(/market not reachable yet; run `sell seal 0` later/);
    expect(loadCalls(file)[0]).toMatchObject({ callId: "0", sealed: false });
    const again = await sealCall(ctx(e, fakeMarket(200).f), "0");
    expect(again.sealed).toBe(true);
    expect(loadCalls(file)[0].sealed).toBe(true);
  });

  it("survives no market at all (ENS has no endpoint)", async () => {
    const { e } = fakeEscrow();
    const c = { ...ctx(e, fakeMarket().f), market: null, marketError: "no endpoint" };
    const r = await postCall(c, true);
    expect(r).toMatchObject({ callId: "0", sealed: false });
    expect(r.sealNote).toMatch(/sell seal 0/);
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
    expect(r[0]).toMatchObject({ callId: "0", action: "revealed", tx: "0xrev" });
    expect(e.reveals).toEqual([["0", false, loadCalls(file)[0].salt]]);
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

describe("buyer side ignores calls the market can't sell", async () => {
  const { rankCalls } = await import("../src/market.ts");
  it("rankCalls drops buyable:false (an unsealed outside call)", () => {
    const base = { seller: "x", sellerEvm: "0x", sellerEns: null, status: "open" as const, expiry: 5000, buyDeadline: 2000, priceHbar: 1, coverHbar: 0.6, bondHbar: 0.6, buyers: 0, maxBuyers: 3 };
    const r = rankCalls([{ ...base, id: "1", buyable: false }, { ...base, id: "2", buyable: true }, { ...base, id: "3" }], [], 0.5, 1000);
    expect(r.map((q) => q.callId).sort()).toEqual(["2", "3"]);
  });
});
