// Spend cap (atomic lock + reservations), the seller's post_call under the cap, and the x402 payment guard.
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { x402Client } from "@x402/fetch";
import { Wallet, hexlify, randomBytes } from "ethers";
import { BuyError, guardClient, requirementProblem } from "../src/buy.ts";
import { cappedPayment, postCallCapped, purchase } from "../src/purchase.ts";
import { confirmSpend, kitPath, releaseSpend, reserveSpend, spentLast24h, withSpendLock } from "../src/store.ts";
import type { PostResult, SellCtx } from "../src/sell.ts";

const here = dirname(fileURLToPath(import.meta.url));
let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "cw-spend-"));
  process.env.CALLWISE_HOME = home;
  delete process.env.CALLWISE_MAX_SPEND;
});
afterEach(() => {
  delete process.env.CALLWISE_HOME;
  rmSync(home, { recursive: true, force: true });
});

describe("spend lock and reservations", () => {
  it("reserve counts toward the cap, confirm keeps it, release frees it", () => {
    const a = reserveSpend(2, "1", { cap: 3 });
    expect(spentLast24h().hbar).toBe(2);
    expect(() => reserveSpend(2, "2", { cap: 3 })).toThrow(/spend cap reached/);
    confirmSpend(a, { hbar: 1, tx: "0.0.9@1.1" });
    expect(spentLast24h().entries[0]).toMatchObject({ status: "spent", hbar: 1, tx: "0.0.9@1.1" });
    const b = reserveSpend(2, "2", { cap: 3 });
    releaseSpend(b);
    expect(spentLast24h().hbar).toBe(1);
    expect(existsSync(kitPath("spend.lock"))).toBe(false); // released after every operation
  });

  it("the lock is exclusive (O_EXCL), a stale lock is broken, a live one makes callers wait then fail", () => {
    writeFileSync(kitPath("spend.lock"), "99999 0\n");
    expect(() => withSpendLock(() => 1, { waitMs: 100 })).toThrow(/held by another Callwise process/);
    const old = new Date(Date.now() - 60_000);
    utimesSync(kitPath("spend.lock"), old, old);
    expect(withSpendLock(() => 42)).toBe(42); // stale (> 30 s): broken
    expect(existsSync(kitPath("spend.lock"))).toBe(false);
    // re-entrant use is a bug: the inner call can't get the lock
    expect(() => withSpendLock(() => withSpendLock(() => 1, { waitMs: 50 }))).toThrow(/held/);
  });

  it("six processes racing for a 3 HBAR cap: exactly three reservations land", async () => {
    const tsx = join(here, "..", "node_modules", ".bin", "tsx");
    const run = () => promisify(execFile)(tsx, [join(here, "fixtures", "reserve.ts"), "3"], { env: { ...process.env, CALLWISE_HOME: home } }).then((r) => r.stdout.trim());
    const out = await Promise.all(Array.from({ length: 6 }, run));
    expect(out.filter((o) => o === "ok")).toHaveLength(3);
    expect(out.filter((o) => o === "capped")).toHaveLength(3);
    expect(spentLast24h().entries).toHaveLength(3);
  }, 60_000);
});

