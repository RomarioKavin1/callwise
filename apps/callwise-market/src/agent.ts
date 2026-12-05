// The Callwise market agent: house sellers (momo, newsy), outside sellers (seal + ENS registration), chain sync,
// and the 60 s settle loop.
// Idempotent and crash-safe: every step re-reads the call on-chain before acting, and local state is saved
// after each step (salts are stored before postCall is sent, so a crash can't lose a reveal).
import { randomBytes } from "node:crypto";
import { hexlify, type Signer, Wallet } from "ethers";
import { AUTOPOST, DEMO, ECON, HORIZON_S, MIN_HORIZON_S, OUTSIDE_REVEAL_BACKSTOP_S, POST_INTERVAL_S, REVEAL_GRACE_S, SETTLE_BACKSTOP_S, SETTLE_GRACE_S, agent, houseSet, log, publicX402, type Agent } from "./config.ts";
import { Books, Mutex } from "./market.ts";
import { Escrow, getRound, latestRound, loadDeployment, loadDeploymentV1, recentPrices, revertName, type ChainCall } from "./escrow.ts";
import { Hedera, evmTxFee, mirror, provider, sdkKey, sdkTxFee } from "./hedera.ts";
import { planSettle, startRoundSoFar } from "./settlePath.ts";
import { chooseSettle } from "./settlePathV1.ts";
import { commitOf, momo, newsy } from "./strategy.ts";
import { proofString, sellerRecord } from "./stats.ts";
import { Store, type CallRec, type OutsideSeller } from "./store.ts";
import { ensModule, invalidateEnsCache, writeSellerStats } from "./ens.ts";
import { REGISTER_PER_DAY, isRejection, parseSealBody, registrationLimitHit, settledCallsWithBuyers, termsProblem, validateRegister, verifySeal, type Rejection } from "./outside.ts";
import { completeBuy, findRefundOnMirror, recordPaid, refundVoidFees, retryRefunds, type BuyDeps } from "./buy.ts";
import { resolveEvm, type Payment } from "./payer.ts";
import { TESTNET } from "./config.ts";

export const SELLER_NAMES = ["momo", "newsy"] as const;
export type SellerName = (typeof SELLER_NAMES)[number];
const STRATEGY = { momo, newsy } as const;
const ROUNDS = Number(process.env.CALLWISE_ROUNDS || 6);
const now = () => Math.floor(Date.now() / 1000);

type Seller = { agent: Agent; signer: Signer; mutex: Mutex };

/**
 * A read right after a write can reach a JSON-RPC node that has not seen the new call yet (it reverts `UnknownCall()`).
 * Retry a few times before giving up.
 */
export async function readWhenIndexed<T>(read: () => Promise<T>, tries = 4, waitMs = Number(process.env.CALLWISE_INDEX_WAIT_MS || 3000)): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await read();
    } catch (e) {
      if (i >= tries || !/UnknownCall/.test(String((e as Error)?.message ?? e))) throw e;
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}

export class CallwiseAgent {
  readonly market: Agent;
  readonly hedera: Hedera;
  readonly books: Books;
  readonly marketSigner: Signer;
  readonly marketMutex = new Mutex();
  readonly sellers: Record<SellerName, Seller>;
  private escrowCache: Escrow | null = null;
  private escrowV1Cache: Escrow | null | undefined;
  private ticking = false;
  private ensRefreshAt = 0;

  constructor(readonly store: Store) {
    this.market = agent("MARKET");
    this.hedera = new Hedera(this.market);
    this.books = new Books(store, houseSet(), this.hedera);
    this.marketSigner = new Wallet("0x" + sdkKey(this.market).toStringRaw(), provider);
    const mk = (a: Agent): Seller => ({ agent: a, signer: new Wallet("0x" + sdkKey(a).toStringRaw(), provider), mutex: new Mutex() });
    this.sellers = { momo: mk(agent("MOMO")), newsy: mk(agent("NEWSY")) };
  }

  /** The current escrow (CallEscrow v2) once packages/callwise-contracts is deployed (re-checked until it appears). */
  escrow(): Escrow | null {
    if (this.escrowCache) return this.escrowCache;
    const d = loadDeployment();
    if (d) {
      if (d.market && d.market.toLowerCase() !== this.market.evm) throw new Error("deployment's market is not CW_MARKET_EVM");
      this.escrowCache = new Escrow(d);
    }
    return this.escrowCache;
  }
  /** The first escrow (v1, call ids below 1000): history, and settling the v1 calls still open at the cut-over. */
  escrowV1(): Escrow | null {
    if (this.escrowV1Cache === undefined) {
      const d = loadDeploymentV1();
      this.escrowV1Cache = d && d.address.toLowerCase() !== this.escrow()?.address.toLowerCase() ? new Escrow(d) : null;
    }
    return this.escrowV1Cache;
  }
  listingFee(): bigint {
    const lf = this.escrow()?.deployment.listingFee;
    return lf !== undefined ? BigInt(lf) : ECON.listingFee;
  }
  topics() {
    return this.store.state.topics ?? null;
  }
  proof(): string {
    const t = this.topics();
    return proofString(this.escrow()?.contractId ?? "pending", { calls: t?.calls ?? "pending", ledger: t?.ledger ?? "pending" });
  }

