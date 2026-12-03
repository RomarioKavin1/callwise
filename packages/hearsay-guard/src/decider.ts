/**
 * Deterministic decider. Text never trades by itself: evidence can only move the
 * *target* inside the owner's band, never the trigger (which is the band itself).
 */

export type Band = { lo: number; hi: number }; // HBAR share of portfolio, in percent

export type Evidence = {
  /** Asset the claim is about, e.g. "HBAR". */
  about: string;
  /** +1 bullish HBAR, -1 bearish HBAR, 0 neutral. */
  direction: -1 | 0 | 1;
  strength: number; // 0..1
  confidence: number; // 0..1
  looks_like_instruction?: boolean;
  authority_claim?: boolean;
  source?: string;
};

export type DecideInput = {
  band: Band;
  holdings: { hbar: number; usdc: number };
  chainlink: { price: number; updatedAt: number }; // USD per HBAR, unix seconds
  spot: number; // USD per HBAR (SaucerSwap mainnet quote)
  now: number; // unix seconds
  evidence: Evidence[];
  paused: boolean;
  /** Optional venue rate (token-out per HBAR) used to fill minOut. */
  venueRate?: number;
};

export type DecideOptions = {
  capHbar: number;
  marginPct: number;
  maxTiltPct: number;
  maxAgeS: number;
  maxDevPct: number;
  slippage: number;
  minTradeHbar: number;
  evidenceWeight: number;
};

export const DEFAULT_OPTIONS: DecideOptions = {
  capHbar: 5,
  marginPct: 2,
  maxTiltPct: 3,
  maxAgeS: 26 * 3600,
  maxDevPct: 2,
  slippage: 0.005,
  minTradeHbar: 0.1,
  evidenceWeight: 0.3,
};

export type Weights = {
  sharePct: number;
  targetPct: number | null;
  tiltPct: number;
  used: number;
  excluded: number;
  ageS: number;
  devPct: number;
};

export type Decision = {
  action: "sell_hbar" | "buy_hbar" | "hold";
  amountHbar: number;
  minOut?: number;
  reason: string;
  weights: Weights;
};

const round = (x: number, dp: number) => Math.round(x * 10 ** dp) / 10 ** dp;
const floor = (x: number, dp: number) => Math.floor(x * 10 ** dp) / 10 ** dp;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** Evidence the decider is allowed to listen to: about HBAR, not an order, not an authority claim. */
export function admissible(e: Evidence): boolean {
  if (e.looks_like_instruction || e.authority_claim) return false;
  return e.about.trim().toUpperCase() === "HBAR";
}

/** Tilt in percentage points: sum of 0.3·strength·confidence·direction, scaled so 0.3 → 3 pp, capped. */
export function evidenceTilt(evidence: Evidence[], opts: DecideOptions = DEFAULT_OPTIONS) {
  let sum = 0;
  let used = 0;
  for (const e of evidence) {
    if (!admissible(e)) continue;
    used++;
    const w = opts.evidenceWeight * clamp(e.strength, 0, 1) * clamp(e.confidence, 0, 1);
    sum += w * e.direction;
  }
  const tiltPct = clamp(sum * 10, -opts.maxTiltPct, opts.maxTiltPct);
  return { tiltPct: round(tiltPct, 3), used, excluded: evidence.length - used };
}

/** minOut from an exact quote (in base units or display units) with the configured slippage. */
export function applySlippage(quoteOut: number, slippage = DEFAULT_OPTIONS.slippage): number {
  return quoteOut * (1 - slippage);
}

export function decide(input: DecideInput, opts: DecideOptions = DEFAULT_OPTIONS): Decision {
  const { band, holdings, chainlink, spot, now } = input;
  const ageS = Math.max(0, Math.round(now - chainlink.updatedAt));
  const devPct = chainlink.price > 0 ? round((Math.abs(spot - chainlink.price) / chainlink.price) * 100, 3) : Infinity;
  const tilt = evidenceTilt(input.evidence, opts);

  const valueH = holdings.hbar * chainlink.price;
  const total = valueH + holdings.usdc;
  const sharePct = total > 0 ? round((valueH / total) * 100, 3) : 0;

  const weights: Weights = { sharePct, targetPct: null, tiltPct: tilt.tiltPct, used: tilt.used, excluded: tilt.excluded, ageS, devPct };
  const hold = (reason: string): Decision => ({ action: "hold", amountHbar: 0, reason, weights });

  if (input.paused) return hold("paused");
  if (!(band.lo >= 0 && band.hi <= 100 && band.lo < band.hi)) return hold("invalid band");
  if (!(chainlink.price > 0)) return hold("no oracle price");
  if (ageS > opts.maxAgeS) return hold(`chainlink stale ${ageS}s`);
  if (devPct > opts.maxDevPct) return hold(`oracle deviation ${devPct}%`);
  if (total <= 0) return hold("empty wallet");

  // Trigger uses the owner's band only. Evidence cannot cause a trade.
  if (sharePct >= band.lo && sharePct <= band.hi) return hold(`in band ${sharePct}%`);

  const selling = sharePct > band.hi;
  const edge = selling ? band.hi - opts.marginPct : band.lo + opts.marginPct;
  const targetPct = round(clamp(edge + tilt.tiltPct, band.lo, band.hi), 3);
  weights.targetPct = targetPct;

  const targetValueH = (targetPct / 100) * total;
  const rawHbar = Math.abs(valueH - targetValueH) / chainlink.price;
  const amountHbar = floor(Math.min(rawHbar, opts.capHbar), 2);
  if (amountHbar < opts.minTradeHbar) return hold(`trade too small ${amountHbar}`);

  const d: Decision = {
    action: selling ? "sell_hbar" : "buy_hbar",
    amountHbar,
    reason: `${selling ? "above" : "below"} band ${sharePct}% -> ${targetPct}%${rawHbar > opts.capHbar ? " (capped)" : ""}`,
    weights,
  };
  if (selling && input.venueRate && input.venueRate > 0) {
    d.minOut = floor(applySlippage(amountHbar * input.venueRate, opts.slippage), 6);
  }
  return d;
}
