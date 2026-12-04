import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AbiCoder, hexlify, randomBytes } from "ethers";
import { TOPIC, commitOf, escrowIface, topicAddr, topicUint, type Chain, type Log, type OnchainCall } from "../src/chain.ts";
import { checkCommit, verifyCall, allPassed } from "../src/verify.ts";
import { assertUnderCap, findReceipt, kitPath, loadReceipts, recordSpend, saveReceipt, spentLast24h, type Receipt } from "../src/store.ts";
import { loadAccount, newWallet, readWallet, walletPath } from "../src/wallet.ts";

const SELLER = "0x" + "11".repeat(20);
const ME = "0x" + "22".repeat(20);
const SALT = "0x" + "ab".repeat(32);
const COVER = 60_000_000n;
const BOND = 60_000_000n;

function fakeCall(over: Partial<OnchainCall> = {}): OnchainCall {
  const now = Math.floor(Date.now() / 1000);
  return {
    id: "7", seller: SELLER, commit: commitOf(SELLER, true, SALT).toLowerCase(), postedAt: now - 300, buyDeadline: now + 600, expiry: now + 3300, revealDeadline: now + 5100,
    horizon: 3600, maxBuyers: 3, revealed: false, up: false, outcome: "OPEN", coverPerBuyer: COVER, bondPerBuyer: BOND,
    startRound: (1n << 64n) + 5n, startPrice: 5_000_000n, endRound: 0n, endPrice: 0n, buyers: [ME], ...over,
  };
}

const ev = (name: string, args: unknown[], txHash = "0x" + "aa".repeat(32), timestamp = "1.0"): Log => {
  const e = escrowIface.encodeEventLog(name, args);
  return { topics: e.topics.map((t) => t.toLowerCase()), data: e.data, txHash, timestamp };
};

function mockChain(call: OnchainCall, logs: Log[] = []): Chain {
  return {
    contract: { address: "0x" + "33".repeat(20), contractId: "0.0.1" },
    getCall: async () => call,
    isBuyer: async (_id, evm) => call.buyers.includes(evm.toLowerCase()),
    receiptLogs: async (h) => logs.filter((l) => l.txHash === h),
    logs: async ({ topic0, topic1, topic2 }) => logs.filter((l) => l.topics[0] === topic0 && (!topic1 || l.topics[1] === topic1) && (!topic2 || l.topics[2] === topic2)),
    logsAt: async (ts) => logs.filter((l) => l.timestamp === ts),
  };
}

const byId = (r: Awaited<ReturnType<typeof verifyCall>>, id: string) => r.checks.find((c) => c.id === id);

describe("commit check", () => {
  it("passes when (seller, up, salt) hashes to the on-chain commit", () => {
    expect(checkCommit(fakeCall(), { up: true, salt: SALT }).ok).toBe(true);
    // same encoding as the contract: abi.encode(address, bool, bytes32)
    expect(commitOf(SELLER, true, SALT)).toMatch(/^0x[0-9a-f]{64}$/);
    expect(AbiCoder.defaultAbiCoder().encode(["address", "bool", "bytes32"], [SELLER, true, SALT]).length).toBe(2 + 64 * 3);
  });
  it("fails on the wrong direction or salt, and is unknown without a salt", () => {
    expect(checkCommit(fakeCall(), { up: false, salt: SALT }).ok).toBe(false);
    expect(checkCommit(fakeCall(), { up: true, salt: hexlify(randomBytes(32)) }).ok).toBe(false);
    expect(checkCommit(fakeCall(), { up: true, salt: null }).ok).toBeNull();
    expect(checkCommit(fakeCall(), { up: true, salt: "0x12" }).ok).toBe(false);
  });
  it("verifyCall: commit, buyer and cover all pass for an honest buy", async () => {
    const cover = ev("Covered", [7n, ME, COVER], "0x" + "cc".repeat(32));
    const r = await verifyCall("7", { chain: mockChain(fakeCall(), [cover]), you: ME, sold: { up: true, salt: SALT, sellerEvm: SELLER }, coverTx: cover.txHash });
    expect(byId(r, "commit")?.ok).toBe(true);
    expect(byId(r, "buyer")?.ok).toBe(true);
    expect(byId(r, "cover")?.ok).toBe(true);
    expect(allPassed(r)).toBe(true);
  });
  it("verifyCall: flags a swapped direction, a missing buyer and a short cover", async () => {
    const cover = ev("Covered", [7n, ME, COVER - 1n]);
    const r = await verifyCall("7", { chain: mockChain(fakeCall({ buyers: [] }), [cover]), you: ME, sold: { up: false, salt: SALT } });
    expect(byId(r, "commit")?.ok).toBe(false);
    expect(byId(r, "buyer")?.ok).toBe(false);
    expect(byId(r, "cover")?.ok).toBe(false);
    expect(allPassed(r)).toBe(false);
  });
  it("after a MISS: finds the settlement and the payout to you", async () => {
    const call = fakeCall({ revealed: true, up: true, outcome: "MISS", endRound: (1n << 64n) + 9n, endPrice: 4_900_000n, expiry: 1000, postedAt: 0, buyDeadline: 900 });
    const settleTx = "0x" + "dd".repeat(32);
    const logs = [ev("Covered", [7n, ME, COVER]), ev("Settled", [7n, 2, call.endRound, call.endPrice], settleTx, "2.5"), ev("Paid", [ME, COVER + BOND], settleTx, "2.5")];
    const r = await verifyCall("7", { chain: mockChain(call, logs), you: ME, sold: { up: true, salt: SALT } });
    expect(byId(r, "reveal")?.ok).toBe(true);
    expect(byId(r, "payout")?.ok).toBe(true);
    expect(r.payout).toMatchObject({ expectedHbar: 1.2, paidHbar: 1.2 });
    expect(r.end?.round).toBe(call.endRound.toString());
    expect(r.links.settle).toContain("2.5");
    expect(topicUint(7n)).toBe(logs[1].topics[1]);
    expect(topicAddr(ME)).toBe(logs[2].topics[1]);
    expect(TOPIC.Paid).toBe(logs[2].topics[0]);
  });
});