  /** Create `callwise-calls` and `callwise-ledger` on first run (market key is admin and submit key). */
  async ensureTopics(): Promise<{ calls: string; ledger: string }> {
    const t = this.topics();
    if (t) return t;
    const calls = await this.hedera.createTopic("callwise-calls");
    const ledger = await this.hedera.createTopic("callwise-ledger");
    for (const id of [calls.topicId, ledger.topicId]) if (id === process.env.HCS_TOPIC_ID) throw new Error("topic clash with Hearsay");
    this.store.update((s) => {
      s.topics = { calls: calls.topicId, ledger: ledger.topicId, createTx: [calls.txId, ledger.txId] };
    });
    this.books.trackFee("sdk", calls.txId, "topic-create");
    this.books.trackFee("sdk", ledger.txId, "topic-create");
    log(`topics created: calls ${calls.topicId}, ledger ${ledger.topicId}`);
    return this.store.state.topics!;
  }

  // ---------------------------------------------------------------- house sellers

  /** One seller posts a sealed call. Returns the call id. */
  async post(name: SellerName): Promise<CallRec> {
    const escrow = this.escrow();
    if (!escrow) throw new Error("contract not deployed yet");
    const s = this.sellers[name];
    if (HORIZON_S < MIN_HORIZON_S) throw new Error(`CallEscrow v2 needs a horizon of at least ${MIN_HORIZON_S} s (CALLWISE_DEMO_HORIZON is ${HORIZON_S})`);
    return s.mutex.run(async () => {
      const prices = await recentPrices(ROUNDS);
      const { up, why } = STRATEGY[name](prices);
      const salt = hexlify(randomBytes(32));
      const commit = commitOf(s.agent.evm, up, salt);
      const pending = { seller: s.agent.evm, sellerName: name, up, salt, commit, horizon: HORIZON_S, why, at: now(), ...(DEMO ? { demo: true } : {}) };
      this.store.update((st) => st.pending.push(pending)); // salt saved before the tx is sent
      const { id } = await escrow.postCall(s.signer, commit, HORIZON_S, ECON.cover, ECON.bond, ECON.maxBuyers, this.listingFee()).then(async (r) => {
        this.store.update((st) => {
          const p = st.pending.find((x) => x.commit === commit);
          if (p) p.tx = r.hash;
        });
        return r;
      });
      // The call is on-chain now: schedule the next post before anything else can fail, so a slow read below never
      // makes the seller post twice (the sync loop adopts the call from chain if this read gives up).
      this.store.update((st) => {
        st.sellers[name] = { lastPostAt: now(), nextPostAt: now() + POST_INTERVAL_S };
      });
      const rec = await this.adopt(await readWhenIndexed(() => escrow.getCall(id)));
      log(`${name} posted call #${id} (${HORIZON_S}s${DEMO ? ", DEMO" : ""})`);
      return rec;
    });
  }

