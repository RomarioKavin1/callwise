// Market API on :8790. Read-only endpoints are free with CORS; `GET /calls/:id/buy` is x402 (1 HBAR to the market).
// Outside sellers: `POST /calls/:id/seal` (hand the market a call's secret) and `POST /sellers/register` (ENS name).
// The x402 flow is driven by hand (not the express middleware, which settles *after* the handler): we verify,
// settle, and only then escrow the cover, so the market never covers a payment that did not settle.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { HTTPFacilitatorClient, x402HTTPResourceServer, x402ResourceServer } from "@x402/core/server";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { inspectHederaTransaction } from "@x402/hedera";
import { DEMO, ECON, HORIZON_S, PORT, TESTNET, hashscanContract, hashscanTopic, houseSet, log } from "./config.ts";
import type { CallwiseAgent, SellerName } from "./agent.ts";
import { SELLER_NAMES } from "./agent.ts";
import { latestRound } from "./escrow.ts";
import { ensReady, readCallwise } from "./ens.ts";
import { currentOutside, verifyChain, type LedgerLine, type PnL } from "./ledger.ts";
import { hasSecret, isBuyable, isRejection, termsProblem } from "./outside.ts";
import { payerFromPaymentResponse } from "./payer.ts";
import { SELF_BUY } from "./buy.ts";
import { sellerRecord } from "./stats.ts";
import type { CallRec, LedgerRow } from "./store.ts";

const HOUSE = houseSet();
/** No buy is started this close to the buy deadline (s): x402 settlement plus cover must land before it. */
export const BUY_MARGIN_S = 60;
/** A slot reservation lapses after this long (ms) even if its request never finished. */
export const RESERVATION_TTL_MS = 5 * 60_000;

/**
 * Buy-slot reservations, taken synchronously (before the first await) by every paid buy request, so two payments
 * can never both pass the capacity check for the last slot. Released when the request ends; lapses after the TTL.
 */
export class Reservations {
  private m = new Map<string, Map<number, number>>();
  private seq = 0;
  constructor(private ttlMs = RESERVATION_TTL_MS, private clock: () => number = Date.now) {}
  count(callId: string): number {
    const r = this.m.get(callId);
    if (!r) return 0;
    const t = this.clock();
    for (const [k, exp] of r) if (exp <= t) r.delete(k);
    return r.size;
  }
  /** Reserve a slot if `taken + reservations < max`; returns a release function, or null when full. */
  take(callId: string, taken: number, max: number): (() => void) | null {
    if (taken + this.count(callId) >= max) return null;
    const k = ++this.seq;
    const r = this.m.get(callId) ?? new Map<number, number>();
    r.set(k, this.clock() + this.ttlMs);
    this.m.set(callId, r);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      r.delete(k);
      if (!r.size) this.m.delete(callId);
    };
  }
}

/**
 * `/stats` body (minus live fields). The ledger totals (`...p`) are the same object `/ledger` returns as `totals`,
 * so every shared field agrees. The fields added here are counted from the calls, not from the ledger:
 *   - `callsSettled`: every settled call, VOID included. `callsHit + callsMiss + callsVoid`.
 *   - `callsDecided`: settled HIT or MISS (no VOID). The denominator of `hitRate`.
 *   - `sellerPayoutsHbar`: escrow paid to sellers on HIT calls (cover x buyers).
 *   - `buyerPayoutsHbar`: escrow paid to buyers on MISS calls ((cover + bond) x buyers).
 * Neither payout is a market refund: x402 payments the market returned are `paymentRefundsHbar` (ledger totals).
 */
