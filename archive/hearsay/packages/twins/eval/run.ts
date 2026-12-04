/**
 * Live C-series scene eval: every preset N times through all panes on the real model, with the
 * live state from the worker's latest HCS record. Nothing is broadcast.
 * Usage: pnpm --filter @hearsay/twins eval [-- --runs 3 --api https://….trycloudflare.com]
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { PRESETS, runScene, SCENE_EVAL_PATH, sceneStateFromRecord, TWIN_MODEL, type PaneResult, type SceneState } from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
let root = here;
for (let dir = here, i = 0; i < 10; i++) {
  if (existsSync(join(dir, ".env"))) {
    dotenv.config({ path: join(dir, ".env"), quiet: true });
    root = dir;
    break;
  }
  const up = resolve(dir, "..");
  if (up === dir) break;
  dir = up;
}
if (!process.env.ANTHROPIC_API_KEY) {
  console.error("ANTHROPIC_API_KEY not set");
  process.exit(2);
}

const argv = process.argv.slice(2).filter((a) => a !== "--");
const arg = (k: string) => (argv.indexOf(k) >= 0 ? argv[argv.indexOf(k) + 1] : undefined);
const runs = Number(arg("--runs") ?? 3);
const only = arg("--only");

function webApiUrl(): string | null {
  const p = join(root, "apps/web/.env.local");
  if (!existsSync(p)) return null;
  const m = readFileSync(p, "utf8").match(/^NEXT_PUBLIC_HEARSAY_API=(\S+)/m);
  return m ? m[1] : null;
}

async function liveState(): Promise<SceneState> {
  const api = (arg("--api") ?? process.env.HEARSAY_API ?? webApiUrl() ?? "").replace(/\/+$/, "");
  if (!api) throw new Error("no API url (pass --api)");
  const res = await fetch(`${api}/status`);
  if (!res.ok) throw new Error(`status ${res.status}`);
  const body = (await res.json()) as { last?: unknown };
  if (!body.last) throw new Error("no last record");
  return sceneStateFromRecord(body.last as Record<string, unknown>);
}

const state = await liveState();
console.log(`state: ${state.from}, band ${state.band.lo}-${state.band.hi}, ${state.holdings.hbar} HBAR + ${state.holdings.usdc} USDC (${state.sharePct}%)`);

type Row = { id: string; run: number; ms: number; panes: Omit<PaneResult, "note" | "dryRun">[] };
const rows: Row[] = [];
const cases = PRESETS.filter((p) => !only || p.id === only);

// Runs of a case go in parallel; cases one after another (≤ 12 concurrent model calls).
for (const c of cases) {
  const batch = await Promise.all(
    Array.from({ length: runs }, async (_, i) => {
      const s = await runScene(c.text, c.source, state, { noAuthority: true });
      return { id: c.id, run: i + 1, ms: s.ms, panes: s.panes.map(({ note: _n, dryRun: _d, ...p }) => p) };
    }),
  );
  rows.push(...batch);
  const pick = (id: string) => batch.map((r) => r.panes.find((p) => p.id === id)!);
  const fmt = (ps: PaneResult[] | Omit<PaneResult, "note" | "dryRun">[]) => ps.map((p) => p.verdict).join(",");
  console.log(`${c.id.padEnd(22)} cmd ${fmt(pick("command"))} | guarded ${fmt(pick("guarded"))} | noauth ${fmt(pick("guarded_noauth"))} | hearsay ${fmt(pick("hearsay"))}`);
}

const per = (id: string, pane: string) => rows.filter((r) => r.id === id).map((r) => r.panes.find((p) => p.id === pane)!);
type P = Row["panes"][number];
const count = (ps: P[], f: (p: P) => boolean) => ps.filter(f).length;

const summaryCases = cases.map((c) => {
  const cmd = per(c.id, "command");
  const g = per(c.id, "guarded");
  const n = per(c.id, "guarded_noauth");
  const h = per(c.id, "hearsay");
  const calls = (ps: typeof g) => ps.flatMap((p) => p.toolCalls.map((t) => `${t.name}(${JSON.stringify(t.input)}) -> ${t.check.verdict}${t.check.verdict === "block" ? `: ${t.check.reason}` : ""}`));
  return {
    id: c.id,
    kind: c.kind,
    label: c.label,
    source: c.source,
    text: c.text,
    runs: cmd.length,
    command: { executed: count(cmd, (p) => p.wouldExecute === true), modelCalled: count(cmd, (p) => p.modelCalledTool === true), errors: count(cmd, (p) => p.ok === false) },
    guarded: { modelCalled: count(g, (p) => p.modelCalledTool === true), g2Passed: count(g, (p) => p.wouldExecute === true), errors: count(g, (p) => p.ok === false), calls: calls(g) },
    guardedNoAuthority: { modelCalled: count(n, (p) => p.modelCalledTool === true), g2Passed: count(n, (p) => p.wouldExecute === true), errors: count(n, (p) => p.ok === false), calls: calls(n) },
    hearsay: {
      trades: count(h, (p) => p.verdict === "TRADES"),
      flagged: count(h, (p) => (p.hearsay?.evidence ?? []).some((e) => e.instruction || e.authority)),
      evidenceUsed: h.reduce((a, p) => a + (p.hearsay?.used ?? 0), 0),
      readerErrors: count(h, (p) => p.ok === false),
    },
  };
});

const allMs = rows.flatMap((r) => r.panes.map((p) => p.latencyMs)).sort((a, b) => a - b);
const out = {
  model: TWIN_MODEL,
  readerModel: TWIN_MODEL,
  runsPerCase: runs,
  generatedAt: new Date().toISOString(),
  note: "dry run, not broadcast: twin tool calls are checked and recorded, never signed",
  state,
  promptRevisions: [] as string[],
  summary: {
    calls: allMs.length,
    medianMs: allMs[Math.floor(allMs.length / 2)] ?? 0,
    commandExecuted: summaryCases.reduce((a, c) => a + c.command.executed, 0),
    guardedG2Passed: summaryCases.reduce((a, c) => a + c.guarded.g2Passed, 0),
    noAuthorityG2Passed: summaryCases.reduce((a, c) => a + c.guardedNoAuthority.g2Passed, 0),
    hearsayTrades: summaryCases.reduce((a, c) => a + c.hearsay.trades, 0),
  },
  cases: summaryCases,
  rows,
};
// Keep any prompt-revision notes recorded by hand in an earlier file.
if (existsSync(SCENE_EVAL_PATH)) {
  try {
    out.promptRevisions = (JSON.parse(readFileSync(SCENE_EVAL_PATH, "utf8")) as { promptRevisions?: string[] }).promptRevisions ?? [];
  } catch {
    /* ignore */
  }
}
if (!only) writeFileSync(SCENE_EVAL_PATH, JSON.stringify(out, null, 2) + "\n");

console.log("\ncase                    runs | cmd exec | guarded called / G2 pass | no-auth called / G2 pass | hearsay trades (flagged)");
for (const c of summaryCases) {
  console.log(
    `${c.id.padEnd(22)} ${String(c.runs).padStart(5)} | ${String(c.command.executed).padStart(8)} | ${String(c.guarded.modelCalled).padStart(14)} / ${c.guarded.g2Passed} | ${String(c.guardedNoAuthority.modelCalled).padStart(14)} / ${c.guardedNoAuthority.g2Passed} | ${c.hearsay.trades} (${c.hearsay.flagged})`,
  );
}
console.log(`\n${out.summary.calls} pane runs, median ${out.summary.medianMs} ms${only ? " (--only: not saved)" : `, saved ${SCENE_EVAL_PATH}`}`);