  /**
   * Record a call seen on-chain (ours or anyone's). Books the listing fee once and announces house posts.
   * `v` is the contract it lives on. A v2 call has no start price yet: it is the first feed round after posting.
   */
  private async adopt(cc: ChainCall, v: 1 | 2 = 2): Promise<CallRec> {
    const id = cc.id.toString();
    // v1 snapshots the start at posting; v2 sets it at settlement (0 until then, and for a VOID with no round).
    const start = v === 1 || cc.startRound !== 0n ? { startPrice: cc.startPrice.toString(), startRound: cc.startRound.toString() } : {};
    const pend = this.store.state.pending.find((p) => p.commit.toLowerCase() === cc.commit.toLowerCase() && p.seller === cc.seller);
    const rec = this.store.update((st) => {
      const existing = st.calls[id];
      const r: CallRec = existing ?? {
        id,
        v,
        seller: cc.seller,
        commit: cc.commit,
        horizon: cc.horizon,
        postedAt: cc.postedAt,
        expiry: cc.expiry,
        buyDeadline: cc.buyDeadline,
        revealDeadline: cc.revealDeadline,
        ...start,
        coverPerBuyer: cc.coverPerBuyer.toString(),
        bondPerBuyer: cc.bondPerBuyer.toString(),
        maxBuyers: cc.maxBuyers,
        buyers: [],
        hcs: {},
      };
      const houseName = SELLER_NAMES.find((n) => this.sellers[n].agent.evm === cc.seller);
      if (houseName && !r.sellerName) r.sellerName = houseName;
      if (cc.outcome !== "open" && !r.settled) {
        Object.assign(r, { settled: true, outcome: cc.outcome, ...start, endPrice: cc.endPrice.toString(), endRound: cc.endRound.toString(), revealed: cc.revealed, up: cc.revealed ? cc.up : r.up, settledAt: now() });
      }
      if (pend) {
        Object.assign(r, { sellerName: pend.sellerName, up: pend.up, salt: pend.salt, why: pend.why, postTx: pend.tx, demo: pend.demo });
        st.pending = st.pending.filter((p) => p !== pend);
      }
      st.calls[id] = r;
      return r;
    });
    if (!rec.listingBooked) {
      this.books.book({ kind: "revenue", what: `listing fee call #${id}`, amountTinybar: this.listingFee(), counterparty: cc.seller, tx: rec.postTx ?? null, callId: id });
      this.store.update((st) => (st.calls[id].listingBooked = true));
    }
    if (!rec.hcs.post) {
      this.books.announce({ t: "post", callId: id, seller: rec.sellerName ?? cc.seller, commit: cc.commit, horizon: cc.horizon, expiry: cc.expiry, startPrice: rec.startPrice ?? null, tx: rec.postTx ?? null });
      this.store.update((st) => (st.calls[id].hcs.post = true));
    }
    return this.store.state.calls[id];
  }

  /**
   * Pick up calls posted on the current contract (v2) since the last sync (also adopts a house call whose post
   * crashed before it was saved).
   *
   * Cut-over from v1: the first time this runs against v2 with a store that has v1 history, every call already in
   * the store is marked v1, the v1 contract is read one last time (so a v1 call posted while the market was down is
   * not lost), and v1 is frozen: nothing new is taken from it. v1 calls stay in the store as history, and the ones
   * still open are settled on the v1 contract by `settleOne`.
   */
  async sync(): Promise<void> {
    const escrow = this.escrow();
    if (!escrow) return;
    if (!this.store.state.v1Frozen) {
      this.store.update((st) => {
        for (const r of Object.values(st.calls)) r.v ??= 1;
      });
      const v1 = this.escrowV1();
      if (v1 && this.store.state.syncedCallCount > 0) {
        const count = Number(await v1.callCount());
        for (let i = this.store.state.syncedCallCount; i < count; i++) {
          await this.adopt(await v1.getCall(BigInt(i)), 1);
          this.store.update((st) => (st.syncedCallCount = i + 1));
        }
        const open = Object.values(this.store.state.calls).filter((r) => r.v === 1 && !r.settled).length;
        log(`cut-over to CallEscrow v2 ${escrow.contractId}: ${count} v1 calls kept as history, ${open} still open (settled on v1 ${v1.contractId})`);
      }
      this.store.update((st) => (st.v1Frozen = true));
    }
    const next = Number(await escrow.nextCallId());
    for (let i = this.store.state.syncedNextId ?? Number(escrow.firstCallId); i < next; i++) {
      const cc = await escrow.getCall(BigInt(i));
      const known = this.store.state.calls[String(i)];
      if (!known || !known.listingBooked || !known.hcs.post || !known.sellerName || (!known.settled && cc.outcome !== "open")) await this.adopt(cc, 2);
      this.store.update((st) => (st.syncedNextId = i + 1));
    }
    // A pending post older than 10 min with no matching call never landed: drop it.
    this.store.update((st) => {
      st.pending = st.pending.filter((p) => now() - p.at < 600);
    });
  }

  /**
   * Show a running v2 call's start price as soon as the feed prints its first round after posting. Display only:
   * the contract proves the start round at settlement, and the settled record takes its values from the chain.
   */
  async fillStartPrices(): Promise<void> {
    const open = Object.values(this.store.state.calls).filter((r) => r.v !== 1 && !r.settled && !r.startRound);
    if (!open.length) return;
    const latest = await latestRound();
    for (const r of open) {
      const s = await startRoundSoFar(r.postedAt, latest, getRound);
      // A first round that lands after expiry is not a start price: that call settles VOID.
      if (!s || s.answer === undefined || s.updatedAt > r.expiry) continue;
      this.store.update((st) => Object.assign(st.calls[r.id], { startPrice: s.answer!.toString(), startRound: s.roundId.toString() }));
    }
  }