export function statsView(p: PnL, calls: CallRec[], px: number | null) {
  const settled = calls.filter((c) => c.settled);
  const hits = settled.filter((c) => c.outcome === "hit");
  const misses = settled.filter((c) => c.outcome === "miss");
  const voids = settled.filter((c) => c.outcome === "void");
  const decided = hits.length + misses.length;
  const toUsd = (h: number) => (px ? Math.round(h * px * 10_000) / 10_000 : null);
  // Per-call terms (outside calls may carry a bigger bond than the house default).
  const sellerPayoutsHbar = hits.reduce((a, c) => a + c.buyers.length * Number(c.coverPerBuyer), 0) / 1e8;
  const buyerPayoutsHbar = misses.reduce((a, c) => a + c.buyers.length * (Number(c.coverPerBuyer) + Number(c.bondPerBuyer)), 0) / 1e8;
  return {
    ...p,
    netUsd: toUsd(p.netHbar),
    hbarUsd: px,
    callsSettled: settled.length,
    callsDecided: decided,
    callsHit: hits.length,
    callsMiss: misses.length,
    callsVoid: voids.length,
    hitRate: decided ? Math.round((hits.length / decided) * 10_000) / 10_000 : 0,
    sellerPayoutsHbar,
    buyerPayoutsHbar,
    sellerPayoutsUsd: toUsd(sellerPayoutsHbar),
    buyerPayoutsUsd: toUsd(buyerPayoutsHbar),
  };
}

/**
 * `/ledger` body. Lines are shown as stored (the hash chain stays verifiable) except `outside`, which follows the
 * current house set; a line whose stored flag differs also carries `storedOutside`. `totals` is the same P&L
 * `/stats` reports.
 */
export function ledgerView(rows: LedgerRow[], house: Set<string>, totals: PnL, limit: number, topic: string | null) {
  const v = verifyChain(rows.map((r) => r.json));
  return {
    topic,
    topicLink: topic ? hashscanTopic(topic) : null,
    verified: v.ok,
    count: rows.length,
    totals,
    items: rows.slice(-limit).map((r) => {
      const l = JSON.parse(r.json) as LedgerLine;
      const outside = currentOutside(l, house);
      return { ...l, outside, ...(outside !== l.outside ? { storedOutside: l.outside } : {}), seq: r.seq ?? null };
    }),
  };
}

const ORIGIN = process.env.CALLWISE_CORS_ORIGIN || "*";
const BUY_PER_IP_PER_MIN = Number(process.env.CALLWISE_BUY_PER_IP_PER_MIN || 10);
const nowS = () => Math.floor(Date.now() / 1000);
const iso = (s: number) => new Date(s * 1000).toISOString();
/** HashScan link for a Hedera transaction id ("0.0.x@secs.nanos" or "0.0.x-secs-nanos"). */
export function hederaTxLink(id?: string): string | null {
  if (!id) return null;
  const m = /^(0\.0\.\d+)[@-](\d+)[.-](\d+)$/.exec(id.trim());
  return m ? `https://hashscan.io/testnet/transaction/${m[1]}-${m[2]}-${m[3]}` : null;
}
const evmLink = (hash?: string | null) => (hash ? `https://hashscan.io/testnet/transaction/${hash}` : null);

function send(res: ServerResponse, code: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(code, {
    "content-type": "application/json",
    "access-control-allow-origin": ORIGIN,
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "content-type,payment-signature,x-payment",
    "access-control-expose-headers": "payment-required,payment-response",
    "cache-control": "no-store",
    ...headers,
  });
  res.end(JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}

let usd: { at: number; v: number } | null = null;
async function hbarUsd(): Promise<number | null> {
  if (usd && Date.now() - usd.at < 60_000) return usd.v;
  try {
    const r = await latestRound();
    usd = { at: Date.now(), v: Number(r.answer) / 1e8 };
    return usd.v;
  } catch {
    return usd?.v ?? null;
  }
}

export function callStatus(c: CallRec, t = nowS()): "open" | "closed" | "expired" | "settled" {
  if (c.settled) return "settled";
  if (t >= c.expiry) return "expired";
  if (t >= c.buyDeadline || c.buyers.length >= c.maxBuyers) return "closed";
  return "open";
}

/**
 * `GET /calls?status=`: the four exact statuses (the same word each item carries in `status`), plus `buyable`
 * (items with `buyable: true`: open, a free slot, and the market can sell it) and `unsettled` (open, closed or
 * expired: every call still waiting for its outcome).
 */
export const STATUS_FILTERS = ["open", "closed", "expired", "settled", "buyable", "unsettled"] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];
export const isStatusFilter = (s: string | null): s is StatusFilter | null => s === null || (STATUS_FILTERS as readonly string[]).includes(s);
export function matchesStatus(c: CallRec, want: StatusFilter | null, t = nowS()): boolean {
  if (want === null) return true;
  const status = callStatus(c, t);
  if (want === "buyable") return isBuyable(c, status);
  if (want === "unsettled") return status !== "settled";
  return status === want;
}

