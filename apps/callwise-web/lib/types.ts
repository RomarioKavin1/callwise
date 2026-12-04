// Shapes the Callwise market API returns (apps/callwise-market/src/api.ts). Times from the API are unix
// seconds unless the field name says ISO; money is HBAR unless the field name says Usd.

/** Settlement result. HIT pays the seller the cover; MISS pays each buyer cover + bond; VOID returns the full price (v2) or the cover (v1). */
export type Result = "hit" | "miss" | "void";

export type OnchainRecord = {
  posted: number;
  hits: number;
  misses: number;
  voids: number;
  unrevealed: number;
  settled: number;
  hitRate: number;
  wilson: number;
};

export type Seller = {
  /** Label under the root, e.g. "momo". */
  name: string;
  /** Full ENS name. */
  ens: string;
  strategy: string;
  /** Run from one of our own accounts (house sellers, or a test seller). */
  house?: boolean;
  /** The seller's record from `sellerStats` on the contract (null if the market could not read it). */
  onchain: OnchainRecord | null;
  priceUsd: number | null;
  priceHbar: number;
  /** Most recent non-void outcomes, newest last. */
  recent?: ("paid" | "refunded")[];
};

export type CallLinks = { post: string | null; reveal: string | null; settle: string | null; ens: string | null };

export type Call = {
  id: string;
  seller: string;
  sellerEns: string | null;
  status: string;
  buyDeadline: number;
  expiry: number;
  priceHbar: number;
  coverHbar: number;
  bondHbar: number;
  buyers: number;
  maxBuyers: number;
  /** The market can sell it (sealed with the market, standard terms). */
  buyable?: boolean;
  links: CallLinks;
  market: string;
  revealAt: string;
};

export type Settlement = Call & {
  callId: string;
  result: Result;
  settledAt: string;
};

export type Stats = {
  revenueHbar: number;
  costHbar: number;
  netHbar: number;
  netUsd: number | null;
  outsideRevenueHbar: number;
  houseRevenueHbar: number;
  outsidePayers: number;
  housePayers: number;
  lines: number;
};

/** "live" came from the API; "demo" is the labelled mock fallback. */
export type Source = "live" | "demo";

export type Sourced<T> = { data: T; source: Source };

export type Board = {
  sellers: Sourced<Seller[]>;
  calls: Sourced<Call[]>;
  settlements: Sourced<Settlement[]>;
  stats: Sourced<Stats>;
  /** Server time of this read, ms. */
  now: number;
  /** The market API this read used and where its URL came from (ENS, or the env fallback). null: none. */
  api: { url: string; source: "ens" | "env" } | null;
  /** HCS topic ids from the API, if live. */
  topics: { calls: string; ledger: string } | null;
};