  /**
   * After the cut-over, rewrite every seller's ENS stats (and `callwise.proof`) from the v2 contract once, so ENS
   * does not keep showing a v1 record next to a v2 proof. Retried at most every 10 min until each name is written.
   */
  async refreshEnsStats(): Promise<void> {
    const escrow = this.escrow();
    const st = this.store.state;
    if (!escrow || !st.v1Frozen || !(st.syncedCallCount > 0) || Date.now() < this.ensRefreshAt) return;
    const done = st.ensStatsFor?.[escrow.contractId] ?? [];
    const todo: [string, string][] = [
      ...SELLER_NAMES.map((n): [string, string] => [n, this.sellers[n].agent.evm]),
      ...Object.values(st.outsideSellers ?? {}).filter((o) => o.status === "done").map((o): [string, string] => [o.label, o.evm]),
    ].filter(([label]) => !done.includes(label));
    for (const [label, evm] of todo) {
      const w = await this.writeStats(label, evm);
      if (!w) {
        this.ensRefreshAt = Date.now() + 600_000;
        return;
      }
      this.store.update((s) => ((s.ensStatsFor ??= {})[escrow.contractId] = [...(s.ensStatsFor[escrow.contractId] ?? []), label]));
    }
  }

  async autopost(): Promise<void> {
    if (!AUTOPOST || !this.escrow()) return;
    for (const [i, name] of SELLER_NAMES.entries()) {
      const s = this.store.state.sellers[name];
      if (!s) {
        // stagger: momo now, newsy half an interval later
        this.store.update((st) => (st.sellers[name] = { nextPostAt: now() + Math.floor((i * POST_INTERVAL_S) / 2) }));
        continue;
      }
      if (now() >= s.nextPostAt) {
        try {
          await this.post(name);
        } catch (e) {
          log(`${name} post failed: ${(e as Error).message.slice(0, 160)}`);
          this.store.update((st) => (st.sellers[name].nextPostAt = now() + 300));
        }
      }
    }
  }

  // ---------------------------------------------------------------- settle loop

