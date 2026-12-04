// Crash-safe local state (`.state/state.json`, gitignored, mode 600): written atomically (tmp + rename) after
// every change. Salts live here and nowhere else until the reveal.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Buyer = {
  account: string;
  evm: string;
  paymentTx: string;
  coverTx?: string;
  at: number;
  /** VOID: the market's fee (price - cover) handed back to the buyer. Sent-at guards against double sends. */
  feeBackSentAt?: number;
  feeBackTx?: string;
};

export type CallRec = {
  id: string;
  /** Which CallEscrow the call lives on: 1 = the first contract (ids 0..999, history), 2 = the current one. */
  v?: 1 | 2;
  seller: string; // EVM address, lower-case
  sellerName?: string; // "momo" | "newsy" for house sellers
  commit: string;
  up?: boolean; // house, or sealed by an outside seller; private until revealed
  salt?: string; // house, or sealed by an outside seller; private until revealed
  sealed?: boolean; // an outside seller handed us (up, salt) via POST /calls/:id/seal
  sealedAt?: number;
  why?: string;
  horizon: number;
  postedAt: number;
  expiry: number;
  buyDeadline: number;
  revealDeadline: number;
  /** v2: unknown until the feed prints its first round after `postedAt` (and never set for a VOID with no round). */
  startPrice?: string;
  startRound?: string;
  coverPerBuyer: string;
  bondPerBuyer: string;
  maxBuyers: number;
  postTx?: string;
  buyers: Buyer[];
  revealed?: boolean;
  revealTx?: string;
  settled?: boolean;
  outcome?: "hit" | "miss" | "void";
  endPrice?: string;
  endRound?: string;
  settleTx?: string;
  settlePath?: string;
  settledAt?: number;
  statsWritten?: boolean;
  ensTx?: string;
  hcs: { post?: boolean; cover?: number; reveal?: boolean; settle?: boolean };
  listingBooked?: boolean;
  demo?: boolean;
  /** Set when the market must never sell this call (e.g. "seller is a contract"). */
  notBuyable?: string;
};

/** A seller's call between "salt chosen" and "postCall confirmed". Lets a restart adopt the on-chain call. */
export type PendingPost = { seller: string; sellerName: string; up: boolean; salt: string; commit: string; horizon: number; why: string; at: number; demo?: boolean; tx?: string };

/** An outside seller registered through `POST /sellers/register` (ENS `<label>.<root>`). */
export type OutsideSeller = {
  label: string;
  evm: string; // lower-case
  name: string;
  description: string;
  status: "pending" | "done" | "failed";
  at: number;
  account?: string; // Hedera account id, when the mirror knows the EVM address
  txs: Record<string, string>;
  statsTx?: string;
  error?: string;
};

/**
 * One x402 payment to the market. Persisted as soon as settlement returns (status "pending"), before anything else
 * can throw, so a payment is never lost. Each booking step has its own flag, so a retry never books twice.
 */
export type PaymentRec = {
  callId: string;
  payer: string;
  status: "pending" | "covered" | "refunded" | "refund-failed";
  at: number;
  amountTinybar?: string;
  evm?: string;
  coverTx?: string;
  refundTx?: string;
  error?: string;
  /** completeBuy took this payment (in this or an earlier process). */
  claimedAt?: number;
  /** cover() was sent (the cover may have landed even if the call threw). */
  coverAttemptAt?: number;
  /** A refund transfer was sent (it may have landed even if the call threw). */
  refundAttemptAt?: number;
  revenueBooked?: boolean;
  coverBooked?: boolean;
  refundBooked?: boolean;
};

export type LedgerRow = { json: string; seq?: number; consensus?: string };
export type FeeItem = { kind: "sdk" | "evm"; id: string; what: string; at: number; tries?: number };
export type OutboxItem = { topic: "calls" | "ledger"; json: string; ledgerN?: number };

export type State = {
  v: 1;
  topics?: { calls: string; ledger: string; createTx?: string[] };
  ledger: LedgerRow[];
  calls: Record<string, CallRec>;
  pending: PendingPost[];
  payments: Record<string, PaymentRec>;
  sellers: Record<string, { nextPostAt: number; lastPostAt?: number }>;
  outbox: OutboxItem[];
  fees: FeeItem[];
  /** v1 sync cursor (number of v1 calls seen). Frozen once `v1Frozen` is set. */
  syncedCallCount: number;
  outsideSellers: Record<string, OutsideSeller>;
  /** v2 sync cursor: the next v2 call id to look at (ids start at 1000). */
  syncedNextId?: number;
  /** Set at the v2 cut-over, after one last v1 catch-up: v1 is history from here on (open v1 calls still settle). */
  v1Frozen?: boolean;
  /** Seller labels whose ENS stats were rewritten from the v2 contract at the cut-over, keyed by contract id. */
  ensStatsFor?: Record<string, string[]>;
  /** Accounts learned to be ours at runtime (e.g. test buyers created by a house account). Part of the house set. */
  houseExtra?: string[];
  /** Fingerprint of the last published ledger reclassification (so each change is published once). */
  reclassifiedFp?: string;
};

export const emptyState = (): State => ({ v: 1, ledger: [], calls: {}, pending: [], payments: {}, sellers: {}, outbox: [], fees: [], syncedCallCount: 0, outsideSellers: {} });

export class Store {
  readonly path: string | null;
  state: State;
  /** `dir = null` keeps state in memory only (tests). */
  constructor(dir: string | null) {
    this.path = dir === null ? null : join(dir, "state.json");
    if (dir !== null) mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.state = this.path && existsSync(this.path) ? { ...emptyState(), ...(JSON.parse(readFileSync(this.path, "utf8")) as State) } : emptyState();
  }
  save(): void {
    if (!this.path) return;
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 1) + "\n", { mode: 0o600 });
    renameSync(tmp, this.path);
  }
  /** Mutate and persist. */
  update<T>(fn: (s: State) => T): T {
    const r = fn(this.state);
    this.save();
    return r;
  }
}

