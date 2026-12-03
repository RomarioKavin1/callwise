import { describe, expect, it, vi } from "vitest";
import { chainsTo, type DecisionRecord } from "@hearsay/guard";
import type { BrakeVerdict } from "ens";
import type { EnsPort } from "../src/band.js";
import { StaticBandSource, bandSourceFromArgs } from "../src/band.js";
import { checkBrakes, cooldownFromEnv } from "../src/brakes.js";
import type { WorkerState } from "../src/hcs.js";
import { runCycle, type CycleAgent, type CycleDeps } from "../src/runCycle.js";
import { TESTNET } from "../src/config.js";

const NOW = 1_800_000_000;
const NAME = "hearsay-test.eth";

/** 1000 HBAR @ $0.05 + 40 USDC = 55.6% HBAR: a sell under 20-40, a hold under 40-60. */
function harness(opts: { band?: string | Error; brakes?: Record<string, BrakeVerdict>; state?: WorkerState } = {}) {
  let state: WorkerState = opts.state ?? { cycle: 5, lastRecordJson: null };
  const submitted: string[] = [];
  let clock = NOW;
  const ens: EnsPort & { verifyCalls: string[] } = {
    label: `ens:${NAME}`,
    ens: NAME,
    verifyCalls: [],
    read: vi.fn(async () => {
      if (opts.band instanceof Error) throw opts.band;
      const [lo, hi] = (opts.band ?? "40-60").split("-").map(Number);
      return { lo, hi };
    }),
    async verifyBrake(label, used) {
      this.verifyCalls.push(label);
      if (used.has(label)) return { ok: false, reason: "replay", ttl: 100 };
      return opts.brakes?.[label] ?? { ok: false, reason: "no-owner", ttl: 0 };
    },
  };
  const run = vi.fn(async () => ({ raw: { status: "SUCCESS", transactionId: "0.0.1@1.2" }, humanMessage: "ok" }));
  const agent = { run, client: {} as never, key: {} as never, accountId: "0.0.1" } as unknown as CycleAgent;
  const deps: Partial<CycleDeps> = {
    loadState: () => structuredClone(state),
    saveState: (s) => {
      state = structuredClone(s);
    },
    ensureTopic: async () => ({ topicId: "0.0.99", created: false }),
    submitRecord: async (_c, _t, json) => {
      submitted.push(json);
      return { txId: `0.0.1@${submitted.length}.0`, seq: submitted.length, status: "SUCCESS" };
    },
    readBack: async (_t, _s, json) => ({ text: json, consensus: "1.0", exact: true }),
    chainlink: async () => ({ price: 0.05, updatedAt: clock - 60 }),
    spot: async () => 0.05,
    account: async () => ({ evmAlias: "0x", hbar: 1000, tokens: { [TESTNET.usdc]: 40_000_000n } }),
    quote: async () => 250_000n,
    waitForTx: async () => ({ result: "SUCCESS", consensus_timestamp: "1.0", charged_tx_fee: 1e6, name: "CONTRACTCALL" }),
    now: () => clock,
  };
  return {
    ens,
    agent,
    run,
    deps,
    submitted,
    state: () => state,
    tick: (s: number) => {
      clock += s;
    },
    last: () => JSON.parse(submitted[submitted.length - 1]) as DecisionRecord,
  };
}

const ok = (ttl = 120): BrakeVerdict => ({ ok: true, reason: "ok", ttl });
const quiet = () => {};

describe("band from ENS", () => {
  it("uses the ENS band and records its source and name", async () => {
    const h = harness({ band: "20-40" });
    const r = await runCycle(h.agent, { band: h.ens, deps: h.deps, log: quiet });
    expect(h.ens.read).toHaveBeenCalledOnce();
    expect(r.decision.action).toBe("sell_hbar");
    expect(h.run).toHaveBeenCalledOnce();
    const rec = h.last();
    expect(rec.band).toEqual([20, 40]);
    expect(rec.bandSrc).toBe(`ens:${NAME}`);
    expect(rec.ens).toBe(NAME);
    expect(rec.swapStatus).toBe("SUCCESS");
  });

  it("--band overrides ENS and is recorded as cli", async () => {
    const src = bandSourceFromArgs(["--band", "40-60"], NAME);
    expect(src.label).toBe("cli");
    expect(bandSourceFromArgs([], NAME).label).toBe(`ens:${NAME}`);
    const h = harness();
    await runCycle(h.agent, { band: new StaticBandSource("40-60", "cli"), deps: h.deps, log: quiet });
    expect(h.last().bandSrc).toBe("cli");
    expect(h.last().ens).toBeUndefined();
  });

  it("ENS failure holds (band-unavailable) and still logs a chained record", async () => {
    const h = harness({ band: new Error("UR reverted") });
    const r = await runCycle(h.agent, { band: h.ens, deps: h.deps, log: quiet });
    expect(r.decision.action).toBe("hold");
    expect(r.decision.reason).toBe("band-unavailable");
    expect(h.run).not.toHaveBeenCalled();
    expect(h.last().band).toBeNull();
    expect(h.last().decision.reason).toBe("band-unavailable");
    expect(chainsTo(h.submitted[0], null)).toBe(true);
  });

  it("no ENS_NAME and no --band holds", async () => {
    const h = harness();
    const r = await runCycle(h.agent, { band: bandSourceFromArgs([], ""), deps: h.deps, log: quiet });
    expect(r.decision.reason).toBe("band-unavailable");
    expect(h.run).not.toHaveBeenCalled();
  });
});

