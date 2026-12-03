// The Callwise market agent: house sellers (momo, newsy), chain sync, and the 60 s settle loop.
// Idempotent and crash-safe: every step re-reads the call on-chain before acting, and local state is saved
// after each step (salts are stored before postCall is sent, so a crash can't lose a reveal).
import { randomBytes } from "node:crypto";
import { hexlify, type Signer, Wallet } from "ethers";
import { AUTOPOST, DEMO, ECON, HORIZON_S, POST_INTERVAL_S, SETTLE_BACKSTOP_S, SETTLE_GRACE_S, agent, houseSet, log, type Agent } from "./config.ts";
import { Books, Mutex } from "./market.ts";
import { Escrow, getRound, latestRound, loadDeployment, recentPrices, revertName, type ChainCall } from "./escrow.ts";
import { Hedera, evmTxFee, provider, sdkKey, sdkTxFee } from "./hedera.ts";
import { chooseSettle } from "./settlePath.ts";
import { commitOf, momo, newsy } from "./strategy.ts";
import { proofString, sellerRecord } from "./stats.ts";
import { Store, type CallRec } from "./store.ts";
import { writeSellerStats } from "./ens.ts";
import { completeBuy, retryRefunds, type BuyDeps } from "./buy.ts";
import { resolveEvm } from "./payer.ts";
import { TESTNET } from "./config.ts";

export const SELLER_NAMES = ["momo", "newsy"] as const;
export type SellerName = (typeof SELLER_NAMES)[number];
const STRATEGY = { momo, newsy } as const;
const ROUNDS = Number(process.env.CALLWISE_ROUNDS || 6);
const now = () => Math.floor(Date.now() / 1000);

type Seller = { agent: Agent; signer: Signer; mutex: Mutex };

export class CallwiseAgent {
  readonly market: Agent;
  readonly hedera: Hedera;
  readonly books: Books;
  readonly marketSigner: Signer;
  readonly marketMutex = new Mutex();
  readonly sellers: Record<SellerName, Seller>;
  private escrowCache: Escrow | null = null;
  private ticking = false;

  constructor(readonly store: Store) {
    this.market = agent("MARKET");
    this.hedera = new Hedera(this.market);
    this.books = new Books(store, houseSet(), this.hedera);
    this.marketSigner = new Wallet("0x" + sdkKey(this.market).toStringRaw(), provider);
    const mk = (a: Agent): Seller => ({ agent: a, signer: new Wallet("0x" + sdkKey(a).toStringRaw(), provider), mutex: new Mutex() });
    this.sellers = { momo: mk(agent("MOMO")), newsy: mk(agent("NEWSY")) };
  }