describe("cappedPayment: when a reservation is released", () => {
  const done = (r: { tx: string }) => ({ hbar: 1, tx: r.tx, callId: "7" });
  it("failure before anything was signed: released", async () => {
    await expect(cappedPayment("7", 1, async () => { throw new Error("402 fetch failed"); }, done, async () => false)).rejects.toThrow(/402/);
    expect(spentLast24h().hbar).toBe(0);
  });
  it("error after signing: recorded as spent", async () => {
    const pay = async (signed: (a: bigint) => void) => {
      signed(100_000_000n);
      throw new BuyError("market 502", false, "0.0.9@1.1");
    };
    await expect(cappedPayment("7", 1, pay, done, async () => false)).rejects.toThrow(/502/);
    expect(spentLast24h().entries[0]).toMatchObject({ status: "spent", hbar: 1, tx: "0.0.9@1.1" });
  });
  it("released only on a refund proven on-chain", async () => {
    const pay = async (signed: (a: bigint) => void) => {
      signed(100_000_000n);
      throw new BuyError("cover failed, refunded", false, "0.0.9@1.1", "0.0.11720116@2.2");
    };
    const prove = vi.fn(async (e: unknown, paid: bigint) => (e as BuyError).refundTx === "0.0.11720116@2.2" && paid === 100_000_000n);
    await expect(cappedPayment("7", 1, pay, done, prove)).rejects.toThrow();
    expect(prove).toHaveBeenCalled();
    expect(spentLast24h().hbar).toBe(0);
    // the same claim, not proven (mirror says no, or errors): stays spent
    await expect(cappedPayment("8", 1, pay, done, async () => { throw new Error("mirror down"); })).rejects.toThrow();
    expect(spentLast24h().hbar).toBe(1);
  });
  it("a second buy is refused while the first is still paying (the reservation holds the slot)", async () => {
    process.env.CALLWISE_MAX_SPEND = "1";
    let finish!: () => void;
    const slow = cappedPayment("1", 1, (signed) => new Promise<{ tx: string }>((ok) => { signed(1n); finish = () => ok({ tx: "t1" }); }), done, async () => false);
    await expect(cappedPayment("2", 1, async () => ({ tx: "t2" }), done, async () => false)).rejects.toThrow(/spend cap reached/);
    finish();
    await slow;
    expect(spentLast24h().entries.map((e) => [e.status, e.tx])).toEqual([["spent", "t1"]]);
  });
});

describe("purchase() under the cap", () => {
  const acct = { id: "0.0.9", key: "0x" + "a".repeat(64), evm: "0x" + "9".repeat(40), source: "env" as const };
  const m = { api: "http://market.test", source: "env" as const, ens: null } as never;
  it("refuses over the cap before calling the market", async () => {
    process.env.CALLWISE_MAX_SPEND = "0.5";
    const buy = vi.fn();
    await expect(purchase(m, "1", { account: acct, trustApi: true, deps: { buyCall: buy as never } })).rejects.toThrow(/spend cap reached/);
    expect(buy).not.toHaveBeenCalled();
  });
  it("a signed buy that the market refunds (proven) frees the cap; an unproven one doesn't", async () => {
    const failing = (refundTx?: string) => (async (_m: unknown, _c: string, _cr: unknown, _l: unknown, o: { onSigned?: (a: bigint) => void }) => {
      o.onSigned?.(100_000_000n);
      throw new BuyError("cover failed", false, "0.0.9@1.1", refundTx);
    }) as never;
    await expect(purchase(m, "1", { account: acct, trustApi: true, deps: { buyCall: failing("r@1.1"), refundProven: async () => true } })).rejects.toThrow();
    expect(spentLast24h().hbar).toBe(0);
    await expect(purchase(m, "1", { account: acct, trustApi: true, deps: { buyCall: failing("r@1.1"), refundProven: async () => false } })).rejects.toThrow();
    await expect(purchase(m, "2", { account: acct, trustApi: true, deps: { buyCall: failing(undefined), refundProven: async () => true } })).rejects.toThrow();
    expect(spentLast24h().hbar).toBe(2);
  });
});

describe("post_call counts against the cap", () => {
  const w = new Wallet(hexlify(randomBytes(32)));
  const file = () => join(home, "seller-calls.json");
  const ctx = () => ({ account: { id: "0.0.5", key: w.privateKey, evm: w.address }, signer: w, escrow: { listingFee: async () => 10_000_000n }, file: file(), log: () => {} }) as unknown as SellCtx;
  const posted: PostResult = { callId: "4", up: true, commit: "0x", tx: "0xabc", link: "", bondHbar: 0.6, valueHbar: 1.9, sealed: true, sealNote: "" };
  it("reserves bond x 3 + listing fee, then records it", async () => {
    const r = await postCallCapped(ctx(), true, "0.6", async () => posted);
    expect(r.spendHbar).toBe(1.9);
    expect(spentLast24h().entries).toMatchObject([{ status: "spent", hbar: 1.9, tx: "0xabc" }]);
  });
  it("refuses over the cap before posting", async () => {
    process.env.CALLWISE_MAX_SPEND = "1.5";
    const post = vi.fn(async () => posted);
    await expect(postCallCapped(ctx(), true, "0.6", post)).rejects.toThrow(/spend cap reached/);
    expect(post).not.toHaveBeenCalled();
  });
  it("released if the post failed before the secret was saved; kept once it may have been sent", async () => {
    await expect(postCallCapped(ctx(), true, "0.6", async () => { throw new Error("bond too small"); })).rejects.toThrow();
    expect(spentLast24h().hbar).toBe(0);
    await expect(postCallCapped(ctx(), true, "0.6", async () => {
      writeFileSync(file(), JSON.stringify({ v: 1, calls: [{ up: true, salt: "0x", commit: "0x", seller: w.address, contract: "0x", bondTinybar: "60000000", at: 1 }] }));
      throw new Error("postCall: timeout");
    })).rejects.toThrow();
    expect(spentLast24h().hbar).toBe(1.9);
  });
});