describe("brakes", () => {
  it("a valid brake pauses: hold 'paused', logged ok, label marked used", async () => {
    const h = harness({ band: "20-40", brakes: { "g-abcd1234": ok(120) } });
    const r = await runCycle(h.agent, { band: h.ens, brakes: [{ label: "g-abcd1234" }], deps: h.deps, log: quiet });
    expect(r.paused).toBe(true);
    expect(r.decision).toMatchObject({ action: "hold", amountHbar: 0, reason: "paused" });
    expect(h.run).not.toHaveBeenCalled();
    const rec = h.last();
    expect(rec.brakes).toEqual([{ label: "g-abcd1234", ttl: 120, ok: true }]);
    expect(rec.pause).toEqual({ label: "g-abcd1234", left: 120 });
    expect(h.state().brake?.used).toContain("g-abcd1234");
  });

  it("the pause lasts for the brake's ttl, then lifts", async () => {
    const h = harness({ band: "20-40", brakes: { "g-abcd1234": ok(120) } });
    await runCycle(h.agent, { band: h.ens, brakes: [{ label: "g-abcd1234" }], deps: h.deps, log: quiet });
    h.tick(60);
    const r2 = await runCycle(h.agent, { band: h.ens, deps: h.deps, log: quiet });
    expect(r2.decision.reason).toBe("paused");
    expect(h.last().pause).toEqual({ label: "g-abcd1234", left: 60 });
    h.tick(61);
    const r3 = await runCycle(h.agent, { band: h.ens, deps: h.deps, log: quiet });
    expect(r3.paused).toBe(false);
    expect(r3.decision.action).toBe("sell_hbar");
  });

  it("an expired brake is refused and does not pause", async () => {
    const h = harness({ band: "20-40", brakes: { "g-old00001": { ok: false, reason: "expired", ttl: -30 } } });
    const r = await runCycle(h.agent, { band: h.ens, brakes: [{ label: "g-old00001" }], deps: h.deps, log: quiet });
    expect(r.paused).toBe(false);
    expect(r.decision.action).toBe("sell_hbar");
    expect(h.last().brakes).toEqual([{ label: "g-old00001", ttl: -30, ok: false, reason: "expired" }]);
    expect(h.last().pause).toBeUndefined();
    expect(h.state().brake?.used ?? []).not.toContain("g-old00001");
  });

  it.each(["ttl-too-long", "guest-has-token-roles", "guest-has-root-roles", "no-owner", "bad-label"])(
    "a brake refused for %s does not pause",
    async (reason) => {
      const h = harness({ band: "40-60", brakes: { "g-bad00001": { ok: false, reason, ttl: 86_400 } } });
      const r = await runCycle(h.agent, { band: h.ens, brakes: [{ label: "g-bad00001" }], deps: h.deps, log: quiet });
      expect(r.paused).toBe(false);
      expect(h.last().brakes?.[0]).toMatchObject({ ok: false, reason });
    },
  );

  it("replaying an honoured label is refused", async () => {
    const h = harness({ band: "40-60", brakes: { "g-abcd1234": ok(120) } });
    await runCycle(h.agent, { band: h.ens, brakes: [{ label: "g-abcd1234" }], deps: h.deps, log: quiet });
    h.tick(200); // past the pause
    const r = await runCycle(h.agent, { band: h.ens, brakes: [{ label: "g-abcd1234" }], deps: h.deps, log: quiet });
    expect(r.paused).toBe(false);
    expect(h.last().brakes).toEqual([{ label: "g-abcd1234", ttl: 100, ok: false, reason: "replay" }]);
  });

  it("cooldown: a second valid brake within the cooldown is ignored and logged; after it, honoured", async () => {
    const h = harness({ band: "40-60", brakes: { "g-first001": ok(120), "g-second01": ok(120), "g-third001": ok(120) } });
    await runCycle(h.agent, { band: h.ens, brakes: [{ label: "g-first001" }], brakeCooldownS: 600, deps: h.deps, log: quiet });
    h.tick(300);
    const r2 = await runCycle(h.agent, { band: h.ens, brakes: [{ label: "g-second01" }], brakeCooldownS: 600, deps: h.deps, log: quiet });
    expect(r2.paused).toBe(false);
    expect(h.last().brakes).toEqual([{ label: "g-second01", ttl: 120, ok: false, reason: "cooldown" }]);
    expect(h.state().brake?.used).not.toContain("g-second01");
    h.tick(301);
    const r3 = await runCycle(h.agent, { band: h.ens, brakes: [{ label: "g-third001" }], brakeCooldownS: 600, deps: h.deps, log: quiet });
    expect(r3.paused).toBe(true);
  });

  it("cooldown is configurable", async () => {
    expect(cooldownFromEnv(undefined)).toBe(600);
    expect(cooldownFromEnv("30")).toBe(30);
    expect(cooldownFromEnv("-5")).toBe(600);
    const out1 = await checkBrakes({ verifyBrake: async () => ok() }, [{ label: "g-aaaa0001" }], undefined, NOW, 30);
    const out2 = await checkBrakes({ verifyBrake: async () => ok() }, [{ label: "g-aaaa0002" }], out1.state, NOW + 31, 30);
    expect(out2.logs[0].ok).toBe(true);
  });

  it("an active pause ends when ENS says the brake expired, even if the local deadline hasn't passed", async () => {
    const out1 = await checkBrakes({ verifyBrake: async () => ok() }, [{ label: "g-aaaa0001" }], undefined, NOW, 600);
    expect(out1.paused).toBe(true);
    const expired = { verifyBrake: async () => ({ ok: false, reason: "no-owner", ttl: -3 }) as BrakeVerdict };
    const out2 = await checkBrakes(expired, [], out1.state, NOW + 30, 600);
    expect(out2.paused).toBe(false);
  });

  it("an active pause survives an ENS outage until its local deadline", async () => {
    const out1 = await checkBrakes({ verifyBrake: async () => ok() }, [{ label: "g-aaaa0001" }], undefined, NOW, 600);
    const down = { verifyBrake: async (): Promise<BrakeVerdict> => { throw new Error("rpc down"); } };
    expect((await checkBrakes(down, [], out1.state, NOW + 30, 600)).paused).toBe(true);
  });

  it("a brake that cannot be verified (RPC error) does not pause", async () => {
    const out = await checkBrakes(
      { verifyBrake: async () => { throw new Error("rpc down"); } },
      [{ label: "g-aaaa0001" }],
      undefined,
      NOW,
      600,
    );
    expect(out.paused).toBe(false);
    expect(out.logs[0]).toMatchObject({ ok: false, reason: "verify-failed" });
  });
});

