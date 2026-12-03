import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrakeLog } from "@hearsay/guard";
import type { EnsPort } from "./band.js";

/** A pending brake claim: the web page (later) or a human (now) says "I took g-xxxx". Untrusted until verified. */
export type BrakeClaim = { label: string; guest?: string; claimedAt?: number };

/** Persisted in the worker state. A brake can only ever set `pausedUntil`. */
export type BrakeState = {
  /** Labels already honoured; a second claim of the same label is a replay. */
  used: string[];
  /** Unix seconds until which the worker stays paused. */
  pausedUntil?: number;
  pausedBy?: string;
  /** Unix seconds of the last honoured brake (for the cooldown). */
  honouredAt?: number;
};

export const DEFAULT_COOLDOWN_S = 600;

export const BRAKES_PATH = join(process.env.HEARSAY_DATA_DIR || join(dirname(fileURLToPath(import.meta.url)), ".."), ".brakes.json");

/** $HEARSAY_BRAKE_COOLDOWN_S (whole seconds >= 0), else 600. */
export function cooldownFromEnv(raw = process.env.HEARSAY_BRAKE_COOLDOWN_S): number {
  return raw && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : DEFAULT_COOLDOWN_S;
}

/** Read the queue file (missing or malformed means no claims; a bad queue must never stop a cycle from logging). */
export function readBrakeQueue(path = BRAKES_PATH): BrakeClaim[] {
  if (!existsSync(path)) return [];
  try {
    const v = JSON.parse(readFileSync(path, "utf8"));
    return Array.isArray(v) ? v.filter((c) => c && typeof c.label === "string") : [];
  } catch {
    return [];
  }
}

/** Remove the claims that were processed this cycle, keep anything added meanwhile. */
export function drainBrakeQueue(processed: string[], path = BRAKES_PATH): void {
  if (!existsSync(path) || processed.length === 0) return;
  const left = readBrakeQueue(path).filter((c) => !processed.includes(c.label));
  writeFileSync(path, JSON.stringify(left, null, 2) + "\n");
}

export type BrakeOutcome = {
  paused: boolean;
  /** Set when paused by a brake: the label and seconds left. */
  pause?: { label: string; left: number };
  logs: BrakeLog[];
  state: BrakeState;
};

/**
 * Check pending claims against ENS and the persisted state. The only output that affects trading is
 * `paused`: this function never sees the band, holdings or the agent, so a brake cannot trade or move the band.
 */
export async function checkBrakes(
  ens: Pick<EnsPort, "verifyBrake"> | null,
  claims: BrakeClaim[],
  prev: BrakeState | undefined,
  now: number,
  cooldownS: number,
  log: (s: string) => void = () => {},
): Promise<BrakeOutcome> {
  const state: BrakeState = { used: [...(prev?.used ?? [])], ...(prev?.pausedUntil ? { pausedUntil: prev.pausedUntil, pausedBy: prev.pausedBy } : {}), ...(prev?.honouredAt ? { honouredAt: prev.honouredAt } : {}) };
  const logs: BrakeLog[] = [];
  const seen = new Set<string>();
  for (const c of claims) {
    if (seen.has(c.label)) continue;
    seen.add(c.label);
    if (!ens) {
      logs.push({ label: c.label, ttl: 0, ok: false, reason: "no-ens" });
      continue;
    }
    let v: { ok: boolean; reason: string; ttl: number };
    try {
      v = await ens.verifyBrake(c.label, new Set(state.used));
    } catch (e) {
      // Can't verify -> not honoured. (Fail closed for brakes means "don't pause on an unverified claim".)
      v = { ok: false, reason: "verify-failed", ttl: 0 };
      log(`brake ${c.label}: verify failed: ${e instanceof Error ? e.message : e}`);
    }
    if (v.ok && state.honouredAt !== undefined && now - state.honouredAt < cooldownS) {
      const wait = cooldownS - (now - state.honouredAt);
      log(`brake ${c.label}: valid on ENS but ignored, cooldown ${wait}s left (cooldown ${cooldownS}s)`);
      logs.push({ label: c.label, ttl: v.ttl, ok: false, reason: "cooldown" });
      continue;
    }
    logs.push({ label: c.label, ttl: v.ttl, ok: v.ok, ...(v.ok ? {} : { reason: v.reason }) });
    if (v.ok) {
      state.used.push(c.label);
      state.honouredAt = now;
      state.pausedUntil = Math.max(state.pausedUntil ?? 0, now + v.ttl);
      state.pausedBy = c.label;
      log(`brake ${c.label}: HONOURED, ttl ${v.ttl}s, paused until ${state.pausedUntil}; cooldown ${cooldownS}s starts`);
    } else {
      log(`brake ${c.label}: refused (${v.reason}, ttl ${v.ttl}s)`);
    }
  }
  // ENS is the source of truth for an active pause: re-check the honoured brake on-chain each cycle, so the
  // pause ends when the subname expires on Sepolia, not when the local clock (which can lag block time) says so.
  // The local deadline stays as an upper bound. If ENS can't be reached, keep pausing until that deadline
  // (pausing is the safe direction).
  if (state.pausedUntil !== undefined && now < state.pausedUntil && state.pausedBy && ens && !seen.has(state.pausedBy)) {
    try {
      const still = await ens.verifyBrake(state.pausedBy, new Set(state.used.filter((l) => l !== state.pausedBy)));
      if (!still.ok) {
        log(`brake ${state.pausedBy}: pause ended on ENS (${still.reason}, ttl ${still.ttl}s)`);
        state.pausedUntil = now;
      }
    } catch {
      /* keep the local deadline */
    }
  }
  if (state.pausedUntil !== undefined && now >= state.pausedUntil) {
    delete state.pausedUntil;
    delete state.pausedBy;
  }
  const paused = state.pausedUntil !== undefined && now < state.pausedUntil;
  return {
    paused,
    ...(paused ? { pause: { label: state.pausedBy ?? "?", left: state.pausedUntil! - now } } : {}),
    logs,
    state,
  };
}
