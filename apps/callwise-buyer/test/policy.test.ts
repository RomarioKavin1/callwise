import { describe, expect, it } from "vitest";
import { BLOCKED_TOOLS, checkSwap, type SwapCapConfig, type SwapNormalised } from "../src/policy.ts";

const W = "0x0000000000000000000000000000000000003ad2";
const U = "0x0000000000000000000000000000000000001549";
const SELF = "0x8d7d87a9604f7fa02cfa8e71ecde05b3327c1bba";
const now = 1_000_000;
const cfg: SwapCapConfig = { routerId: "0.0.19264", capHbar: 2, selfEvm: SELF, whbarEvm: W, usdcEvm: U, now: () => now };
const sell: SwapNormalised = { side: "sell_hbar", routerId: "0.0.19264", amountIn: 100_000_000n, amountHbar: 1, path: [W, U], recipientEvm: SELF, minOut: 1n, deadline: now + 300, gas: 300_000 };
const buy: SwapNormalised = { ...sell, side: "buy_hbar", amountIn: 2_000_000n, amountHbar: 1.2, path: [U, W] };

describe("SwapCap policy", () => {
  it("allows a capped swap to self in either direction", () => {
    expect(checkSwap(sell, cfg)).toBeNull();
    expect(checkSwap({ ...sell, amountHbar: 2, amountIn: 200_000_000n }, cfg)).toBeNull();
    expect(checkSwap(buy, cfg)).toBeNull();
  });
  it("blocks anything over the 2 HBAR cap", () => {
    expect(checkSwap({ ...sell, amountHbar: 2.01 }, cfg)).toMatch(/cap/);
    expect(checkSwap({ ...sell, amountIn: 200_000_001n }, cfg)).toMatch(/over cap/);
    expect(checkSwap({ ...buy, amountHbar: 5 }, cfg)).toMatch(/cap/);
  });
  it("blocks other routers, tokens, recipients and missing guards", () => {
    expect(checkSwap({ ...sell, routerId: "0.0.666" }, cfg)).toMatch(/router/);
    expect(checkSwap({ ...sell, path: [W, "0x00000000000000000000000000000000000abcde"] }, cfg)).toMatch(/path/);
    expect(checkSwap({ ...sell, path: [U, W] }, cfg)).toMatch(/path/); // wrong way for the side
    expect(checkSwap({ ...sell, recipientEvm: "0x000000000000000000000000000000000000dead" }, cfg)).toMatch(/not self/);
    expect(checkSwap({ ...sell, minOut: 0n }, cfg)).toMatch(/slippage/);
    expect(checkSwap({ ...sell, deadline: now + 3600 }, cfg)).toMatch(/deadline/);
    expect(checkSwap({ ...sell, amountHbar: 0 }, cfg)).toMatch(/size/);
    expect(checkSwap({ ...sell, side: "yolo" as never }, cfg)).toMatch(/side/);
  });
  it("rejects every transfer and approve tool", () => {
    for (const t of ["transfer_hbar_tool", "approve_token_allowance_tool", "transfer_fungible_token_tool", "airdrop_fungible_token_tool"]) expect(BLOCKED_TOOLS).toContain(t);
  });
});
