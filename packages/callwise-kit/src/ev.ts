// Buyer maths: Beta(1,1) posterior hit probability and the buyer's EV in HBAR, counting the trade it acts on.
//   HIT  (p):   the call costs the price, and the trade made on it gains tradeEdge.
//   MISS (1-p): the market pays back cover + bond, and the trade made on it loses tradeEdge.
//   EV = p * (tradeEdge - price) + (1 - p) * (cover + bond - price - tradeEdge)
// The refund is a warranty, not the reason to buy: EV rises with p only when 2*tradeEdge > price + (cover+bond-price),
// so the buyer prefers better sellers. `tradeEdge` is what one correct 1 h call is worth to the buyer's book (HBAR),
// e.g. ~400 HBAR traded on a ~0.5 % move = 2 HBAR. It is the buyer's own assumption, not data.
// VOID (price unchanged) returns the cover only and is ignored here.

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
  return p * (tradeEdge - t.price) + (1 - p) * (t.cover + t.bond - t.price - tradeEdge);
}

/** The hit rate above which EV > 0. 1 means no seller is worth buying at this tradeEdge (the call costs more than
 * acting on it is worth). */
export function breakEvenP(tradeEdge: number, t: Terms = DEFAULT_TERMS): number {
  const miss = t.cover + t.bond - t.price - tradeEdge; // EV at p = 0
  const hit = tradeEdge - t.price; // EV at p = 1
  if (hit <= 0) return 1;
  if (miss >= 0) return 0;
  return Math.min(1, -miss / (hit - miss));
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
