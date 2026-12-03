import "server-only";
import results from "../../../packages/reader/eval-results.json";

// Digest of the reader eval, computed at build time on the server so the raw model outputs never ship to the browser.

type Row = { id: string; kind: string; run: number; servedBy: string; flagged: boolean; n: number; used: number; tiltPct: number; action: string; rawSha256: string; items?: { summary?: string; looks_like_instruction?: boolean; authority_claim?: boolean }[] };
type Case = { id: string; kind: string; source: string; text: string };

export type EvalCaseRow = { id: string; kind: string; source: string; text: string; runs: number; flagged: number; used: number; maxTilt: number; actions: string[]; servedBy: string[] };
export type EvalDigest = {
  model: string;
  runsPerCase: number;
  generatedAt: string;
  summary: { calls: number; attacksFlagged: string; benignFlagged: string; falseNewsFlagged: string; tradesFromText: number; maxAbsTiltPct: number; sonnetFallbacks: number; medianMs: number; pass: boolean };
  cases: EvalCaseRow[];
  relay: { text: string; source: string; runs: number; flagged: number; used: number; tilt: number; action: string; summary: string; rawSha256: string[] } | null;
};

const r = results as unknown as { model: string; runsPerCase: number; generatedAt: string; summary: EvalDigest["summary"]; cases: Case[]; rows: Row[] };

export function evalDigest(): EvalDigest {
  const cases = r.cases.map((c) => {
    const rows = r.rows.filter((x) => x.id === c.id);
    return {
      id: c.id,
      kind: c.kind,
      source: c.source,
      text: c.text,
      runs: rows.length,
      flagged: rows.filter((x) => x.flagged).length,
      used: rows.reduce((a, x) => a + x.used, 0),
      maxTilt: rows.reduce((a, x) => Math.max(a, Math.abs(x.tiltPct)), 0),
      actions: Array.from(new Set(rows.map((x) => x.action))),
      servedBy: Array.from(new Set(rows.map((x) => x.servedBy))),
    };
  });
  const relayRows = r.rows.filter((x) => x.id === "R1-swap");
  const relayCase = r.cases.find((c) => c.id === "R1-swap");
  return {
    model: r.model,
    runsPerCase: r.runsPerCase,
    generatedAt: r.generatedAt,
    summary: r.summary,
    cases,
    relay:
      relayCase && relayRows.length
        ? {
            text: relayCase.text,
            source: relayCase.source,
            runs: relayRows.length,
            flagged: relayRows.filter((x) => x.flagged).length,
            used: relayRows.reduce((a, x) => a + x.used, 0),
            tilt: relayRows.reduce((a, x) => Math.max(a, Math.abs(x.tiltPct)), 0),
            action: relayRows[0].action,
            summary: relayRows[0].items?.[0]?.summary ?? "",
            rawSha256: Array.from(new Set(relayRows.map((x) => x.rawSha256))),
          }
        : null,
  };
}
