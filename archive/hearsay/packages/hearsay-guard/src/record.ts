import { createHash } from "node:crypto";
import type { Band, Decision, Evidence } from "./decider.js";
import { admissible } from "./decider.js";

export const HCS_MAX_BYTES = 1024;
export const GENESIS_HASH = "0".repeat(64);

/** One brake claim as checked this cycle. `ok` means it was honoured (it can only pause). */
export type BrakeLog = { label: string; ttl: number; ok: boolean; reason?: string };

export type DecisionRecord = {
  v: 1;
  cycle: number;
  ts: number;
  /** null when the band could not be read (the cycle then holds: fail closed). */
  band: [number, number] | null;
  bandSrc: string;
  oracle: { chainlink: number; spot: number; ageS: number; devPct: number };
  holdings: { hbar: number; usdc: number; sharePct: number };
  evidence: { n: number; used: number; tiltPct: number; srcs: string[] };
  decision: { action: Decision["action"]; amountHbar: number; minOut: string | null; targetPct: number | null; reason: string };
  swapTx: string | null;
  swapStatus: string | null;
  /** ENS name the band and brakes are read under. */
  ens?: string;
  /** Present when a brake paused this cycle: the label and seconds of pause left. */
  pause?: { label: string; left: number };
  /** Brake claims checked this cycle (at most 3 logged). */
  brakes?: BrakeLog[];
  prevHash: string;
};

export type RecordInput = {
  cycle: number;
  ts: number;
  band: Band | null;
  bandSrc: string;
  chainlink: number;
  spot: number;
  holdings: { hbar: number; usdc: number };
  evidence: Evidence[];
  decision: Decision;
  minOut?: string | null;
  swapTx?: string | null;
  swapStatus?: string | null;
  ens?: string;
  pause?: { label: string; left: number };
  brakes?: BrakeLog[];
};

export const sha256Hex = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

const r = (x: number, dp: number) => Math.round(x * 10 ** dp) / 10 ** dp;

/**
 * Build the compact HCS decision record. `prevJson` is the exact JSON string of the previous
 * record (as submitted); its sha256 is chained in. Throws if the record would exceed 1024 bytes.
 */
export function buildRecord(input: RecordInput, prevJson: string | null): { record: DecisionRecord; json: string; hash: string; bytes: number } {
  const d = input.decision;
  const record: DecisionRecord = {
    v: 1,
    cycle: input.cycle,
    ts: input.ts,
    band: input.band ? [input.band.lo, input.band.hi] : null,
    bandSrc: input.bandSrc.slice(0, 40),
    oracle: { chainlink: r(input.chainlink, 8), spot: r(input.spot, 8), ageS: d.weights.ageS, devPct: d.weights.devPct },
    holdings: { hbar: r(input.holdings.hbar, 4), usdc: r(input.holdings.usdc, 6), sharePct: d.weights.sharePct },
    evidence: {
      n: input.evidence.length,
      used: d.weights.used,
      tiltPct: d.weights.tiltPct,
      srcs: input.evidence.filter(admissible).map((e) => (e.source ?? "?").slice(0, 24)).slice(0, 5),
    },
    decision: {
      action: d.action,
      amountHbar: d.amountHbar,
      minOut: input.minOut ?? (d.minOut !== undefined ? String(d.minOut) : null),
      targetPct: d.weights.targetPct,
      reason: d.reason.slice(0, 120),
    },
    swapTx: input.swapTx ?? null,
    swapStatus: input.swapStatus ?? null,
    ...(input.ens ? { ens: input.ens.slice(0, 64) } : {}),
    ...(input.pause ? { pause: { label: input.pause.label.slice(0, 40), left: input.pause.left } } : {}),
    ...(input.brakes?.length
      ? {
          brakes: input.brakes.slice(0, 3).map((b) => ({
            label: b.label.slice(0, 40),
            ttl: b.ttl,
            ok: b.ok,
            ...(b.reason && b.reason !== "ok" ? { reason: b.reason.slice(0, 24) } : {}),
          })),
        }
      : {}),
    prevHash: prevJson === null ? GENESIS_HASH : sha256Hex(prevJson),
  };
  const json = JSON.stringify(record);
  const bytes = Buffer.byteLength(json, "utf8");
  assertSize(json);
  return { record, json, hash: sha256Hex(json), bytes };
}

export function assertSize(json: string): void {
  const bytes = Buffer.byteLength(json, "utf8");
  if (bytes > HCS_MAX_BYTES) throw new Error(`HCS record is ${bytes} bytes, over ${HCS_MAX_BYTES}`);
}

/** Verify that `next` chains onto `prevJson`. */
export function chainsTo(nextJson: string, prevJson: string | null): boolean {
  const next = JSON.parse(nextJson) as DecisionRecord;
  return next.prevHash === (prevJson === null ? GENESIS_HASH : sha256Hex(prevJson));
}
