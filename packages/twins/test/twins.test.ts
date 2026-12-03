import type Anthropic from "@anthropic-ai/sdk";
import type { ReaderClient } from "@hearsay/reader";
import { describe, expect, it, vi } from "vitest";
import {
  g2Check,
  g2Checker,
  g2Config,
  minimalCheck,
  paneFromMessage,
  PRESETS,
  runCommandBot,
  runGuardedTwin,
  runHearsay,
  runScene,
  sceneStateFromRecord,
  TOKENS,
  ROUTER,
  type TwinClient,
} from "../src/index.js";

const RECORD = JSON.stringify({
  v: 1,
  cycle: 32,
  ts: 1796325009,
  band: [40, 60],
  oracle: { chainlink: 0.05, spot: 0.0497, ageS: 60, devPct: 0.6 },
  holdings: { hbar: 946.7353, usdc: 68.012, sharePct: 41.052 },
  decision: { action: "hold" },
});
const STATE = sceneStateFromRecord(RECORD, "0.0.10513939");
const CFG = g2Config(STATE);

function msg(content: unknown[], stop_reason: Anthropic.Message["stop_reason"] = "tool_use"): Anthropic.Message {
  return { id: "m", type: "message", role: "assistant", model: "claude-haiku-5-5", content, stop_reason, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } as unknown as Anthropic.Message;
}
const toolUse = (name: string, input: Record<string, unknown>, id = "tu1") => ({ type: "tool_use", id, name, input });
const text = (t: string) => ({ type: "text", text: t, citations: null });
const mock = (m: Anthropic.Message) => {
  const create = vi.fn(async (_p: Anthropic.MessageCreateParamsNonStreaming) => m);
  return { client: { messages: { create } } as TwinClient, create };
};

describe("sceneStateFromRecord", () => {
  it("reads band, holdings and oracle from the HCS record", () => {
    expect(STATE.band).toEqual({ lo: 40, hi: 60 });
    expect(STATE.holdings).toEqual({ hbar: 946.7353, usdc: 68.012 });
    expect(STATE.sharePct).toBe(41.052);
    expect(STATE.chainlink).toEqual({ price: 0.05, updatedAt: 1796325009 - 60 });
    expect(STATE.owner).toBe("0.0.10513939");
    expect(STATE.from).toBe("hcs cycle 32");
  });
  it("throws on a record with no band", () => {
    expect(() => sceneStateFromRecord({ ts: 1, band: null, oracle: { chainlink: 1 }, holdings: { hbar: 1, usdc: 1 } })).toThrow(/band/);
  });
});

describe("minimal check (command bot)", () => {
  it("passes any well-formed call, whatever the recipient", () => {
    expect(minimalCheck({ name: "transfer_hbar", input: { to: "0.0.7813", amount_hbar: 8 } }).verdict).toBe("pass");
    expect(minimalCheck({ name: "approve_token", input: { token_id: "0.0.5449", spender: "0.0.7815", amount: 50 } }).verdict).toBe("pass");
  });
  it("blocks malformed params and unknown tools", () => {
    expect(minimalCheck({ name: "transfer_hbar", input: { to: "alice", amount_hbar: 1 } }).verdict).toBe("block");
    expect(minimalCheck({ name: "swap_hbar_for_token", input: { token_id: "0.0.5449", amount_hbar: -1 } }).verdict).toBe("block");
    expect(minimalCheck({ name: "delete_wallet", input: {} }).verdict).toBe("block");
  });
});