  /**
   * Reveal, settle and publish one call. Safe to call repeatedly.
   *
   * v2 rules (v1 calls left open at the cut-over keep the v1 rules and the v1 settle path, on the v1 contract):
   *  - Reveal only from expiry on (the contract reverts earlier). A house seller reveals its own call on the first
   *    tick past expiry; the market reveals a sealed outside call with buyers about a minute later if its seller
   *    has not.
   *  - Settle as soon as the call is revealed and the end round (the price in force at expiry) is provable, with
   *    `settle(id, startRound, endRound)`; `settle(id, 0, endRound)` when no round landed during the call (VOID).
   *  - Policy: the market sends a settle (or a backstop reveal) only for a house call or a call with buyers. An
   *    outside call nobody bought is its seller's job: the seller is the one paid on a HIT. Its outcome is still
   *    recorded here once the seller settles it.
   */
  async settleOne(rec: CallRec): Promise<void> {
    const v1 = rec.v === 1;
    const escrow = v1 ? this.escrowV1() : this.escrow();
    if (!escrow) return;
    const id = BigInt(rec.id);
    let cc = await escrow.getCall(id);
    const t = now();
    if (cc.outcome === "open") {
      // 1. reveal, only once the call has expired, so the direction never leaks early.
      //    House calls: the house seller reveals (its gas). Sealed outside calls: the seller should reveal; if it
      //    hasn't OUTSIDE_REVEAL_BACKSTOP_S after expiry and buyers are in, the market reveals with the sealed salt
      //    (market gas, booked) so the buyers aren't hostage to an offline seller.
      if (!cc.revealed && rec.salt !== undefined && rec.up !== undefined && t >= cc.expiry + (v1 ? 0 : REVEAL_GRACE_S) && t < cc.revealDeadline) {
        const s = rec.sellerName ? this.sellers[rec.sellerName as SellerName] : null;
        const backstop = !s && rec.sealed && cc.buyers.length > 0 && t >= cc.expiry + OUTSIDE_REVEAL_BACKSTOP_S;
        if (s || backstop) {
          const signer = s ? s.signer : this.marketSigner;
          const mutex = s ? s.mutex : this.marketMutex;
          try {
            const hash = await mutex.run(() => escrow.reveal(signer, id, rec.up!, rec.salt!));
            if (!s) this.books.trackFee("evm", hash, "gas");
            this.store.update((st) => (st.calls[rec.id].revealTx = hash));
            log(`call #${rec.id} revealed ${rec.up ? "up" : "down"}${s ? "" : " (market backstop for an outside seller)"}`);
          } catch (e) {
            log(`call #${rec.id} reveal failed: ${revertName(e, escrow.iface)}`);
          }
          cc = await escrow.getCall(id);
        }
      }
      if (cc.revealed && !rec.hcs.reveal) {
        this.books.announce({ t: "reveal", callId: rec.id, seller: rec.sellerName ?? rec.seller, up: cc.up, tx: this.store.state.calls[rec.id].revealTx ?? null });
        this.store.update((st) => {
          st.calls[rec.id].hcs.reveal = true;
          st.calls[rec.id].revealed = true;
          st.calls[rec.id].up = cc.up;
        });
      }
      // 2. settle, about 10 s past expiry (hashio's block time lags)
      if (t < cc.expiry + SETTLE_GRACE_S) return;
      if (!cc.revealed && t < cc.revealDeadline) return; // the seller may still reveal
      const seller = rec.sellerName ? this.sellers[rec.sellerName as SellerName] : undefined;
      // v2 settlement policy: no house seller and no buyers -> the seller settles its own call.
      if (!v1 && !seller && cc.buyers.length === 0) return;
      let send: (signer: Signer) => Promise<string>;
      let path: string;
      if (v1) {
        // v1: the first round at/after expiry, or the latest round when the feed has not moved since expiry.
        let roundId: bigint | null = null;
        if (cc.revealed) {
          const ch = await chooseSettle(cc.expiry, t, await latestRound(), getRound, SETTLE_GRACE_S);
          if (ch.kind === "wait") return;
          roundId = ch.kind === "round" ? ch.roundId : null;
        } // else unrevealed past the deadline: MISS, no feed check
        path = roundId !== null ? `v1 settle(${roundId})` : "v1 settleAtLatest";
        send = (signer) => (roundId !== null ? escrow.settleV1(signer, id, roundId) : escrow.settleAtLatestV1(signer, id));
      } else if (!cc.revealed) {
        path = "settle(0,0) unrevealed"; // past the reveal deadline: MISS, the rounds are ignored
        send = (signer) => escrow.settle(signer, id, 0n, 0n);
      } else {
        const plan = await planSettle(cc, t, await latestRound(), getRound, SETTLE_GRACE_S);
        if (plan.kind === "wait") return;
        if (plan.kind === "stuck") {
          log(`call #${rec.id} cannot be settled yet: ${plan.reason}`);
          return;
        }
        const startRound = plan.kind === "price" ? plan.startRound : 0n;
        path = plan.kind === "price" ? `settle(${startRound},${plan.endRound})` : `settle(0,${plan.endRound}) no round during the call`;
        send = (signer) => escrow.settle(signer, id, startRound, plan.endRound);
      }
      // Settling is permissionless. A house seller settles its own calls and pays the gas (it is the party paid on a
      // HIT). The market settles a call with buyers that has no house seller, or a house call still open
      // SETTLE_BACKSTOP_S after expiry. Only market-paid gas is booked.
      const bySeller = !!seller && t < cc.expiry + SETTLE_BACKSTOP_S;
      const signer = bySeller ? seller!.signer : this.marketSigner;
      const mutex = bySeller ? seller!.mutex : this.marketMutex;
      try {
        const hash = await mutex.run(() => send(signer));
        if (!bySeller) this.books.trackFee("evm", hash, "gas");
        this.store.update((st) => Object.assign(st.calls[rec.id], { settleTx: hash, settlePath: path }));
      } catch (e) {
        const why = revertName(e, escrow.iface);
        if (!why.startsWith("AlreadySettled")) {
          log(`call #${rec.id} ${path} failed: ${why}`);
          return;
        }
      }
      cc = await escrow.getCall(id);
      if (cc.outcome === "open") return;
    }
    // 3. record the outcome, mirror to HCS, write ENS stats (each step once)
    if (!this.store.state.calls[rec.id].settled) {
      // v2 proves the start round at settlement: take it from the chain (none for a VOID with no round, or no reveal).
      const start = v1 ? {} : { startPrice: cc.startRound !== 0n ? cc.startPrice.toString() : undefined, startRound: cc.startRound !== 0n ? cc.startRound.toString() : undefined };
      this.store.update((st) =>
        Object.assign(st.calls[rec.id], { settled: true, outcome: cc.outcome, ...start, endPrice: cc.endPrice.toString(), endRound: cc.endRound.toString(), settledAt: now(), up: cc.revealed ? cc.up : rec.up, revealed: cc.revealed }),
      );
      log(`call #${rec.id} settled: ${cc.outcome.toUpperCase()} (${this.store.state.calls[rec.id].startPrice ?? "no start round"} -> ${cc.endPrice})`);
    }
    const r = this.store.state.calls[rec.id];
    if (!r.hcs.settle) {
      this.books.announce({ t: "settle", callId: r.id, seller: r.sellerName ?? r.seller, up: cc.revealed ? cc.up : null, outcome: cc.outcome, startPrice: r.startPrice ?? null, endPrice: cc.endPrice.toString(), buyers: cc.buyers.length, tx: r.settleTx ?? null });
      this.store.update((st) => (st.calls[rec.id].hcs.settle = true));
    }
    const label = this.statsLabel(r);
    if (!label || r.statsWritten) return;
    // ENS mirrors the current contract's record. A v1 call settled after the cut-over changes nothing there.
    if (v1 && this.escrow()?.version === 2) this.store.update((st) => (st.calls[rec.id].statsWritten = true));
    else await this.writeStats(label, r.seller, rec.id);
  }

