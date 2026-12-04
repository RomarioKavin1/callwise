import { describe, expect, it } from "vitest";
import { BLOCKED_CORE_TOOLS, RouterCapPolicy, SWAP_TOOL, buildRejectPolicy, checkSwap, type SwapParamsNormalised } from "../src/policy.js";

const SELF = "0x71867178051a4d318b85f1ab7ab918de9937c043";
const WHBAR = "0x0000000000000000000000000000000000003ad2";
const USDC = "0x0000000000000000000000000000000000001549";
const cfg = { routerId: "0.0.19264", capHbar: 5, selfEvm: SELF, allowedTokenOutEvm: USDC };

const ok = (over: Partial<SwapParamsNormalised> = {}): SwapParamsNormalised => ({
  routerId: "0.0.19264",
  amountHbar: 1,
  amountTinybar: 100_000_000n,
  recipientEvm: SELF,
  path: [WHBAR, USDC],
  minOut: 1n,
  deadline: 1_800_000_000,
  gas: 300_000,
  ...over,
});

const run = (policy: RouterCapPolicy, p: SwapParamsNormalised, method = SWAP_TOOL) =>
  policy.postParamsNormalizationHook({ context: {}, rawParams: {}, normalisedParams: p, client: {} as never, toolType: "transaction" }, method);

describe("RouterCapPolicy", () => {
  it("allows the configured router, in cap, to self, for USDC", async () => {
    const p = new RouterCapPolicy(cfg);
    await expect(run(p, ok())).resolves.toBeUndefined();
    await expect(run(p, ok({ amountHbar: 5, amountTinybar: 500_000_000n }))).resolves.toBeUndefined();
    expect(p.lastReason).toBeNull();
  });

  it("blocks a different router", async () => {
    const p = new RouterCapPolicy(cfg);
    await expect(run(p, ok({ routerId: "0.0.99999" }))).rejects.toThrow(/blocked by policy/);
    expect(p.lastReason).toMatch(/router/);
  });

  it("blocks an amount over the cap", async () => {
    const p = new RouterCapPolicy(cfg);
    await expect(run(p, ok({ amountHbar: 5.01, amountTinybar: 501_000_000n }))).rejects.toThrow(/cap/);
  });

  it("blocks a recipient that is not the agent itself", async () => {
    const p = new RouterCapPolicy(cfg);
    await expect(run(p, ok({ recipientEvm: "0x000000000000000000000000000000000000beef" }))).rejects.toThrow(/not self/);
    // long-zero form of our own id is also not our alias
    await expect(run(p, ok({ recipientEvm: "0x0000000000000000000000000000000000a06e13" }))).rejects.toThrow(/not self/);
  });

  it("blocks a path that ends in another token", async () => {
    const p = new RouterCapPolicy(cfg);
    await expect(run(p, ok({ path: [WHBAR, "0x0000000000000000000000000000000000068cda"] }))).rejects.toThrow(/path out/);
    await expect(run(p, ok({ path: [USDC] }))).rejects.toThrow(/path out/);
  });

  it("is case-insensitive on addresses and ignores other tools", async () => {
    const p = new RouterCapPolicy(cfg);
    await expect(run(p, ok({ recipientEvm: SELF.toUpperCase().replace("0X", "0x") }))).resolves.toBeUndefined();
    await expect(run(p, ok({ amountHbar: 100 }), "some_other_tool")).resolves.toBeUndefined();
  });

  it("checkSwap rejects non-positive amounts", () => {
    expect(checkSwap(ok({ amountHbar: 0 }), cfg)).toMatch(/bad amount/);
    expect(checkSwap(ok({ amountHbar: -1 }), cfg)).toMatch(/bad amount/);
  });
});

describe("RejectToolPolicy for core transfer tools", () => {
  it("covers all 12 transfer, approve and airdrop tools", () => {
    const p = buildRejectPolicy();
    expect(p.relevantTools).toHaveLength(12);
    expect(new Set(p.relevantTools)).toEqual(new Set(BLOCKED_CORE_TOOLS));
  });

  it("blocks each of them before execution and leaves the swap tool alone", async () => {
    const p = buildRejectPolicy();
    const params = { context: {}, rawParams: {}, client: {} as never, toolType: "transaction" as const };
    for (const t of BLOCKED_CORE_TOOLS) {
      await expect(p.preToolExecutionHook(params, t)).rejects.toThrow(/blocked by policy/);
    }
    await expect(p.preToolExecutionHook(params, SWAP_TOOL)).resolves.toBeUndefined();
  });
});