describe("payment guard on the requirements actually signed (fix 6)", () => {
  const PAYTO = "0.0.11720116";
  const m = { api: "x", source: "ens" as const, ens: { payTo: PAYTO } } as never;
  const quoted = { payTo: PAYTO, amountTinybar: 100_000_000n };
  const req = (over: Record<string, unknown> = {}) => ({ scheme: "exact", network: "hedera:testnet", asset: "0.0.0", amount: "100000000", payTo: PAYTO, maxTimeoutSeconds: 60, extra: {}, ...over });
  function client(onSigned = vi.fn()) {
    const sign = vi.fn(async () => ({ x402Version: 2, payload: { transaction: "signed" } }));
    const c = x402Client.fromConfig({ schemes: [{ network: "hedera:testnet", client: { scheme: "exact", createPaymentPayload: sign } as never }], spendControls: false });
    guardClient(c, m, quoted, { onSigned });
    return { c, sign, onSigned };
  }
  const pr = (accepts: unknown[]) => ({ x402Version: 2, accepts, resource: { url: "http://market.test/calls/1/buy", description: "", mimeType: "application/json" } }) as never;

  it("signs the market's own terms and reports the signed amount", async () => {
    const { c, sign, onSigned } = client();
    await c.createPaymentPayload(pr([req()]));
    expect(sign).toHaveBeenCalledOnce();
    expect(onSigned).toHaveBeenCalledWith(100_000_000n);
  });
  it("a 402 that swaps payTo at payment time (after a clean quote) is never signed", async () => {
    const { c, sign, onSigned } = client();
    await expect(c.createPaymentPayload(pr([req({ payTo: "0.0.666" })]))).rejects.toThrow();
    expect(sign).not.toHaveBeenCalled();
    expect(onSigned).not.toHaveBeenCalled();
  });
  it("the policy picks the conforming requirement out of several", async () => {
    const { c, sign } = client();
    await c.createPaymentPayload(pr([req({ payTo: "0.0.666" }), req({ amount: "900000000" }), req()]));
    expect((sign.mock.calls[0] as unknown[])[1]).toMatchObject({ payTo: PAYTO, amount: "100000000" });
  });
  it("requirementProblem: payTo vs ENS and quote, amount vs quote and cap, asset, network", () => {
    expect(requirementProblem(req(), m, quoted)).toBeNull();
    expect(requirementProblem(req({ payTo: "0.0.1" }), m, quoted)).toMatch(/callwise.payTo/);
    expect(requirementProblem(req({ payTo: "0.0.1" }), { api: "x", source: "env", ens: null } as never, quoted)).toMatch(/quoted/);
    expect(requirementProblem(req({ amount: "50000000" }), m, quoted)).toBeNull();
    expect(requirementProblem(req({ amount: "100000001" }), m, { ...quoted, amountTinybar: 200_000_000n })).toMatch(/cap/);
    expect(requirementProblem(req({ amount: "90000000" }), m, { ...quoted, amountTinybar: 80_000_000n })).toMatch(/quoted/);
    expect(requirementProblem(req({ asset: "0.0.5449" }), m, quoted)).toMatch(/HBAR/);
    expect(requirementProblem(req({ network: "hedera:mainnet" }), m, quoted)).toMatch(/network/);
    expect(requirementProblem(req({ amount: "1.5" }), m, quoted)).toMatch(/integer/);
  });
});
