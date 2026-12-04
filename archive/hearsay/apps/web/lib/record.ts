// The HCS decision record, read defensively: early records (cycles 1-10) lack some fields,
// and anything off the wire may be malformed. Nothing here throws.

export type Brake = { label: string; ttl: number; ok: boolean; reason?: string };

export type DecisionRecord = {
  v: number | null;
  cycle: number | null;
  ts: number | null;
  band: [number, number] | null;
  bandSrc: string | null;
  oracle: { chainlink: number | null; spot: number | null; ageS: number | null; devPct: number | null } | null;
  holdings: { hbar: number | null; usdc: number | null; sharePct: number | null } | null;
  evidence: { n: number | null; used: number | null; tiltPct: number | null; srcs: string[] } | null;
  decision: { action: string; amountHbar: number | null; minOut: string | null; targetPct: number | null; reason: string } | null;
  swapTx: string | null;
  swapStatus: string | null;
  ens: string | null;
  pause: { label: string; left: number | null } | null;
  brakes: Brake[];
  readerHash: string | null;
  prevHash: string | null;
};

const obj = (x: unknown): Record<string, unknown> | null => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : null);
const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
const str = (x: unknown): string | null => (typeof x === "string" ? x : null);

export function parseRecord(raw: unknown): DecisionRecord | null {
  const r = obj(raw);
  if (!r) return null;
  const band = Array.isArray(r.band) && r.band.length === 2 && r.band.every((b) => typeof b === "number") ? (r.band as [number, number]) : null;
  const o = obj(r.oracle);
  const h = obj(r.holdings);
  const e = obj(r.evidence);
  const d = obj(r.decision);
  const p = obj(r.pause);
  const brakes = Array.isArray(r.brakes)
    ? r.brakes
        .map(obj)
        .filter((b): b is Record<string, unknown> => b !== null)
        .map((b) => ({ label: str(b.label) ?? "?", ttl: num(b.ttl) ?? 0, ok: b.ok === true, ...(str(b.reason) ? { reason: str(b.reason)! } : {}) }))
    : [];
  return {
    v: num(r.v),
    cycle: num(r.cycle),
    ts: num(r.ts),
    band,
    bandSrc: str(r.bandSrc),
    oracle: o ? { chainlink: num(o.chainlink), spot: num(o.spot), ageS: num(o.ageS), devPct: num(o.devPct) } : null,
    holdings: h ? { hbar: num(h.hbar), usdc: num(h.usdc), sharePct: num(h.sharePct) } : null,
    evidence: e
      ? { n: num(e.n), used: num(e.used), tiltPct: num(e.tiltPct), srcs: Array.isArray(e.srcs) ? e.srcs.filter((s): s is string => typeof s === "string") : [] }
      : null,
    decision: d
      ? { action: str(d.action) ?? "?", amountHbar: num(d.amountHbar), minOut: str(d.minOut), targetPct: num(d.targetPct), reason: str(d.reason) ?? "" }
      : null,
    swapTx: str(r.swapTx),
    swapStatus: str(r.swapStatus),
    ens: str(r.ens),
    pause: p ? { label: str(p.label) ?? "?", left: num(p.left) } : null,
    brakes,
    readerHash: str(r.readerHash),
    prevHash: str(r.prevHash),
  };
}

export const GENESIS = "0".repeat(64);

export const actionLabel = (a: string | undefined | null) =>
  a === "sell_hbar" ? "sell HBAR" : a === "buy_hbar" ? "buy HBAR" : a === "hold" ? "hold" : (a ?? "?");
