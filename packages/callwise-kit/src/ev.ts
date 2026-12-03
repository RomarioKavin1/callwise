// Buyer maths from the spec ("Economics"): Beta(1,1) posterior hit probability and the buyer's EV in HBAR.
//   EV = (1 - p) * (cover + bond - price) - p * price + p * tradeEdge
// With the defaults (price 1.0, cover 0.6, bond 0.6) this is EV = (1-p)*0.2 - p*1.0 + p*tradeEdge.
// `tradeEdge` is what acting on a correct call is worth to the buyer (HBAR); it is an assumption, not data.
// VOID (equal price) refunds everyone and is ignored here.

export type Terms = { price: number; cover: number; bond: number };
export const DEFAULT_TERMS: Terms = { price: 1.0, cover: 0.6, bond: 0.6 };

/** Posterior mean of the hit rate under a Beta(1,1) prior: (hits + 1) / (hits + misses + 2). */
export function posteriorP(hits: number, misses: number): number {
  if (!(hits >= 0) || !(misses >= 0)) throw new Error("hits and misses must be >= 0");
  return (hits + 1) / (hits + misses + 2);
}

/** Buyer EV in HBAR of one call from a seller with hit probability p. */
export function buyerEV(p: number, tradeEdge: number, t: Terms = DEFAULT_TERMS): number {
  if (!(p >= 0 && p <= 1)) throw new Error(`p must be in [0, 1], got ${p}`);
  return (1 - p) * (t.cover + t.bond - t.price) - p * t.price + p * tradeEdge;
}

/** The p at which EV = 0 (the buyer is indifferent). Above it EV < 0 unless tradeEdge is large. */
export function breakEvenP(tradeEdge: number, t: Terms = DEFAULT_TERMS): number {
  const miss = t.cover + t.bond - t.price;
  const denom = miss + t.price - tradeEdge;
  return denom <= 0 ? 1 : Math.min(1, miss / denom);
}

/** Implied confidence of a call: bond / (bond + cover). */
export const impliedConfidence = (bond: number, cover: number): number => (bond + cover > 0 ? bond / (bond + cover) : 0);

/** Wilson score lower bound (z = 1.96), as published to ENS `callwise.wilson`. 0 when n = 0. */
export function wilsonLower(hits: number, n: number, z = 1.96): number {
  if (n <= 0) return 0;
  const p = hits / n;
  const z2 = z * z;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return Math.max(0, (centre - margin) / (1 + z2 / n));
}

export const round4 = (x: number) => Math.round(x * 10_000) / 10_000;