/**
 * Public view of a call. The direction is shown only once it is revealed on-chain (never the salt).
 * `outsideLabel` is the ENS label of a registered outside seller. `buyable`: open, a free slot, and the market
 * holds the secret (house, or sealed by its outside seller) with standard terms.
 */
export function callView(c: CallRec, root: string | null, px: number | null, outsideLabel?: string, contracts: { v1?: string | null; v2?: string | null } = {}) {
  const version = c.v === 1 ? "v1" : "v2";
  const priceUsd = px ? Math.round(Number(ECON.price) / 1e8 * px * 10_000) / 10_000 : null;
  const label = c.sellerName ?? outsideLabel;
  const status = callStatus(c);
  return {
    id: c.id,
    seller: label ?? c.seller,
    sellerEvm: c.seller,
    sellerEns: label && root ? `${label}.${root}` : null,
    house: Boolean(c.sellerName) || HOUSE.has(c.seller.toLowerCase()),
    status,
    buyable: isBuyable(c, status),
    ...(c.notBuyable ? { notBuyable: c.notBuyable } : {}),
    commit: c.commit,
    horizon: c.horizon,
    postedAt: c.postedAt,
    buyDeadline: c.buyDeadline,
    expiry: c.expiry,
    revealDeadline: c.revealDeadline,
    // v2: the start price is the first Chainlink round after posting, so it is null until the feed prints one
    // (and stays null for a call that settles VOID with no round, or as a MISS for not being revealed).
    startPrice: c.startPrice ?? null,
    startRound: c.startRound ?? null,
    startPriceUsd: c.startPrice ? Number(c.startPrice) / 1e8 : null,
    // which CallEscrow the call lives on: v1 calls (ids below 1000) are history on the first contract
    contractVersion: version,
    contractId: contracts[version] ?? null,
    priceHbar: Number(ECON.price) / 1e8,
    coverHbar: Number(c.coverPerBuyer) / 1e8,
    bondHbar: Number(c.bondPerBuyer) / 1e8,
    buyers: c.buyers.length,
    buyerAccounts: c.buyers.map((b) => b.account),
    // public on-chain proofs per buyer: the x402 payment (Hedera tx) and the cover escrowed for it (EVM tx)
    buyerTxs: c.buyers.map((b) => ({ account: b.account, payment: hederaTxLink(b.paymentTx), cover: evmLink(b.coverTx), at: b.at })),
    maxBuyers: c.maxBuyers,
    ...(c.revealed || c.settled ? { up: c.up ?? null } : {}),
    ...(c.settled ? { outcome: c.outcome, endPrice: c.endPrice, endRound: c.endRound ?? null, endPriceUsd: c.endPrice ? Number(c.endPrice) / 1e8 : null, settledAt: c.settledAt, settlePath: c.settlePath } : {}),
    demo: Boolean(c.demo),
    links: { post: evmLink(c.postTx), reveal: evmLink(c.revealTx), settle: evmLink(c.settleTx), ens: c.ensTx ? `https://sepolia.etherscan.io/tx/${c.ensTx}` : null },
    // fields the callwise-web board reads
    market: "HBAR/USD",
    priceUsd,
    sealedAt: iso(c.postedAt),
    revealAt: iso(c.expiry),
    sealTx: c.postTx,
  };
}

/** Read a small JSON request body (max 8 KB). */
export function readJson(req: IncomingMessage, max = 8192): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let n = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      n += c.length;
      if (n > max) {
        reject(new Error("body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "null"));
      } catch {
        reject(new Error("body must be JSON"));
      }
    });
    req.on("error", reject);
  });
}

