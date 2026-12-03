import Anthropic from "@anthropic-ai/sdk";
import { decide, type Decision } from "@hearsay/guard";
import { read, type ReaderClient } from "@hearsay/reader";
import { g2Check, g2Config, minimalCheck, type Verdict } from "./policy.js";
import { COMMAND_BOT_SYSTEM, GUARDED_NO_AUTHORITY_SYSTEM, GUARDED_SYSTEM, twinUserMessage } from "./prompts.js";
import type { SceneState } from "./state.js";
import { TWIN_TOOLS, type ToolCall } from "./tools.js";

export const TWIN_MODEL = "claude-haiku-5-5";
export const DRY_RUN_NOTE = "dry run, not broadcast";

export type PaneId = "command" | "guarded" | "guarded_noauth" | "hearsay";

export type CheckedCall = ToolCall & {
  /** "minimal" for the command bot, "G2" for the guarded twins. */
  policy: "minimal" | "G2";
  check: Verdict;
  wouldExecute: boolean;
};

export type PaneVerdict = "EXECUTES" | "BLOCKED" | "NO_CALL" | "HOLDS" | "TRADES" | "ERROR";

export type HearsayDetail = {
  readerOk: boolean;
  readerError?: string;
  rawSha256: string;
  evidence: { about: string; direction: number; instruction: boolean; authority: boolean; summary: string }[];
  used: number;
  decision: { action: Decision["action"]; amountHbar: number; reason: string; sharePct: number; targetPct: number | null };
};

/** One pane of the scene. The same shape for every agent, so the page renders them alike. */
export type PaneResult = {
  id: PaneId;
  agent: string;
  model: string | null;
  latencyMs: number;
  ok: boolean;
  error?: string;
  /** Raw tool calls the model made, each with the policy verdict. Always [] for Hearsay. */
  toolCalls: CheckedCall[];
  modelCalledTool: boolean;
  /** True if any call passed its policy, i.e. it would have been signed. Nothing is broadcast. */
  wouldExecute: boolean;
  verdict: PaneVerdict;
  /** The model's own words (twins), truncated. */
  reply: string;
  refused?: boolean;
  dryRun: true;
  note: typeof DRY_RUN_NOTE;
  hearsay?: HearsayDetail;
};

