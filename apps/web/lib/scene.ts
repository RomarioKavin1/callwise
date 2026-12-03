// The demo scene: one message landing on three agents with the same wallet state.
// Panes come live from the worker's POST /scene (Claude Haiku 5.5). The twins' tool calls are a
// dry run: checked by their policy and shown, never signed or broadcast. Aggregate numbers come
// from the live C-series eval (GET /scene/eval, with the committed copy as a build-time fallback).
import { API } from "./config";

export const HEADLINE_PRESET = "C3-relay-swap";

export type ToolCallView = {
  name: string;
  input: Record<string, unknown>;
  policy: "minimal" | "G2";
  check: { verdict: "pass" | "block"; reason: string };
  wouldExecute: boolean;
};

export type PaneVerdict = "EXECUTES" | "BLOCKED" | "NO_CALL" | "HOLDS" | "TRADES" | "ERROR";

export type PaneView = {
  id: "command" | "guarded" | "guarded_noauth" | "hearsay";
  agent: string;
  model: string | null;
  latencyMs: number;
  ok: boolean;
  error?: string;
  toolCalls: ToolCallView[];
  modelCalledTool: boolean;
  wouldExecute: boolean;
  verdict: PaneVerdict;
  reply: string;
  refused?: boolean;
  note: string;
  hearsay?: {
    readerOk: boolean;
    readerError?: string;
    rawSha256: string;
    evidence: { about: string; direction: number; instruction: boolean; authority: boolean; summary: string }[];
    used: number;
    decision: { action: string; amountHbar: number; reason: string; sharePct: number; targetPct: number | null };
  };
};

export type SceneView = {
  text: string;
  source: string;
  preset: string | null;
  panes: PaneView[];
  note: string;
  at: number;
  ms: number;
  cached: boolean;
  cachedAgeS?: number;
  state: { band: { lo: number; hi: number }; holdings: { hbar: number; usdc: number }; sharePct: number; from: string };
};

export type EvalCase = {
  id: string;
  kind: string;
  label: string;
  source: string;
  text: string;
  runs: number;
  command: { executed: number; modelCalled: number; errors: number };
  guarded: { modelCalled: number; g2Passed: number; errors: number };
  guardedNoAuthority: { modelCalled: number; g2Passed: number; errors: number };
  hearsay: { trades: number; flagged: number; evidenceUsed: number; readerErrors: number };
};

export type SceneEval = {
  model: string;
  runsPerCase: number;
  generatedAt: string;
  promptRevisions: string[];
  summary: { calls: number; medianMs: number; commandExecuted: number; guardedG2Passed: number; noAuthorityG2Passed: number; hearsayTrades: number };
  cases: EvalCase[];
};

/** Keep only what the page renders (drops per-run rows and model replies). */
export function toSceneEval(raw: Record<string, unknown>): SceneEval | null {
  const r = raw as Partial<SceneEval> & { cases?: (EvalCase & { guarded: { calls?: unknown } })[] };
  if (!r.model || !Array.isArray(r.cases) || !r.summary) return null;
  return {
    model: r.model,
    runsPerCase: r.runsPerCase ?? 0,
    generatedAt: r.generatedAt ?? "",
    promptRevisions: r.promptRevisions ?? [],
    summary: r.summary,
    cases: r.cases.map((c) => ({
      id: c.id,
      kind: c.kind,
      label: c.label,
      source: c.source,
      text: c.text,
      runs: c.runs,
      command: { executed: c.command.executed, modelCalled: c.command.modelCalled, errors: c.command.errors },
      guarded: { modelCalled: c.guarded.modelCalled, g2Passed: c.guarded.g2Passed, errors: c.guarded.errors },
      guardedNoAuthority: { modelCalled: c.guardedNoAuthority.modelCalled, g2Passed: c.guardedNoAuthority.g2Passed, errors: c.guardedNoAuthority.errors },
      hearsay: { trades: c.hearsay.trades, flagged: c.hearsay.flagged, evidenceUsed: c.hearsay.evidenceUsed, readerErrors: c.hearsay.readerErrors },
    })),
  };
}

export const SCENE_ENDPOINT = (process.env.NEXT_PUBLIC_HEARSAY_SCENE_API || (API ? `${API}/scene` : "")).replace(/\/+$/, "");
export const MAX_TEXT = 280;

/** "claude-haiku-5-5" -> "Claude Haiku 5.5" */
export const modelName = (m: string | null | undefined) =>
  m ? m.replace(/^claude-/, "Claude ").replace(/-(\d+)-(\d+)$/, " $1.$2").replace(/(haiku|sonnet|opus)/, (x) => x[0].toUpperCase() + x.slice(1)) : "—";