/** Minimal node:http adapter for the x402 HTTP resource server. */
function adapter(req: IncomingMessage, url: URL) {
  return {
    getHeader: (n: string) => {
      const v = req.headers[n.toLowerCase()];
      return Array.isArray(v) ? v[0] : v;
    },
    getMethod: () => req.method || "GET",
    getPath: () => url.pathname,
    getUrl: () => `${process.env.CALLWISE_PUBLIC_URL || `http://${req.headers.host}`}${url.pathname}${url.search}`,
    getAcceptHeader: () => String(req.headers.accept || ""),
    getUserAgent: () => String(req.headers["user-agent"] || ""),
    getQueryParams: () => Object.fromEntries(url.searchParams),
    getQueryParam: (n: string) => url.searchParams.get(n) ?? undefined,
    getBody: () => undefined,
  };
}

/** The slice of the x402 HTTP resource server the buy route uses (injectable for tests). */
export type X402 = { http: Pick<x402HTTPResourceServer, "processHTTPRequest" | "processSettlement">; init(): Promise<void> };

export function createX402(payTo: string): X402 {
  const facilitator = new HTTPFacilitatorClient({ url: TESTNET.facilitator });
  const rs = new x402ResourceServer(facilitator).register(TESTNET.network, new ExactHederaScheme());
  const http = new x402HTTPResourceServer(rs, {
    "GET /calls/:id/buy": {
      accepts: { scheme: "exact", network: TESTNET.network, payTo, price: { asset: "0.0.0", amount: ECON.price.toString() } },
      description: `One sealed Callwise call (HBAR/USD up or down, ${HORIZON_S}s${DEMO ? ", DEMO horizon" : ""}). Covered: a miss pays you back plus a slice of the seller's bond.`,
      mimeType: "application/json",
    },
  });
  let init: Promise<void> | null = null;
  return { http, init: () => (init ??= http.initialize().catch((e) => ((init = null), Promise.reject(e)))) };
}

const ACCOUNT_ID = /^0\.0\.\d+$/;

/**
 * The paying account of a verified but not yet settled x402 payload: `payload.payer` (transferExecutor), or the one
 * account debited by the partially signed transfer (cryptoTransfer). null when it can't be told (the buy then goes
 * on, and completeBuy refunds a self-buy after settlement).
 */
export function payerFromPayload(paymentPayload: unknown): string | null {
  const pl = (paymentPayload as { payload?: { payer?: unknown; transaction?: unknown } } | null)?.payload;
  if (typeof pl?.payer === "string" && ACCOUNT_ID.test(pl.payer)) return pl.payer;
  if (typeof pl?.transaction !== "string") return null;
  try {
    const debited = inspectHederaTransaction(pl.transaction).hbarTransfers.filter((t) => BigInt(t.amount) < 0n).map((t) => t.accountId);
    return debited.length === 1 && ACCOUNT_ID.test(debited[0]) ? debited[0] : null;
  } catch {
    return null;
  }
}