  /** The escrow once packages/callwise-contracts is deployed (re-checked until it appears). */
  escrow(): Escrow | null {
    if (this.escrowCache) return this.escrowCache;
    const d = loadDeployment();
    if (d) {
      if (d.market && d.market.toLowerCase() !== this.market.evm) throw new Error("deployment's market is not CW_MARKET_EVM");
      this.escrowCache = new Escrow(d);
    }
    return this.escrowCache;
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
      const rec = await this.adopt(await escrow.getCall(id));
      this.store.update((st) => {
        st.sellers[name] = { lastPostAt: now(), nextPostAt: now() + POST_INTERVAL_S };
      });
      log(`${name} posted call #${id} (${HORIZON_S}s${DEMO ? ", DEMO" : ""})`);
      return rec;
    });
  }

  /** Record a call seen on-chain (ours or anyone's). Books the listing fee once and announces house posts. */
  private async adopt(cc: ChainCall): Promise<CallRec> {
    const id = cc.id.toString();
    const pend = this.store.state.pending.find((p) => p.commit.toLowerCase() === cc.commit.toLowerCase() && p.seller === cc.seller);
    const rec = this.store.update((st) => {
      const existing = st.calls[id];
      const r: CallRec = existing ?? {
        id,
        seller: cc.seller,
        commit: cc.commit,
        horizon: cc.horizon,
        postedAt: cc.postedAt,
        expiry: cc.expiry,
        buyDeadline: cc.buyDeadline,
        revealDeadline: cc.revealDeadline,
        startPrice: cc.startPrice.toString(),
        startRound: cc.startRound.toString(),
        coverPerBuyer: cc.coverPerBuyer.toString(),
        bondPerBuyer: cc.bondPerBuyer.toString(),
        maxBuyers: cc.maxBuyers,
        buyers: [],
        hcs: {},
      };
      const houseName = SELLER_NAMES.find((n) => this.sellers[n].agent.evm === cc.seller);
      if (houseName && !r.sellerName) r.sellerName = houseName;
      if (cc.outcome !== "open" && !r.settled) {
        Object.assign(r, { settled: true, outcome: cc.outcome, endPrice: cc.endPrice.toString(), endRound: cc.endRound.toString(), revealed: cc.revealed, up: cc.revealed ? cc.up : r.up, settledAt: now() });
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
      this.books.announce({ t: "post", callId: id, seller: rec.sellerName ?? cc.seller, commit: cc.commit, horizon: cc.horizon, expiry: cc.expiry, startPrice: cc.startPrice.toString(), tx: rec.postTx ?? null });
      this.store.update((st) => (st.calls[id].hcs.post = true));
    }
    return this.store.state.calls[id];
  }

  /** Pick up calls posted since the last sync (also adopts a house call whose post crashed before it was saved). */
  async sync(): Promise<void> {
    const escrow = this.escrow();
    if (!escrow) return;
    const count = Number(await escrow.callCount());
    for (let i = this.store.state.syncedCallCount; i < count; i++) {
      const cc = await escrow.getCall(BigInt(i));
      const known = this.store.state.calls[String(i)];
      if (!known || !known.listingBooked || !known.hcs.post || !known.sellerName || (!known.settled && cc.outcome !== "open")) await this.adopt(cc);
      this.store.update((st) => (st.syncedCallCount = i + 1));
    }
    // A pending post older than 10 min with no matching call never landed: drop it.
    this.store.update((st) => {
      st.pending = st.pending.filter((p) => now() - p.at < 600);
    });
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

  /** Reveal, settle and publish one call. Safe to call repeatedly. */
  async settleOne(rec: CallRec): Promise<void> {
    const escrow = this.escrow()!;
    const id = BigInt(rec.id);
    let cc = await escrow.getCall(id);
    const t = now();
    if (cc.outcome === "open") {
      // 1. reveal (house calls; only once the call has expired, so the direction never leaks early)
      if (!cc.revealed && rec.salt !== undefined && rec.up !== undefined && t >= cc.expiry && t < cc.revealDeadline) {
        const s = rec.sellerName ? this.sellers[rec.sellerName as SellerName] : null;
        if (s) {
          try {
            const hash = await s.mutex.run(() => escrow.reveal(s.signer, id, rec.up!, rec.salt!));
            this.store.update((st) => (st.calls[rec.id].revealTx = hash));
            log(`call #${rec.id} revealed ${rec.up ? "up" : "down"}`);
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
      let path: "settle" | "settleAtLatest";
      let roundId: bigint | null = null;
      if (!cc.revealed) path = "settleAtLatest"; // unrevealed past the deadline: MISS, no feed check
      else {
        const latest = await latestRound();
        const ch = await chooseSettle(cc.expiry, t, latest, getRound, SETTLE_GRACE_S);
        if (ch.kind === "wait") return;
        path = ch.kind === "round" ? "settle" : "settleAtLatest";
        roundId = ch.kind === "round" ? ch.roundId : null;
      }
      // Settling is permissionless. A house seller settles its own calls and pays the gas (it is the party paid on a
      // HIT). The market settles only as a backstop: a call with no house seller (e.g. an outside seller's call our
      // buyers are in), or a house call still open SETTLE_BACKSTOP_S after expiry. Only market-paid gas is booked.
      const seller = rec.sellerName ? this.sellers[rec.sellerName as SellerName] : undefined;
      const bySeller = !!seller && t < cc.expiry + SETTLE_BACKSTOP_S;
      const signer = bySeller ? seller!.signer : this.marketSigner;
      const mutex = bySeller ? seller!.mutex : this.marketMutex;
      try {
        const hash = await mutex.run(() => (path === "settle" ? escrow.settle(signer, id, roundId!) : escrow.settleAtLatest(signer, id)));
        if (!bySeller) this.books.trackFee("evm", hash, "gas");
        this.store.update((st) => Object.assign(st.calls[rec.id], { settleTx: hash, settlePath: path + (roundId !== null ? `(${roundId})` : "") }));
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
      this.store.update((st) =>
        Object.assign(st.calls[rec.id], { settled: true, outcome: cc.outcome, endPrice: cc.endPrice.toString(), endRound: cc.endRound.toString(), settledAt: now(), up: cc.revealed ? cc.up : rec.up, revealed: cc.revealed }),
      );
      log(`call #${rec.id} settled: ${cc.outcome.toUpperCase()} (${rec.startPrice} -> ${cc.endPrice})`);
    }
    const r = this.store.state.calls[rec.id];
    if (!r.hcs.settle) {
      this.books.announce({ t: "settle", callId: r.id, seller: r.sellerName ?? r.seller, up: cc.revealed ? cc.up : null, outcome: cc.outcome, startPrice: r.startPrice, endPrice: cc.endPrice.toString(), buyers: cc.buyers.length, tx: r.settleTx ?? null });
      this.store.update((st) => (st.calls[rec.id].hcs.settle = true));
    }
    if (r.sellerName && !r.statsWritten) await this.writeStats(r.sellerName as SellerName, rec.id);
  }

  /** Write a seller's on-chain stats to its ENS subname (market key; stats keys only). */
  async writeStats(name: SellerName, callId?: string) {
    const escrow = this.escrow()!;
    const s = await escrow.sellerStats(this.sellers[name].agent.evm);
    const record = sellerRecord(s, { bond: ECON.bond, cover: ECON.cover, proof: this.proof(), unrevealedInMisses: true });
    try {
      const w = await writeSellerStats(name, record);
      if (!w) return null; // ENS not set up yet: retried on a later tick
      if (callId) this.store.update((st) => Object.assign(st.calls[callId], { statsWritten: true, ensTx: w.hash }));
      log(`ens stats ${w.name}: wilson ${record.wilson} (${record.hits}/${record.settled}) tx ${w.hash}`);
      return { ...w, record };
    } catch (e) {
      log(`ens stats ${name} failed: ${(e as Error).message.slice(0, 160)}`);
      return null;
    }
  }

  /** Withdraw listing fees from the contract once they reach 1 HBAR (moving our own money: gas only). */
  async withdrawFees(): Promise<void> {
    const escrow = this.escrow();
    if (!escrow) return;
    const fees = await escrow.marketFees();
    if (fees < 100_000_000n) return;
    const hash = await this.marketMutex.run(() => escrow.withdrawMarketFees(this.marketSigner));
    this.books.trackFee("evm", hash, "gas");
    log(`withdrew ${Number(fees) / 1e8} HBAR of listing fees (${hash})`);
  }

  buyDeps(): BuyDeps {
    return {
      books: this.books,
      store: this.store,
      resolveEvm: (id) => resolveEvm(id, TESTNET.mirror),
      cover: (id, buyerEvm, cover) => this.marketMutex.run(() => this.escrow()!.cover(this.marketSigner, id, buyerEvm, cover)),
      refund: (to, tinybar) => this.marketMutex.run(() => this.hedera.transfer(to, tinybar)),
      trackFee: (kind, id, what) => this.books.trackFee(kind, id, what),
      isBuyer: async (id, evm) => (await this.escrow()!.getCall(id)).buyers.includes(evm.toLowerCase()),
    };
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
        const mine = (r: CallRec) => !r.settled || !r.hcs.settle || (r.sellerName && !r.statsWritten);
        for (const r of Object.values(this.store.state.calls)) {
          if (!mine(r)) continue;
          if (!r.sellerName && !r.buyers.length && now() < r.revealDeadline) continue; // outside call we have no stake in
          await step(`settle #${r.id}`, () => this.settleOne(r));
        }
      }
      await step("refunds", () => retryRefunds(this.buyDeps()));
      await step("withdraw", () => this.withdrawFees());
      await step("fees", () => this.books.bookFees((f) => (f.kind === "evm" ? evmTxFee(f.id) : sdkTxFee(f.id))));
      await step("flush", () => this.books.flush());
    } finally {
      this.ticking = false;
    }
  }
}
