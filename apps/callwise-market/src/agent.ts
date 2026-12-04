// The Callwise market agent: house sellers (momo, newsy), outside sellers (seal + ENS registration), chain sync,
// and the 60 s settle loop.
// Idempotent and crash-safe: every step re-reads the call on-chain before acting, and local state is saved
// after each step (salts are stored before postCall is sent, so a crash can't lose a reveal).
import { randomBytes } from "node:crypto";
import { hexlify, type Signer, Wallet } from "ethers";
import { AUTOPOST, DEMO, ECON, HORIZON_S, OUTSIDE_REVEAL_BACKSTOP_S, POST_INTERVAL_S, SETTLE_BACKSTOP_S, SETTLE_GRACE_S, agent, houseSet, log, publicX402, type Agent } from "./config.ts";
import { Books, Mutex } from "./market.ts";
import { Escrow, getRound, latestRound, loadDeployment, recentPrices, revertName, type ChainCall } from "./escrow.ts";
import { Hedera, evmTxFee, mirror, provider, sdkKey, sdkTxFee } from "./hedera.ts";
import { chooseSettle } from "./settlePath.ts";
import { commitOf, momo, newsy } from "./strategy.ts";
import { proofString, sellerRecord } from "./stats.ts";
import { Store, type CallRec, type OutsideSeller } from "./store.ts";
import { ensModule, invalidateEnsCache, writeSellerStats } from "./ens.ts";
import { REGISTER_PER_DAY, isRejection, parseSealBody, registrationLimitHit, settledCallsWithBuyers, termsProblem, validateRegister, verifySeal, type Rejection } from "./outside.ts";
import { completeBuy, findRefundOnMirror, recordPaid, retryRefunds, type BuyDeps } from "./buy.ts";
import { resolveEvm, type Payment } from "./payer.ts";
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
      // 1. reveal, only once the call has expired, so the direction never leaks early.
      //    House calls: the house seller reveals (its gas). Sealed outside calls: the seller should reveal; if it
      //    hasn't OUTSIDE_REVEAL_BACKSTOP_S after expiry and buyers are in, the market reveals with the sealed salt
      //    (market gas, booked) so the buyers aren't hostage to an offline seller.
      if (!cc.revealed && rec.salt !== undefined && rec.up !== undefined && t >= cc.expiry && t < cc.revealDeadline) {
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
    const label = this.statsLabel(r);
    if (label && !r.statsWritten) await this.writeStats(label, r.seller, rec.id);
  }

  /** Write a seller's on-chain stats to its ENS subname (market key; stats keys only). House or registered outside. */
  async writeStats(name: string, evm: string, callId?: string, extra: { payTo?: string; x402?: string } = {}) {
    const escrow = this.escrow()!;
    const s = await escrow.sellerStats(evm);
    const record = sellerRecord(s, { bond: ECON.bond, cover: ECON.cover, proof: this.proof(), unrevealedInMisses: true });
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
    if (BigInt(callId) >= (await escrow.callCount())) return { status: 404, error: "unknown call" };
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

  buyDeps(): BuyDeps {
    return {
      books: this.books,
      store: this.store,
      resolveEvm: (id) => resolveEvm(id, TESTNET.mirror),
      cover: (id, buyerEvm, cover) => this.marketMutex.run(() => this.escrow()!.cover(this.marketSigner, id, buyerEvm, cover)),
      refund: (to, tinybar, memo) => this.marketMutex.run(() => this.hedera.transfer(to, tinybar, memo)),
      trackFee: (kind, id, what) => this.books.trackFee(kind, id, what),
      isBuyer: async (id, evm) => (await this.escrow()!.getCall(id)).buyers.includes(evm.toLowerCase()),
      findRefund: (payer, tinybar, memo, afterS) => findRefundOnMirror((p) => mirror(p), this.market.id, payer, tinybar, memo, afterS),
    };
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
        const mine = (r: CallRec) => !r.settled || !r.hcs.settle || (this.statsLabel(r) && !r.statsWritten);
        for (const r of Object.values(this.store.state.calls)) {
          if (!mine(r)) continue;
          // outside call we have no stake in (a registered outside seller's calls are followed for its ENS stats)
          if (!r.sellerName && !r.buyers.length && !this.outsideLabel(r.seller) && now() < r.revealDeadline) continue;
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