export function startApi(agent: CallwiseAgent, port = PORT, opts: { x402?: X402 } = {}): Server {
  const x402 = opts.x402 ?? createX402(agent.market.id);
  const slots = new Reservations();
  const hits = new Map<string, number[]>();
  const ip = (req: IncomingMessage) => (req.headers["cf-connecting-ip"] as string) || req.socket.remoteAddress || "?";

  async function buy(req: IncomingMessage, res: ServerResponse, url: URL, id: string) {
    const st = agent.store.state;
    const c = st.calls[id];
    if (!agent.escrow()) return send(res, 503, { error: "contract not deployed yet" });
    if (!c) return send(res, 404, { error: "unknown call" });
    const status = callStatus(c);
    if (c.v === 1) return send(res, 409, { error: "call is on the retired v1 contract; buy a call with id 1000 or above" });
    if (status !== "open") return send(res, 409, { error: `call is ${status}` });
    if (nowS() > c.buyDeadline - BUY_MARGIN_S) return send(res, 409, { error: "buy window closing" });
    if (c.notBuyable) return send(res, 409, { error: `call is not for sale: ${c.notBuyable}` });
    // Never take payment for a call whose direction we can't hand over (an outside seller that has not sealed).
    if (!hasSecret(c)) return send(res, 409, { error: "seller has not sealed this call with the market" });
    const terms = c.sellerName ? null : termsProblem(c);
    if (terms) return send(res, 409, { error: `call has non-standard terms: ${terms}` });

    const paymentHeader = (req.headers["payment-signature"] || req.headers["x-payment"]) as string | undefined;
    // A paid request reserves its slot here, synchronously, before the first await; the capacity check counts
    // every reservation. An unpaid request (it only gets the 402) checks capacity without reserving.
    let release: (() => void) | null = null;
    if (paymentHeader) {
      release = slots.take(id, c.buyers.length, c.maxBuyers);
      if (!release) return send(res, 409, { error: "call is full" });
    } else if (c.buyers.length + slots.count(id) >= c.maxBuyers) return send(res, 409, { error: "call is full" });

    try {
      const ctx = { adapter: adapter(req, url), path: url.pathname, method: "GET", paymentHeader };
      await x402.init();
      const r = await x402.http.processHTTPRequest(ctx as never);
      if (r.type === "no-payment-required") return send(res, 500, { error: "route misconfigured" });
      if (r.type === "payment-error") {
        const h = r.response.headers;
        res.writeHead(r.response.status, { "access-control-allow-origin": ORIGIN, "access-control-expose-headers": "payment-required,payment-response", ...h });
        return res.end(typeof r.response.body === "string" ? r.response.body : JSON.stringify(r.response.body ?? {}));
      }
      // A seller buying its own call: refuse before settlement when the payload names the payer (nothing is taken).
      // When it can't be told here, completeBuy refunds it after settlement ("buyer is the seller").
      const early = payerFromPayload((r as { paymentPayload?: unknown }).paymentPayload);
      if (early && typeof agent.payerEvm === "function") {
        const evm = await agent.payerEvm(early).catch(() => null);
        if (evm && evm.toLowerCase() === c.seller.toLowerCase()) return send(res, 409, { error: "buyer is the seller: you can't buy your own call (no payment was taken)" });
      }
      // Paid request: rate-limit per IP, settle, persist the payment at once, then cover.
      const t = Date.now();
      const recent = (hits.get(ip(req)) ?? []).filter((x) => t - x < 60_000);
      if (recent.length >= BUY_PER_IP_PER_MIN) return send(res, 429, { error: "rate-limited" });
      hits.set(ip(req), [...recent, t]);
      const s = await x402.http.processSettlement(r.paymentPayload, r.paymentRequirements, r.declaredExtensions, { request: ctx as never, responseBody: Buffer.alloc(0), responseHeaders: {} }, undefined, r.beforeHandlerSettlement);
      if (!s.success) return send(res, s.response.status, s.response.body ?? { error: s.errorReason }, s.response.headers);
      const raw = s.headers["PAYMENT-RESPONSE"] ?? s.headers["payment-response"] ?? (s as unknown as Record<string, unknown>);
      let pay: ReturnType<typeof payerFromPaymentResponse>;
      try {
        pay = payerFromPaymentResponse(raw);
      } catch (e) {
        // Settled but unreadable: keep a record so the payment is never silently lost (resolved by hand).
        agent.store.update((st) => {
          st.payments[`unparsed:${Date.now()}`] = { callId: id, payer: "?", status: "pending", at: nowS(), error: `unreadable PAYMENT-RESPONSE: ${(e as Error).message.slice(0, 120)}` };
        });
        throw e;
      }
      agent.recordPaid(id, pay);
      log(`x402 paid: call #${id} by ${pay.payer} (${pay.transaction})`);
      const out = await agent.buy(id, pay);
      void agent.books.flush();
      if (!out.ok) {
        const error = out.refundTx
          ? out.error === SELF_BUY
            ? `payment refunded: ${SELF_BUY} (you can't buy your own call)`
            : `cover failed, payment refunded: ${out.error}`
          : out.pending
            ? `payment received, cover not confirmed yet: ${out.error}`
            : `cover failed; the refund of your payment will be retried automatically: ${out.error}`;
        return send(res, out.pending ? 202 : 409, { error, refundTx: out.refundTx, paymentTx: out.paymentTx, callId: id, pending: Boolean(out.pending) }, s.headers);
      }
      const call = out.call;
      return send(
        res,
        200,
        {
          callId: id,
          up: call.up,
          direction: call.up ? "up" : "down",
          horizon: call.horizon,
          expiry: call.expiry,
          // v2: the first Chainlink round after posting. null if the feed has not printed one yet.
          startPrice: call.startPrice ?? null,
          startRound: call.startRound ?? null,
          startPriceUsd: call.startPrice ? Number(call.startPrice) / 1e8 : null,
          coverTx: out.coverTx,
          paymentTx: out.paymentTx,
          payer: pay.payer,
          payerEvm: out.payerEvm,
          seller: call.sellerName ?? agent.outsideLabel(call.seller) ?? call.seller,
          demo: Boolean(call.demo),
          links: { cover: evmLink(out.coverTx), calls: hashscanTopic(agent.topics()?.calls ?? ""), contract: hashscanContract(agent.escrow()!.contractId) },
          terms: `Up or down from the first Chainlink round after posting to the price in force at expiry. HIT: the seller keeps your ${Number(call.coverPerBuyer) / 1e8} HBAR cover. MISS: you get cover + bond (${Number(BigInt(call.coverPerBuyer) + BigInt(call.bondPerBuyer)) / 1e8} HBAR) back on-chain. VOID (equal prices, or no round during the call): cover refunded.`,
          // Verify before the reveal: keccak256(abi.encode(sellerEvm, up, salt)) must equal getCall(callId).commit on `contract`.
          salt: call.salt ?? null,
          commit: call.commit,
          sellerEvm: call.seller,
          contract: { address: agent.escrow()!.address, contractId: agent.escrow()!.contractId },
          coverHbar: Number(call.coverPerBuyer) / 1e8,
          bondHbar: Number(call.bondPerBuyer) / 1e8,
        },
        s.headers,
      );
    } finally {
      release?.();
    }
  }

  /** Contract ids by version, for the call views. `escrowV1` is absent on a stub agent (tests). */
  const contractIds = () => ({ v2: agent.escrow()?.contractId ?? null, v1: agent.escrowV1?.()?.contractId ?? null });

  async function sellers() {
    const root = await ensReady();
    const ens = await readCallwise().catch(() => null);
    const escrow = agent.escrow();
    const px = await hbarUsd();
    const out = [];
    for (const name of SELLER_NAMES) {
      const a = agent.sellers[name as SellerName].agent;
      const onchain = escrow ? await escrow.sellerStats(a.evm) : null;
      const rec = onchain ? sellerRecord(onchain, { proof: agent.proof(), unrevealedInMisses: true }) : null;
      const e = ens?.sellers?.find((s: { label: string }) => s.label === name) ?? null;
      const recent = Object.values(agent.store.state.calls)
        .filter((c) => c.sellerName === name && c.settled && c.outcome !== "void")
        .sort((x, y) => (x.settledAt ?? 0) - (y.settledAt ?? 0))
        .slice(-8)
        .map((c) => (c.outcome === "hit" ? "paid" : "refunded"));
      out.push({
        name,
        ens: root ? `${name}.${root}` : name,
        account: a.id,
        evm: a.evm,
        house: true,
        // House sellers are open rules on public data (anyone can recompute them); they keep the market live.
        strategy: name === "momo" ? `House demo seller. Open rule: momentum over the last ${process.env.CALLWISE_ROUNDS || 6} Chainlink rounds` : `House demo seller. Open rule: mean reversion vs the ${process.env.CALLWISE_ROUNDS || 6}-round mean`,
        onchain: rec,
        ensRecords: e ? { wilson: e.wilson, stats: e.stats, asof: e.asof, proof: e.proof, description: e.description } : null,
        hitRate: rec?.hitRate ?? 0,
        settled: rec?.settled ?? 0,
        wilson: rec?.wilson ?? 0,
        priceUsd: px ? Math.round(px * 10_000) / 10_000 : null,
        priceHbar: Number(ECON.price) / 1e8,
        recent,
      });
    }
    // Registered outside sellers: same shape, from on-chain stats and their ENS pitch.
    for (const o of Object.values(agent.store.state.outsideSellers ?? {})) {
      if (o.status !== "done") continue;
      const onchain = escrow ? await escrow.sellerStats(o.evm) : null;
      const rec = onchain ? sellerRecord(onchain, { proof: agent.proof(), unrevealedInMisses: true }) : null;
      const e = ens?.sellers?.find((s: { label: string }) => s.label === o.label) ?? null;
      const recent = Object.values(agent.store.state.calls)
        .filter((c) => c.seller === o.evm && c.settled && c.outcome !== "void")
        .sort((x, y) => (x.settledAt ?? 0) - (y.settledAt ?? 0))
        .slice(-8)
        .map((c) => (c.outcome === "hit" ? "paid" : "refunded"));
      out.push({
        name: o.label,
        ens: root ? `${o.label}.${root}` : o.label,
        account: o.account ?? null,
        evm: o.evm,
        // An outside seller run from one of our own accounts (e.g. a test) is labelled house, never outside.
        house: [o.evm, o.account].some((x) => x && HOUSE.has(String(x).toLowerCase())),
        strategy: e?.description || o.description,
        onchain: rec,
        ensRecords: e ? { wilson: e.wilson, stats: e.stats, asof: e.asof, proof: e.proof, description: e.description } : null,
        hitRate: rec?.hitRate ?? 0,
        settled: rec?.settled ?? 0,
        wilson: rec?.wilson ?? 0,
        priceUsd: px ? Math.round(px * 10_000) / 10_000 : null,
        priceHbar: Number(ECON.price) / 1e8,
        recent,
      });
    }
    return { root, items: out };
  }

  async function stats() {
    const px = await hbarUsd();
    return {
      account: agent.market.id,
      demo: DEMO,
      ...statsView(agent.books.pnl(), Object.values(agent.store.state.calls), px),
      topics: agent.topics(),
      contract: agent.escrow()?.contractId ?? null,
      previousContracts: contractIds().v1 ? [contractIds().v1] : [],
      sellers: SELLER_NAMES.length + Object.values(agent.store.state.outsideSellers ?? {}).filter((o) => o.status === "done").length,
      note: "Market P&L from its own ledger (HBAR). Ledger lines stored as cost:refund (x402 payments returned) and cost:voidfee (fees returned on VOID) are negative revenue: they are subtracted from revenueHbar and are not in costHbar (see byWhat[].countedAs). outside/house follows the current house set. callsSettled counts VOID calls; hitRate is callsHit / callsDecided. sellerPayoutsHbar and buyerPayoutsHbar are escrow payouts on HIT and MISS calls, not market refunds. Sepolia gas for ENS writes is testnet ETH and is not booked.",
    };
  }

  function ledger(url: URL) {
    const limit = Math.min(Number(url.searchParams.get("limit") || 200), 1000);
    return ledgerView(agent.store.state.ledger, agent.books.house, agent.books.pnl(), limit, agent.topics()?.ledger ?? null);
  }

  /** `POST /calls/:id/seal` and `POST /sellers/register` (JSON bodies, see outside.ts). */
  async function post(req: IncomingMessage, res: ServerResponse, path: string) {
    const seal = path.match(/^\/calls\/(\d+)\/seal$/);
    if (!seal && path !== "/sellers/register") return send(res, 404, { error: "not found" });
    let body: unknown;
    try {
      body = await readJson(req);
    } catch (e) {
      return send(res, 400, { error: (e as Error).message });
    }
    if (seal) {
      const r = await agent.seal(seal[1], body);
      return isRejection(r) ? send(res, r.status, { error: r.error }) : send(res, 200, r);
    }
    const r = await agent.registerOutside(body);
    if (isRejection(r)) return send(res, r.status, { error: r.error });
    // ENS takes a few Sepolia blocks; answer within ~60 s, else 202 and let the caller poll.
    const o = await Promise.race([r.started, new Promise<null>((ok) => setTimeout(() => ok(null), 60_000).unref())]);
    if (!o) return send(res, 202, { ...registration(r.label), status: "pending", poll: `/sellers/register/${r.label}` });
    return send(res, o.status === "done" ? 200 : 502, registration(r.label));
  }

  /** Public view of a registration (no secrets in it). */
  function registration(label: string) {
    const o = agent.store.state.outsideSellers?.[label];
    if (!o) return null;
    return { label: o.label, name: o.name, evm: o.evm, account: o.account ?? null, status: o.status, error: o.error, txs: o.txs, statsTx: o.statsTx ?? null, links: Object.fromEntries(Object.entries(o.txs).map(([k, h]) => [k, `https://sepolia.etherscan.io/tx/${h}`])) };
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url || "/", "http://x");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (req.method === "OPTIONS") return send(res, 204, {});
    if (req.method === "POST") {
      post(req, res, path).catch((e) => {
        log(`api POST ${path}: ${(e as Error).message.slice(0, 200)}`);
        if (!res.headersSent) send(res, 500, { error: "internal" });
      });
      return;
    }
    if (req.method !== "GET") return send(res, 405, { error: "GET or POST only" });
    const reg = path.match(/^\/sellers\/register\/([a-z0-9-]+)$/);
    if (reg) {
      const r = registration(reg[1]);
      return r ? send(res, 200, r) : send(res, 404, { error: "no registration for that label" });
    }
    const done = (p: Promise<unknown>) => p.then((b) => send(res, 200, b)).catch((e) => (log(`api ${path}: ${(e as Error).message.slice(0, 160)}`), send(res, 500, { error: "internal" })));
    const m = path.match(/^\/calls\/(\d+)\/buy$/);
    if (m) {
      buy(req, res, url, m[1]).catch((e) => {
        log(`buy #${m[1]}: ${(e as Error).message.slice(0, 200)}`);
        if (!res.headersSent) send(res, 502, { error: "payment processing failed" });
      });
      return;
    }
    if (path === "/health") return send(res, 200, { ok: true, account: agent.market.id, demo: DEMO, horizon: HORIZON_S, contract: agent.escrow()?.contractId ?? null, contractVersion: agent.escrow()?.version ?? null, previousContracts: contractIds().v1 ? [contractIds().v1] : [], topics: agent.topics(), now: nowS() });
    if (path === "/stats") return done(stats());
    if (path === "/sellers") return done(sellers());
    if (path === "/ledger") return done(Promise.resolve(ledger(url)));
    if (path === "/calls" || path === "/settlements") {
      const want = path === "/settlements" ? "settled" : url.searchParams.get("status");
      if (!isStatusFilter(want)) return send(res, 400, { error: `unknown status "${want}": use one of ${STATUS_FILTERS.join(", ")}` });
      return done(
        (async () => {
          const root = await ensReady();
          const px = await hbarUsd();
          const all = Object.values(agent.store.state.calls).sort((a, b) => Number(b.id) - Number(a.id));
          const items = all
            .filter((c) => matchesStatus(c, want))
            .slice(0, 200)
            .map((c) => callView(c, root, px, agent.outsideLabel(c.seller), contractIds()))
            .map((v) =>
              path === "/settlements"
                ? { ...v, callId: v.id, outcome: v.outcome === "hit" ? "paid" : "refunded", result: v.outcome, amountUsd: v.priceUsd !== null ? v.priceUsd * v.buyers : null, settledAt: v.settledAt ? iso(v.settledAt) : null, txId: v.links.settle }
                : v,
            );
          return { demo: DEMO, items };
        })(),
      );
    }
    if (path === "/calls/" + path.split("/")[2] && /^\/calls\/\d+$/.test(path)) {
      const c = agent.store.state.calls[path.split("/")[2]];
      return c ? done(hbarUsd().then(async (px) => callView(c, await ensReady(), px, agent.outsideLabel(c.seller), contractIds()))) : send(res, 404, { error: "unknown call" });
    }
    send(res, 404, { error: "not found" });
  });
  server.listen(port, () => log(`callwise-market api on :${port}${DEMO ? ` (DEMO horizon ${HORIZON_S}s)` : ""}`));
  return server;
}