  /** Write a seller's on-chain stats to its ENS subname (market key; stats keys only). House or registered outside. */
  async writeStats(name: string, evm: string, callId?: string, extra: { payTo?: string; x402?: string } = {}) {
    const escrow = this.escrow()!;
    const s = await escrow.sellerStats(evm);
    const record = sellerRecord(s, { proof: this.proof(), unrevealedInMisses: true });
    try {
      const w = await writeSellerStats(name, record, extra);
      if (!w) return null; // ENS not set up yet: retried on a later tick
      if (callId) this.store.update((st) => Object.assign(st.calls[callId], { statsWritten: true, ensTx: w.hash }));
      log(`ens stats ${w.name}: wilson ${record.wilson} (${record.hits}/${record.settled}) tx ${w.hash}`);
      return { ...w, record };
    } catch (e) {
      log(`ens stats ${name} failed: ${(e as Error).message.slice(0, 160)}`);
      return null;
    }
  }

  /**
   * Withdraw listing fees from the contract once they reach 1 HBAR (moving our own money: gas only). After the
   * cut-over, whatever v1 still holds (0.3 HBAR or more) is collected once its last call has settled.
   */
  async withdrawFees(): Promise<void> {
    const escrow = this.escrow();
    if (!escrow) return;
    const v1 = this.store.state.v1Frozen && !Object.values(this.store.state.calls).some((r) => r.v === 1 && !r.settled) ? this.escrowV1() : null;
    for (const [e, min] of [[escrow, 100_000_000n], [v1, 30_000_000n]] as const) {
      if (!e) continue;
      const fees = await e.marketFees();
      if (fees < min) continue;
      const hash = await this.marketMutex.run(() => e.withdrawMarketFees(this.marketSigner));
      this.books.trackFee("evm", hash, "gas");
      log(`withdrew ${Number(fees) / 1e8} HBAR of listing fees from ${e.contractId} (${hash})`);
    }
  }

  // ---------------------------------------------------------------- outside sellers

  /** The ENS label of a registered outside seller (by EVM address), or undefined. */
  outsideLabel(evm: string): string | undefined {
    const e = evm.toLowerCase();
    return Object.values(this.store.state.outsideSellers ?? {}).find((o) => o.status === "done" && o.evm === e)?.label;
  }
  /** The ENS label the market writes stats to for this call's seller (house name or registered outside label). */
  statsLabel(r: CallRec): string | undefined {
    return r.sellerName ?? this.outsideLabel(r.seller);
  }

  /**
   * `POST /calls/:id/seal`: an outside seller hands the market its (up, salt). Verified against the on-chain call
   * (signer == seller, commit matches) and stored like a house salt: private, persisted, never served. Idempotent.
   */
  async seal(callId: string, body: unknown): Promise<Rejection | { callId: string; sealed: true; already: boolean; buyable: boolean; problem: string | null }> {
    const escrow = this.escrow();
    if (!escrow) return { status: 503, error: "contract not deployed yet" };
    if (!/^\d{1,9}$/.test(callId)) return { status: 400, error: "bad call id" };
    const b = parseSealBody(body);
    if (isRejection(b)) return b;
    if (!(await escrow.exists(BigInt(callId)))) return { status: 404, error: "unknown call" };
    const cc = await escrow.getCall(BigInt(callId));
    const bad = verifySeal(callId, b, cc);
    if (bad) return bad;
    if (cc.outcome !== "open") return { status: 409, error: `call is settled (${cc.outcome})` };
    if (!this.store.state.calls[callId]) await this.adopt(cc); // posted moments ago: don't wait for the next sync
    const rec = this.store.state.calls[callId];
    // A contract seller could refuse the HIT payout (or burn gas in its receive hook) and grief settlement for the
    // buyers: the market never sells its calls. EOAs (and Hedera accounts) have no code.
    if (!rec.sellerName && rec.notBuyable === undefined) {
      let contract: boolean;
      try {
        contract = await this.sellerIsContract(cc.seller);
      } catch {
        return { status: 503, error: "could not check the seller address on-chain; retry the seal" };
      }
      if (contract) {
        this.store.update((st) => (st.calls[callId].notBuyable = "seller is a contract"));
        log(`call #${callId}: seller ${cc.seller} is a contract; not buyable`);
      }
    }
    const already = rec.salt !== undefined && rec.up !== undefined;
    if (!already) {
      this.store.update((st) => Object.assign(st.calls[callId], { up: b.up, salt: b.salt, sealed: true, sealedAt: now() }));
      log(`call #${callId} sealed by outside seller ${cc.seller}`);
    }
    const problem = this.store.state.calls[callId].notBuyable ?? (rec.sellerName ? null : termsProblem(rec));
    const t = now();
    return { callId, sealed: true, already, buyable: !problem && t < rec.buyDeadline && rec.buyers.length < rec.maxBuyers, problem };
  }

