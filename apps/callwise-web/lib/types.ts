// Shapes the Callwise API returns. Times are ISO-8601 strings; money is in USD.

export type Outcome = "paid" | "refunded";

export type Seller = {
  /** ENS name; the track record lives in its text records. */
  ens: string;
  /** Share of settled calls that were right, 0..1. */
  hitRate: number;
  /** Calls settled so far. */
  settled: number;
  /** Price of one call, USD. */
  priceUsd: number;
  /** Most recent outcomes, newest last. */
  recent?: Outcome[];
};

export type Call = {
  id: string;
  seller: string;
  /** e.g. "HBAR/USD" */
  market: string;
  priceUsd: number;
  sealedAt: string;
  revealAt: string;
  /** Hedera transaction id of the seal, if known. */
  sealTx?: string;
  buyers?: number;
};

export type Settlement = {
  id: string;
  callId: string;
  seller: string;
  market: string;
  outcome: Outcome;
  amountUsd: number;
  settledAt: string;
  /** Hedera transaction id of the settlement. */
  txId?: string;
};

export type Stats = {
  callsSettled: number;
  hitRate: number;
  paidUsd: number;
  refundedUsd: number;
  sellers: number;
};

/** "live" came from the API; "demo" is the labelled mock fallback. */
export type Source = "live" | "demo";

export type Sourced<T> = { data: T; source: Source };

export type Board = {
  sellers: Sourced<Seller[]>;
  calls: Sourced<Call[]>;
  settlements: Sourced<Settlement[]>;
  stats: Sourced<Stats>;
};