describe("a brake can only pause", () => {
  it("never changes the band and never trades, even when the band says sell", async () => {
    const h = harness({ band: "20-40", brakes: { "g-abcd1234": ok(120) } });
    const r = await runCycle(h.agent, { band: h.ens, brakes: [{ label: "g-abcd1234" }], deps: h.deps, log: quiet });
    expect(r.band).toEqual({ lo: 20, hi: 40 });
    expect(h.last().band).toEqual([20, 40]);
    expect(h.run).not.toHaveBeenCalled();
    expect(h.last().swapTx).toBeNull();
  });

  it("a brake cannot force a trade: overrideDecision is ignored while paused", async () => {
    const h = harness({ band: "40-60", brakes: { "g-abcd1234": ok(120) } });
    await runCycle(h.agent, {
      band: h.ens,
      brakes: [{ label: "g-abcd1234" }],
      overrideDecision: (d) => ({ ...d, action: "sell_hbar", amountHbar: 5 }),
      deps: h.deps,
      log: quiet,
    });
    expect(h.run).not.toHaveBeenCalled();
    expect(h.last().decision.action).toBe("hold");
  });

  it("checkBrakes' only effect on trading is `paused` (it gets no band, holdings or agent)", async () => {
    const out = await checkBrakes({ verifyBrake: async () => ok() }, [{ label: "g-abcd1234" }], undefined, NOW, 600);
    expect(Object.keys(out).sort()).toEqual(["logs", "pause", "paused", "state"]);
    expect(Object.keys(out.state).sort()).toEqual(["honouredAt", "pausedBy", "pausedUntil", "used"]);
  });

  it("records stay chained and under 1024 bytes with 3 brakes logged", async () => {
    const h = harness({ band: "20-40", brakes: { "g-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1": ok(120) } });
    await runCycle(h.agent, { band: h.ens, deps: h.deps, log: quiet });
    const labels = ["g-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1", "g-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2", "g-ccccccccccccccccccccccccccccccc3", "g-d4"];
    await runCycle(h.agent, {
      band: h.ens,
      brakes: labels.map((label) => ({ label })),
      deps: h.deps,
      log: quiet,
    });
    expect(h.last().brakes).toHaveLength(3);
    expect(Buffer.byteLength(h.submitted[1])).toBeLessThanOrEqual(1024);
    expect(chainsTo(h.submitted[1], h.submitted[0])).toBe(true);
  });
});