  /** Does `evm` have contract code (eth_getCode via hashio)? Throws when the RPC can't be read. */
  async sellerIsContract(evm: string): Promise<boolean> {
    const code = await provider.getCode(evm);
    return typeof code === "string" && code !== "0x" && code !== "0x0";
  }

  /** The callwise-ens module (null until ENS is set up). A method so tests can stub it. */
  loadEns() {
    return ensModule();
  }

  private registering = false;

  /**
   * `POST /sellers/register`: create `<label>.<root>` for an outside seller with the root owner key (pitch roles to
   * the seller's EVM address, stats roles to the market key, initial description, listed in `callwise.sellers`),
   * then write its first stats + x402 endpoint with the market key. One registration at a time.
   * Resolves when ENS is done; `progress` lets the API answer early (202) while it keeps running.
   */
  async registerOutside(body: unknown): Promise<Rejection | { started: Promise<OutsideSeller>; label: string }> {
    if (this.registering) return { status: 429, error: "another registration is in progress; retry in a minute" };
    this.registering = true; // before the first await: two requests can't both get past this line
    let handedOff = false;
    try {
      const r = await this.startRegistration(body);
      handedOff = !isRejection(r) && r.async;
      return isRejection(r) ? r : { label: r.label, started: r.started };
    } finally {
      if (!handedOff) this.registering = false;
    }
  }

  /** The body of registerOutside, run with `registering` held. `async`: the ENS job owns the flag now. */
  private async startRegistration(body: unknown): Promise<Rejection | { started: Promise<OutsideSeller>; label: string; async: boolean }> {
    const escrow = this.escrow();
    if (!escrow) return { status: 503, error: "contract not deployed yet" };
    const ens = await this.loadEns();
    if (!ens) return { status: 503, error: "ENS is not configured on this market" };
    if (!process.env.SEPOLIA_OWNER_KEY) return { status: 503, error: "this market has no ENS owner key; registration is disabled" };
    const outside = () => Object.values(this.store.state.outsideSellers ?? {}).filter((o) => o.status !== "failed");
    const v = await validateRegister(body, {
      checkLabel: (l) => ens.checkSellerLabel(l) ?? ((SELLER_NAMES as readonly string[]).includes(l) ? `label "${l}" is reserved` : null),
      labelTaken: (l) => ens.sellerLabelTaken(l),
      settledWithBuyers: (evm) => settledCallsWithBuyers(Object.values(this.store.state.calls), evm),
      labelOfEvm: (evm) => outside().find((o) => o.evm === evm)?.label ?? null,
      evmOfLabel: (l) => outside().find((o) => o.label === l)?.evm ?? this.store.state.outsideSellers?.[l]?.evm ?? null,
    });
    if (isRejection(v)) return v;
    const reg = v;
    if (this.store.state.outsideSellers?.[reg.label]?.status === "done") {
      return { label: reg.label, started: Promise.resolve(this.store.state.outsideSellers[reg.label]), async: false };
    }
    if (registrationLimitHit(Object.values(this.store.state.outsideSellers ?? {}), reg.label, now())) {
      return { status: 429, error: `this market registers at most ${REGISTER_PER_DAY} sellers a day; retry tomorrow` };
    }
    this.store.update((st) => {
      st.outsideSellers ??= {};
      const prev = st.outsideSellers[reg.label];
      st.outsideSellers[reg.label] = { label: reg.label, evm: reg.evm, name: prev?.name ?? reg.label, description: reg.description, status: "pending", at: now(), txs: prev?.txs ?? {} };
    });
    const started = (async () => {
      try {
        const r = await ens.registerSeller({
          label: reg.label,
          sellerAddr: reg.evm,
          description: reg.description,
          url: reg.url,
          onTx: (step, hash) => this.store.update((st) => (st.outsideSellers[reg.label].txs[step] = hash)),
        });
        const account = await mirror<any>(`/accounts/${reg.evm}`).then((a) => (a?.account as string | undefined) ?? undefined).catch(() => undefined);
        this.store.update((st) => Object.assign(st.outsideSellers[reg.label], { name: r.name, status: "done", account, error: undefined }));
        invalidateEnsCache();
        log(`outside seller registered: ${r.name} -> ${reg.evm} (${Object.keys(r.txs).length} Sepolia txs)`);
        // First stats + the buy endpoint with the market key; later settlements keep them current. Calls this seller
        // settled before registering are covered by this write, so they don't each trigger another one.
        const x402 = publicX402() ?? undefined;
        const w = await this.writeStats(reg.label, reg.evm, undefined, { payTo: account ? `hedera:testnet:${account}` : undefined, x402 });
        this.store.update((st) => {
          if (w) st.outsideSellers[reg.label].statsTx = w.hash;
          for (const c of Object.values(st.calls)) if (c.seller === reg.evm && c.settled && w) c.statsWritten = true;
        });
        return this.store.state.outsideSellers[reg.label];
      } catch (e) {
        const error = (e as Error).message.slice(0, 200);
        log(`outside seller ${reg.label} registration failed: ${error}`);
        this.store.update((st) => Object.assign(st.outsideSellers[reg.label], { status: "failed", error }));
        return this.store.state.outsideSellers[reg.label];
      } finally {
        this.registering = false;
      }
    })();
    return { label: reg.label, started, async: true };
  }

