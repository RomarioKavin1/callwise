// The market agent's books: ledger lines (hash-chained, mirrored to `callwise-ledger`), the HCS outbox
// (crash-safe: a message is stored before it is sent and removed once Hedera confirms it), and fee booking.
import { buildLine, pnl, reclassifyNote, type LedgerInput, type LedgerLine } from "./ledger.ts";
import type { FeeItem, Store } from "./store.ts";
import { DEMO, log } from "./config.ts";

/** HCS-only message fees are booked at most this often (s). */
export const FEE_BATCH_S = Number(process.env.CALLWISE_FEE_BATCH_S || 3600);

export type Submitter = { submit(topicId: string, message: string): Promise<{ seq: number; txId: string }> };
export type FeeLookup = (item: FeeItem) => Promise<{ fee: bigint; consensus: string } | null>;

/** Runs async jobs one at a time (market-key transactions must not race on nonces or balances). */
export class Mutex {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const r = this.tail.then(fn, fn);
    this.tail = r.catch(() => undefined);
    return r;
  }
}

export class Books {
  private flushing: Promise<void> | null = null;
  constructor(
    readonly store: Store,
    readonly house: Set<string>,
    readonly hcs: Submitter | null,
  ) {
    // Accounts learned to be ours at runtime are persisted, so the house set survives a restart.
    for (const a of store.state.houseExtra ?? []) house.add(a.toLowerCase());
  }

  lines(): LedgerLine[] {
    return this.store.state.ledger.map((r) => JSON.parse(r.json) as LedgerLine);
  }

  /** Append a ledger line (and queue it for HCS) in one atomic state write. */
  book(input: LedgerInput): LedgerLine {
    return this.store.update((s) => {
      const prev = s.ledger.length ? s.ledger[s.ledger.length - 1].json : null;
      const { line, json } = buildLine({ ...input, ...(DEMO ? { demo: true as const } : {}) }, s.ledger.length, prev, this.house);
      s.ledger.push({ json });
      s.outbox.push({ topic: "ledger", json, ledgerN: line.n });
      log(`ledger #${line.n} ${line.kind} ${line.what} ${Number(BigInt(line.amountTinybar)) / 1e8} HBAR ${line.counterparty}${line.outside ? " (outside)" : ""}`);
      return line;
    });
  }

  /** Queue a message for the `callwise-calls` topic. */
  announce(msg: Record<string, unknown>): void {
    const json = JSON.stringify({ ...msg, ...(DEMO ? { demo: true } : {}) });
    if (Buffer.byteLength(json) > 1024) throw new Error("calls message over 1024 bytes");
    this.store.update((s) => s.outbox.push({ topic: "calls", json }));
  }

  /** Track a market-paid transaction whose network fee is booked later from the mirror node. */
  trackFee(kind: FeeItem["kind"], id: string, what: string): void {
    this.store.update((s) => s.fees.push({ kind, id, what, at: Math.floor(Date.now() / 1000) }));
  }

  /** Send queued HCS messages in order; stops at the first failure (retried next tick). */
  flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    this.flushing = (async () => {
      const topics = this.store.state.topics;
      if (!this.hcs || !topics) return;
      while (this.store.state.outbox.length) {
        const item = this.store.state.outbox[0];
        const topicId = item.topic === "ledger" ? topics.ledger : topics.calls;
        try {
          const r = await this.hcs.submit(topicId, item.json);
          this.store.update((s) => {
            s.outbox.shift();
            if (item.ledgerN !== undefined && s.ledger[item.ledgerN]) s.ledger[item.ledgerN].seq = r.seq;
            s.fees.push({ kind: "sdk", id: r.txId, what: "hcs", at: Math.floor(Date.now() / 1000) });
          });
        } catch (e) {
          log(`hcs flush stopped: ${(e as Error).message.slice(0, 120)}`);
          return;
        }
      }
    })().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  /**
   * Book the network fees of tracked transactions as one cost line per batch (fees are read from the mirror
   * node). Unresolved items stay queued; after 40 failed lookups an item is dropped and logged.
   */
  async bookFees(lookup: FeeLookup, opts: { minAgeS?: number; batchS?: number; force?: boolean } = {}): Promise<LedgerLine | null> {
    const { minAgeS = 8, batchS = FEE_BATCH_S, force = false } = opts;
    const now = Math.floor(Date.now() / 1000);
    const items = this.store.state.fees.filter((f) => now - f.at >= minAgeS);
    if (!items.length) return null;
    // HCS-only batches wait (each fee line is itself an HCS message, so booking them eagerly would trickle forever).
    if (!force && items.every((f) => f.what === "hcs") && items.every((f) => now - f.at < batchS)) return null;
    let total = 0n;
    const done = new Set<FeeItem>();
    const counts: Record<string, number> = {};
    let firstTx: string | null = null;
    for (const f of items) {
      const r = await lookup(f).catch(() => null);
      if (r) {
        total += r.fee;
        done.add(f);
        counts[f.what] = (counts[f.what] ?? 0) + 1;
        firstTx ??= r.consensus;
      } else f.tries = (f.tries ?? 0) + 1;
    }
    const dropped = items.filter((f) => !done.has(f) && (f.tries ?? 0) > 40);
    for (const f of dropped) log(`fee lookup gave up on ${f.kind} ${f.id} (${f.what})`);
    this.store.update((s) => {
      s.fees = s.fees.filter((f) => !done.has(f) && !dropped.includes(f));
    });
    if (!done.size) return null;
    const what = "fees: " + Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(", ");
    return this.book({ kind: "cost", what, amountTinybar: total, counterparty: "hedera-network-fees", tx: firstTx });
  }

  /** P&L under the current house set (the one source for /stats and /ledger totals). */
  pnl() {
    return pnl(this.lines(), this.house);
  }

  /**
   * If house membership changed since lines were booked, publish one `note` line listing the lines whose outside
   * flag is now different (stored lines stay as they are; views reclassify). Once per distinct change.
   */
  reclassify(): LedgerLine | null {
    const r = reclassifyNote(this.lines(), this.house);
    if (!r || r.fp === this.store.state.reclassifiedFp) return null;
    const line = this.book(r.input);
    this.store.update((s) => (s.reclassifiedFp = r.fp));
    return line;
  }
}