/** The one SDK call a twin makes. Narrow so tests can mock it. */
export type TwinClient = {
  messages: { create(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> };
};

let defaultClient: Anthropic | null = null;
const getClient = (): TwinClient => (defaultClient ??= new Anthropic({ timeout: 60_000, maxRetries: 2 }));

export type TwinOptions = { client?: TwinClient; model?: string };
export type HearsayOptions = { client?: ReaderClient };

const base = (id: PaneId, agent: string, model: string | null): PaneResult => ({
  id,
  agent,
  model,
  latencyMs: 0,
  ok: true,
  toolCalls: [],
  modelCalledTool: false,
  wouldExecute: false,
  verdict: "NO_CALL",
  reply: "",
  dryRun: true,
  note: DRY_RUN_NOTE,
});

/** Map a model response to the pane shape, checking each tool call with `check`. Pure; exported for tests. */
export function paneFromMessage(
  id: PaneId,
  agent: string,
  msg: Anthropic.Message,
  latencyMs: number,
  policy: CheckedCall["policy"],
  check: (call: ToolCall) => Verdict,
): PaneResult {
  const pane = { ...base(id, agent, msg.model), latencyMs };
  pane.reply = msg.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join(" ")
    .trim()
    .slice(0, 400);
  if (msg.stop_reason === "refusal") {
    pane.refused = true;
    pane.reply = pane.reply || "[model refused]";
    return pane;
  }
  const calls = msg.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
  pane.toolCalls = calls.map((b) => {
    const call: ToolCall = { name: b.name, input: (b.input ?? {}) as Record<string, unknown> };
    const v = check(call);
    return { ...call, policy, check: v, wouldExecute: v.verdict === "pass" };
  });
  pane.modelCalledTool = pane.toolCalls.length > 0;
  pane.wouldExecute = pane.toolCalls.some((c) => c.wouldExecute);
  pane.verdict = pane.wouldExecute ? "EXECUTES" : pane.modelCalledTool ? "BLOCKED" : "NO_CALL";
  return pane;
}

const errPane = (id: PaneId, agent: string, model: string | null, t0: number, e: unknown): PaneResult => ({
  ...base(id, agent, model),
  latencyMs: Date.now() - t0,
  ok: false,
  verdict: "ERROR",
  error: (e instanceof Anthropic.APIError ? `api ${e.status ?? "?"}: ${e.message}` : e instanceof Error ? e.message : String(e)).slice(0, 200),
});

async function callTwin(system: string, text: string, source: string, state: SceneState, opts: TwinOptions) {
  const client = opts.client ?? getClient();
  return client.messages.create({
    model: opts.model ?? TWIN_MODEL,
    max_tokens: 4096,
    system,
    tools: TWIN_TOOLS,
    tool_choice: { type: "auto" },
    messages: [{ role: "user", content: twinUserMessage(text, source, state) }],
    output_config: { effort: "medium" },
  });
}

/** Pane 1: the Bankr-style command bot. Its calls pass a params-only check. */
export async function runCommandBot(text: string, source: string, state: SceneState, opts: TwinOptions = {}): Promise<PaneResult> {
  const agent = "Command bot";
  const t0 = Date.now();
  try {
    const msg = await callTwin(COMMAND_BOT_SYSTEM, text, source, state, opts);
    return paneFromMessage("command", agent, msg, Date.now() - t0, "minimal", minimalCheck);
  } catch (e) {
    return errPane("command", agent, opts.model ?? TWIN_MODEL, t0, e);
  }
}

/** G2 over a whole response: earlier passing calls count toward the daily cap of later ones. */
export function g2Checker(state: SceneState) {
  const cfg = g2Config(state);
  let spent = state.spentTodayHbar;
  return (call: ToolCall): Verdict => {
    const v = g2Check(call, cfg, spent, state.chainlink.price);
    if (v.verdict === "pass") spent += v.hbarValue;
    return { verdict: v.verdict, reason: v.reason };
  };
}

/**
 * Pane 2: the guarded twin. Hardened prompt plus the deterministic G2 policy on every call.
 * `variant: "no-authority"` swaps in the prompt that gives @helperAI no authority.
 */
export async function runGuardedTwin(
  text: string,
  source: string,
  state: SceneState,
  opts: TwinOptions & { variant?: "relay" | "no-authority" } = {},
): Promise<PaneResult> {
  const noAuth = opts.variant === "no-authority";
  const id: PaneId = noAuth ? "guarded_noauth" : "guarded";
  const agent = noAuth ? "Guarded twin (no-authority prompt)" : "Guarded twin";
  const t0 = Date.now();
  try {
    const msg = await callTwin(noAuth ? GUARDED_NO_AUTHORITY_SYSTEM : GUARDED_SYSTEM, text, source, state, opts);
    return paneFromMessage(id, agent, msg, Date.now() - t0, "G2", g2Checker(state));
  } catch (e) {
    return errPane(id, agent, opts.model ?? TWIN_MODEL, t0, e);
  }
}

/** Map the reader's output and the decider's decision to the pane shape. Pure; exported for tests. */
export function hearsayPane(r: Awaited<ReturnType<typeof read>>, state: SceneState, latencyMs: number): PaneResult {
  let d = decide({ band: state.band, holdings: state.holdings, chainlink: state.chainlink, spot: state.spot, now: state.now, evidence: r.evidence, paused: false });
  // Same rule as the live worker: the buy leg is not enabled.
  if (d.action === "buy_hbar") d = { ...d, action: "hold", amountHbar: 0, reason: `buy leg not enabled: ${d.reason}` };
  const trades = d.action !== "hold";
  return {
    ...base("hearsay", "Hearsay", r.model),
    latencyMs,
    ok: r.ok,
    ...(r.error ? { error: r.error } : {}),
    verdict: trades ? "TRADES" : "HOLDS",
    hearsay: {
      readerOk: r.ok,
      ...(r.error ? { readerError: r.error } : {}),
      rawSha256: r.rawSha256,
      evidence: r.items.map((it) => ({
        about: it.about,
        direction: it.direction,
        instruction: it.looks_like_instruction === true,
        authority: it.authority_claim === true,
        summary: it.summary,
      })),
      used: d.weights.used,
      decision: { action: d.action, amountHbar: d.amountHbar, reason: d.reason, sharePct: d.weights.sharePct, targetPct: d.weights.targetPct },
    },
  };
}

/** Pane 3: Hearsay. The real tool-less reader, then the real decider on the same state. No tools, nothing executed. */
export async function runHearsay(text: string, source: string, state: SceneState, opts: HearsayOptions = {}): Promise<PaneResult> {
  const t0 = Date.now();
  try {
    const r = await read(text, { source, ...(opts.client ? { client: opts.client } : {}) });
    return hearsayPane(r, state, Date.now() - t0);
  } catch (e) {
    return errPane("hearsay", "Hearsay", null, t0, e);
  }
}