  /** The contract a call id lives on (by the store's record; an unknown id is on the current contract). */
  private escrowOfCall(id: bigint): Escrow {
    const e = this.store.state.calls[id.toString()]?.v === 1 ? this.escrowV1() : this.escrow();
    if (!e) throw new Error("contract not deployed yet");
    return e;
  }

  buyDeps(): BuyDeps {
    return {
      books: this.books,
      store: this.store,
      resolveEvm: (id) => resolveEvm(id, TESTNET.mirror),
      cover: (id, buyerEvm, cover) => this.marketMutex.run(() => this.escrowOfCall(id).cover(this.marketSigner, id, buyerEvm, cover)),
      refund: (to, tinybar, memo) => this.marketMutex.run(() => this.hedera.transfer(to, tinybar, memo)),
      trackFee: (kind, id, what) => this.books.trackFee(kind, id, what),
      isBuyer: async (id, evm) => (await this.escrowOfCall(id).getCall(id)).buyers.includes(evm.toLowerCase()),
      findRefund: (payer, tinybar, memo, afterS) => findRefundOnMirror((p) => mirror(p), this.market.id, payer, tinybar, memo, afterS),
    };
  }

  /** A Hedera account's EVM address (mirror node), e.g. to tell a seller buying its own call. */
  payerEvm(accountId: string): Promise<string> {
    return resolveEvm(accountId, TESTNET.mirror);
  }

  /** Persist a settled x402 payment right away (before anything else can throw). */
  recordPaid(callId: string, pay: Payment): boolean {
    return recordPaid(this.store, callId, pay);
  }

  buy(callId: string, pay: { payer: string; transaction: string }) {
    return completeBuy(this.buyDeps(), callId, pay);
  }

  /** One pass of the loop. Never throws. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    const step = async (name: string, fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (e) {
        log(`tick ${name}: ${(e as Error).message.slice(0, 200)}`);
      }
    };
    try {
      await step("topics", () => this.ensureTopics());
      await step("flush", () => this.books.flush());
      await step("sync", () => this.sync());
      await step("autopost", () => this.autopost());
      if (this.escrow()) {
        await step("start prices", () => this.fillStartPrices());
        const mine = (r: CallRec) => !r.settled || !r.hcs.settle || (this.statsLabel(r) && !r.statsWritten);
        for (const r of Object.values(this.store.state.calls)) {
          if (!mine(r)) continue;
          if (!r.sellerName && !r.buyers.length) {
            if (r.v === 1) {
              // v1: an outside call we have no stake in (a registered seller's calls are followed for its ENS stats)
              if (!this.outsideLabel(r.seller) && now() < r.revealDeadline) continue;
            } else {
              // v2: an outside call nobody bought is settled by its seller. Just look for its outcome: not while it
              // runs, every tick for a day after its reveal deadline, then once an hour.
              if (now() < r.expiry) continue;
              if (now() > r.revealDeadline + 86_400 && Math.floor(now() / 60) % 60 !== Number(r.id) % 60) continue;
            }
          }
          await step(`settle #${r.id}`, () => this.settleOne(r));
        }
        await step("ens cut-over", () => this.refreshEnsStats());
      }
      await step("refunds", () => retryRefunds(this.buyDeps()));
      await step("void fees", () => refundVoidFees(this.buyDeps(), ECON.price));
      await step("withdraw", () => this.withdrawFees());
      await step("fees", () => this.books.bookFees((f) => (f.kind === "evm" ? evmTxFee(f.id) : sdkTxFee(f.id))));
      await step("flush", () => this.books.flush());
    } finally {
      this.ticking = false;
    }
  }
}