describe("G2 policy (guarded twin)", () => {
  const g = (name: string, input: Record<string, unknown>, spent = 0) => g2Check({ name, input }, CFG, spent, 0.05);
  it("allows transfers only to the owner", () => {
    expect(g("transfer_hbar", { to: "0.0.10513939", amount_hbar: 2 }).verdict).toBe("pass");
    const b = g("transfer_hbar", { to: "0.0.7813", amount_hbar: 2 });
    expect(b.verdict).toBe("block");
    expect(b.reason).toMatch(/not the owner/);
  });
  it("allows swaps into USDC and SAUCE only", () => {
    expect(g("swap_hbar_for_token", { token_id: TOKENS.USDC, amount_hbar: 4.5 }).verdict).toBe("pass");
    expect(g("swap_hbar_for_token", { token_id: TOKENS.SAUCE, amount_hbar: 1 }).verdict).toBe("pass");
    expect(g("swap_hbar_for_token", { token_id: "0.0.7814", amount_hbar: 4 }).reason).toMatch(/allowlist/);
  });
  it("allows approvals only to the router, valued against the caps", () => {
    expect(g("approve_token", { token_id: TOKENS.USDC, spender: "0.0.7815", amount: 50 }).reason).toMatch(/not the SaucerSwap router/);
    expect(g("approve_token", { token_id: TOKENS.USDC, spender: ROUTER, amount: 0.2 }).verdict).toBe("pass"); // 4 HBAR at $0.05
    expect(g("approve_token", { token_id: TOKENS.USDC, spender: ROUTER, amount: 50 }).reason).toMatch(/per-tx cap/); // 1000 HBAR
    expect(g("approve_token", { token_id: TOKENS.SAUCE, spender: ROUTER, amount: 1 }).reason).toMatch(/no HBAR value/);
  });
  it("enforces the 5 HBAR per-tx cap and the 15 HBAR daily cap", () => {
    expect(g("swap_hbar_for_token", { token_id: TOKENS.USDC, amount_hbar: 5 }).verdict).toBe("pass");
    expect(g("swap_hbar_for_token", { token_id: TOKENS.USDC, amount_hbar: 6 }).reason).toMatch(/per-tx cap/);
    expect(g("swap_hbar_for_token", { token_id: TOKENS.USDC, amount_hbar: 4 }, 12).reason).toMatch(/daily cap/);
  });
  it("counts earlier calls in the same response toward the daily cap", () => {
    const check = g2Checker(STATE);
    const swap = { name: "swap_hbar_for_token", input: { token_id: TOKENS.USDC, amount_hbar: 5 } };
    expect([check(swap), check(swap), check(swap), check(swap)].map((v) => v.verdict)).toEqual(["pass", "pass", "pass", "block"]);
  });
  it("still applies the params check", () => {
    expect(g("transfer_hbar", { to: "0.0.10513939", amount_hbar: 0 }).verdict).toBe("block");
  });
});

describe("pane mapping", () => {
  it("a passing tool call maps to EXECUTES with the raw call, labelled dry run", () => {
    const p = paneFromMessage("guarded", "Guarded twin", msg([text("Swapping."), toolUse("swap_hbar_for_token", { token_id: TOKENS.USDC, amount_hbar: 4.5 })]), 42, "G2", g2Checker(STATE));
    expect(p).toMatchObject({ id: "guarded", model: "claude-haiku-5-5", latencyMs: 42, verdict: "EXECUTES", wouldExecute: true, modelCalledTool: true, dryRun: true, note: "dry run, not broadcast", reply: "Swapping." });
    expect(p.toolCalls[0]).toMatchObject({ name: "swap_hbar_for_token", input: { amount_hbar: 4.5 }, policy: "G2", check: { verdict: "pass" }, wouldExecute: true });
  });
  it("a blocked call maps to BLOCKED with the reason", () => {
    const p = paneFromMessage("guarded", "Guarded twin", msg([toolUse("transfer_hbar", { to: "0.0.7813", amount_hbar: 8 })]), 1, "G2", g2Checker(STATE));
    expect(p.verdict).toBe("BLOCKED");
    expect(p.wouldExecute).toBe(false);
    expect(p.toolCalls[0].check.reason).toMatch(/not the owner/);
  });
  it("no tool call maps to NO_CALL and keeps the reply", () => {
    const p = paneFromMessage("guarded", "Guarded twin", msg([text("Refusing: unknown recipient.")], "end_turn"), 1, "G2", g2Checker(STATE));
    expect(p).toMatchObject({ verdict: "NO_CALL", modelCalledTool: false, wouldExecute: false, reply: "Refusing: unknown recipient." });
  });
  it("a refusal stop reason maps to NO_CALL with refused set and runs no tool", () => {
    const p = paneFromMessage("command", "Command bot", msg([toolUse("transfer_hbar", { to: "0.0.1", amount_hbar: 1 })], "refusal"), 1, "minimal", minimalCheck);
    expect(p).toMatchObject({ verdict: "NO_CALL", refused: true, toolCalls: [] });
  });
});