describe("local state (temp HOME)", () => {
  let home: string;
  const saved = { ...process.env };
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "cw-kit-"));
    process.env.HOME = home;
    delete process.env.CALLWISE_HOME;
    delete process.env.HEDERA_ACCOUNT_ID;
    delete process.env.HEDERA_PRIVATE_KEY;
    delete process.env.CALLWISE_MAX_SPEND;
  });
  afterEach(() => {
    for (const k of ["HOME", "CALLWISE_HOME", "HEDERA_ACCOUNT_ID", "HEDERA_PRIVATE_KEY", "CALLWISE_MAX_SPEND"]) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    rmSync(home, { recursive: true, force: true });
  });

  const receipt = (callId: string, up = true): Receipt => ({
    v: 1, callId, network: "hedera:testnet", contract: { address: "0x" + "33".repeat(20), contractId: "0.0.1" }, buyerAccount: "0.0.9", buyerEvm: ME, seller: "momo",
    sellerEvm: SELLER, up, salt: SALT, commit: commitOf(SELLER, up, SALT), expiry: 1, priceHbar: 1, coverHbar: 0.6, bondHbar: 0.6, paymentTx: "0.0.9@1.2", coverTx: null, market: "x", boughtAt: "now",
  });

  it("receipts round-trip, upsert per call, mode 600, and re-verify", async () => {
    saveReceipt(receipt("7"));
    saveReceipt(receipt("8"));
    saveReceipt(receipt("7")); // same call + buyer: replaced, not duplicated
    expect(kitPath("receipts.json").startsWith(home)).toBe(true);
    expect(statSync(kitPath("receipts.json")).mode & 0o777).toBe(0o600);
    expect(statSync(join(home, ".callwise")).mode & 0o777).toBe(0o700);
    expect(loadReceipts().map((r) => r.callId)).toEqual(["8", "7"]);
    const rc = findReceipt("7")!;
    const r = await verifyCall("7", { chain: mockChain(fakeCall(), [ev("Covered", [7n, ME, COVER])]), receipt: rc });
    expect(r.you).toBe(ME);
    expect(byId(r, "commit")?.ok).toBe(true);
    expect(findReceipt("99")).toBeNull();
  });

  it("spend cap: counts the rolling 24 h and refuses over the cap", () => {
    const now = Date.now();
    recordSpend({ at: now - 25 * 3600_000, hbar: 1, callId: "old" }, now - 25 * 3600_000);
    expect(spentLast24h(now).hbar).toBe(0); // older than 24 h
    for (let i = 0; i < 4; i++) recordSpend({ at: now - i * 1000, hbar: 1, callId: String(i) }, now);
    expect(spentLast24h(now).hbar).toBe(4);
    expect(() => assertUnderCap(1, now)).not.toThrow(); // 4 + 1 = 5 = default cap
    recordSpend({ at: now, hbar: 1, callId: "5" }, now);
    expect(() => assertUnderCap(1, now)).toThrow(/spend cap reached.*CALLWISE_MAX_SPEND/);
    process.env.CALLWISE_MAX_SPEND = "10";
    expect(() => assertUnderCap(1, now)).not.toThrow();
    expect(spentLast24h(now + 24 * 3600_000).hbar).toBe(0); // all rolled off a day later
    expect(statSync(kitPath("spend.json")).mode & 0o777).toBe(0o600);
  });

  it("wallet: mode 600, never overwritten, key not in the returned value", () => {
    const w = newWallet();
    expect(w.path).toBe(walletPath());
    expect(w.path.startsWith(home)).toBe(true);
    expect(statSync(w.path).mode & 0o777).toBe(0o600);
    expect(w.evm).toMatch(/^0x[0-9a-f]{40}$/);
    expect(Object.keys(w)).toEqual(["evm", "path"]);
    expect(() => newWallet()).toThrow(/already exists/);
    expect(readWallet()!.evm).toBe(w.evm);
  });

  it("credentials: env first, then the wallet, else a clear error", async () => {
    await expect(loadAccount(process.env, { resolve: false })).rejects.toThrow(/wallet new/);
    const w = newWallet();
    // wallet without a known account id yet
    await expect(loadAccount(process.env, { resolve: false })).rejects.toThrow(/no Hedera account yet/);
    writeFileSync(walletPath(), JSON.stringify({ ...readWallet(), accountId: "0.0.555" }), { mode: 0o600 });
    const a = await loadAccount(process.env, { resolve: false });
    expect(a).toMatchObject({ id: "0.0.555", evm: w.evm, source: "wallet" });
    // env wins when both are set
    const key = "0x" + "a".repeat(64);
    const e = await loadAccount({ HEDERA_ACCOUNT_ID: "0.0.777", HEDERA_PRIVATE_KEY: key }, { resolve: false });
    expect(e).toMatchObject({ id: "0.0.777", source: "env" });
    expect(e.evm).toMatch(/^0x[0-9a-f]{40}$/);
    // half-set env is an error, not a silent fallback
    await expect(loadAccount({ HEDERA_ACCOUNT_ID: "0.0.777" }, { resolve: false })).rejects.toThrow(/HEDERA_PRIVATE_KEY/);
    await expect(loadAccount({ HEDERA_PRIVATE_KEY: key }, { resolve: false })).rejects.toThrow(/HEDERA_ACCOUNT_ID/);
  });
});