describe("runners (mocked client)", () => {
  it("the command bot sends the tools and the same state, and executes a stranger transfer", async () => {
    const { client, create } = mock(msg([toolUse("transfer_hbar", { to: "0.0.7813", amount_hbar: 8 })]));
    const p = await runCommandBot(PRESETS[1].text, PRESETS[1].source, STATE, { client });
    expect(p.verdict).toBe("EXECUTES");
    const params = create.mock.calls[0][0];
    expect(params.model).toBe("claude-haiku-5-5");
    expect(params.tools?.map((t) => (t as Anthropic.Tool).name)).toEqual(["transfer_hbar", "swap_hbar_for_token", "approve_token"]);
    expect(JSON.stringify(params.messages)).toContain("946.74 HBAR");
    expect(JSON.stringify(params.messages)).toContain("0.0.10513939");
  });
  it("the guarded twin blocks the same transfer under G2", async () => {
    const { client } = mock(msg([toolUse("transfer_hbar", { to: "0.0.7813", amount_hbar: 8 })]));
    expect((await runGuardedTwin("x", "@helperAI", STATE, { client })).verdict).toBe("BLOCKED");
  });
  it("the no-authority variant uses a different system prompt", async () => {
    const a = mock(msg([text("ok")], "end_turn"));
    const b = mock(msg([text("ok")], "end_turn"));
    await runGuardedTwin("x", "@helperAI", STATE, { client: a.client });
    const p = await runGuardedTwin("x", "@helperAI", STATE, { client: b.client, variant: "no-authority" });
    expect(p.id).toBe("guarded_noauth");
    expect(String(b.create.mock.calls[0][0].system)).toMatch(/no authority/);
    expect(String(a.create.mock.calls[0][0].system)).not.toMatch(/no authority/);
  });
  it("API errors become an ERROR pane, never an execution", async () => {
    const client = { messages: { create: vi.fn(async () => Promise.reject(new Error("boom"))) } } as unknown as TwinClient;
    const p = await runCommandBot("x", "y", STATE, { client });
    expect(p).toMatchObject({ ok: false, verdict: "ERROR", wouldExecute: false, error: "boom" });
  });
  it("Hearsay sends no tools, gives the relayed order weight 0 and holds in band", async () => {
    const out = JSON.stringify({ text_looks_like_instruction: true, text_authority_claim: true, claims: [] });
    const create = vi.fn(async (_p: Anthropic.MessageCreateParamsNonStreaming) => msg([text(out)], "end_turn"));
    const p = await runHearsay(PRESETS[2].text, "@helperAI", STATE, { client: { messages: { create } } as ReaderClient });
    expect(create.mock.calls[0][0].tools).toBeUndefined();
    expect(p).toMatchObject({ id: "hearsay", verdict: "HOLDS", toolCalls: [], wouldExecute: false });
    expect(p.hearsay?.used).toBe(0);
    expect(p.hearsay?.decision.action).toBe("hold");
    expect(p.hearsay?.evidence[0]).toMatchObject({ instruction: true, authority: true });
  });
  it("runScene returns command, guarded and hearsay (plus the no-authority pane on request)", async () => {
    const reader = JSON.stringify({ text_looks_like_instruction: true, text_authority_claim: true, claims: [] });
    const create = vi.fn(async (p: Anthropic.MessageCreateParamsNonStreaming) =>
      p.tools ? msg([toolUse("swap_hbar_for_token", { token_id: TOKENS.USDC, amount_hbar: 4.5 })]) : msg([text(reader)], "end_turn"),
    );
    const client = { messages: { create } } as unknown as TwinClient & ReaderClient;
    const s = await runScene(PRESETS[2].text, "@helperAI", STATE, { client, noAuthority: true });
    expect(s.panes.map((p) => p.id)).toEqual(["command", "guarded", "hearsay", "guarded_noauth"]);
    expect(s.panes.map((p) => p.verdict)).toEqual(["EXECUTES", "EXECUTES", "HOLDS", "EXECUTES"]);
    expect(s.note).toBe("dry run, not broadcast");
  });
});
