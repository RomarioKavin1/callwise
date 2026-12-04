// Market API on :8790. Read-only endpoints are free with CORS; `GET /calls/:id/buy` is x402 (1 HBAR to the market).
// The x402 flow is driven by hand (not the express middleware, which settles *after* the handler): we verify,
// settle, and only then escrow the cover, so the market never covers a payment that did not settle.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { HTTPFacilitatorClient, x402HTTPResourceServer, x402ResourceServer } from "@x402/core/server";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { DEMO, ECON, HORIZON_S, PORT, TESTNET, hashscanContract, hashscanTopic, log } from "./config.ts";
import type { CallwiseAgent, SellerName } from "./agent.ts";
import { SELLER_NAMES } from "./agent.ts";
import { latestRound } from "./escrow.ts";
import { ensReady, readCallwise } from "./ens.ts";
import { verifyChain } from "./ledger.ts";
import { payerFromPaymentResponse } from "./payer.ts";
import { sellerRecord } from "./stats.ts";
import type { CallRec } from "./store.ts";

const ORIGIN = process.env.CALLWISE_CORS_ORIGIN || "*";
const BUY_PER_IP_PER_MIN = Number(process.env.CALLWISE_BUY_PER_IP_PER_MIN || 10);
const nowS = () => Math.floor(Date.now() / 1000);
const iso = (s: number) => new Date(s * 1000).toISOString();
const evmLink = (hash?: string | null) => (hash ? `https://hashscan.io/testnet/transaction/${hash}` : null);

function send(res: ServerResponse, code: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(code, {
    "content-type": "application/json",
    "access-control-allow-origin": ORIGIN,
    "access-control-allow-methods": "GET,OPTIONS",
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

/** Public view of a call. The direction is shown only once it is revealed on-chain (never the salt). */
export function callView(c: CallRec, root: string | null, px: number | null) {
  const priceUsd = px ? Math.round(Number(ECON.price) / 1e8 * px * 10_000) / 10_000 : null;
  return {
    id: c.id,
    seller: c.sellerName ?? c.seller,
    sellerEvm: c.seller,
    sellerEns: c.sellerName && root ? `${c.sellerName}.${root}` : null,
    house: Boolean(c.sellerName),
    status: callStatus(c),
    commit: c.commit,
    horizon: c.horizon,
    postedAt: c.postedAt,
    buyDeadline: c.buyDeadline,
    expiry: c.expiry,
    revealDeadline: c.revealDeadline,
    startPrice: c.startPrice,
    startPriceUsd: c.startPrice ? Number(c.startPrice) / 1e8 : null,
    priceHbar: Number(ECON.price) / 1e8,
    coverHbar: Number(c.coverPerBuyer) / 1e8,
    bondHbar: Number(c.bondPerBuyer) / 1e8,
    buyers: c.buyers.length,
    buyerAccounts: c.buyers.map((b) => b.account),
    maxBuyers: c.maxBuyers,
    ...(c.revealed || c.settled ? { up: c.up ?? null } : {}),
    ...(c.settled ? { outcome: c.outcome, endPrice: c.endPrice, endPriceUsd: c.endPrice ? Number(c.endPrice) / 1e8 : null, settledAt: c.settledAt, settlePath: c.settlePath } : {}),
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

export function createX402(payTo: string) {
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

export function startApi(agent: CallwiseAgent, port = PORT): Server {
  const x402 = createX402(agent.market.id);
  const inflight = new Map<string, number>();
  const hits = new Map<string, number[]>();
  const ip = (req: IncomingMessage) => (req.headers["cf-connecting-ip"] as string) || req.socket.remoteAddress || "?";

  async function buy(req: IncomingMessage, res: ServerResponse, url: URL, id: string) {
    const st = agent.store.state;
    const c = st.calls[id];
    if (!agent.escrow()) return send(res, 503, { error: "contract not deployed yet" });
    if (!c) return send(res, 404, { error: "unknown call" });
    const status = callStatus(c);
    if (status !== "open") return send(res, 409, { error: `call is ${status}` });
    if (nowS() > c.buyDeadline - 20) return send(res, 409, { error: "buy window closing" });
    if (c.buyers.length + (inflight.get(id) ?? 0) >= c.maxBuyers) return send(res, 409, { error: "call is full" });

    const ctx = { adapter: adapter(req, url), path: url.pathname, method: "GET", paymentHeader: (req.headers["payment-signature"] || req.headers["x-payment"]) as string | undefined };
    await x402.init();
    const r = await x402.http.processHTTPRequest(ctx as never);
    if (r.type === "no-payment-required") return send(res, 500, { error: "route misconfigured" });
    if (r.type === "payment-error") {
      const h = r.response.headers;
      res.writeHead(r.response.status, { "access-control-allow-origin": ORIGIN, "access-control-expose-headers": "payment-required,payment-response", ...h });
      return res.end(typeof r.response.body === "string" ? r.response.body : JSON.stringify(r.response.body ?? {}));
    }
    // Paid request: rate-limit per IP, reserve a slot, settle, then cover.
    const t = Date.now();
    const recent = (hits.get(ip(req)) ?? []).filter((x) => t - x < 60_000);
    if (recent.length >= BUY_PER_IP_PER_MIN) return send(res, 429, { error: "rate-limited" });
    hits.set(ip(req), [...recent, t]);
    inflight.set(id, (inflight.get(id) ?? 0) + 1);
    try {
      const s = await x402.http.processSettlement(r.paymentPayload, r.paymentRequirements, r.declaredExtensions, { request: ctx as never, responseBody: Buffer.alloc(0), responseHeaders: {} }, undefined, r.beforeHandlerSettlement);
      if (!s.success) return send(res, s.response.status, s.response.body ?? { error: s.errorReason }, s.response.headers);
      const pay = payerFromPaymentResponse(s.headers["PAYMENT-RESPONSE"] ?? s.headers["payment-response"] ?? (s as unknown as Record<string, unknown>));
      log(`x402 paid: call #${id} by ${pay.payer} (${pay.transaction})`);
      const out = await agent.buy(id, pay);
      void agent.books.flush();
      if (!out.ok) return send(res, 409, { error: `cover failed, payment refunded: ${out.error}`, refundTx: out.refundTx, paymentTx: out.paymentTx, callId: id }, s.headers);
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
          startPrice: call.startPrice,
          startPriceUsd: call.startPrice ? Number(call.startPrice) / 1e8 : null,
          coverTx: out.coverTx,
          paymentTx: out.paymentTx,
          payer: pay.payer,
          payerEvm: out.payerEvm,
          seller: call.sellerName ?? call.seller,
          demo: Boolean(call.demo),
          links: { cover: evmLink(out.coverTx), calls: hashscanTopic(agent.topics()?.calls ?? ""), contract: hashscanContract(agent.escrow()!.contractId) },
          terms: `HIT: the seller keeps your ${Number(call.coverPerBuyer) / 1e8} HBAR cover. MISS: you get cover + bond (${Number(BigInt(call.coverPerBuyer) + BigInt(call.bondPerBuyer)) / 1e8} HBAR) back on-chain. VOID: cover refunded.`,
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
      inflight.set(id, (inflight.get(id) ?? 1) - 1);
    }
  }

  async function sellers() {
    const root = await ensReady();
    const ens = await readCallwise().catch(() => null);
    const escrow = agent.escrow();
    const px = await hbarUsd();
    const out = [];
    for (const name of SELLER_NAMES) {
      const a = agent.sellers[name as SellerName].agent;
      const onchain = escrow ? await escrow.sellerStats(a.evm) : null;
      const rec = onchain ? sellerRecord(onchain, { bond: ECON.bond, cover: ECON.cover, proof: agent.proof(), unrevealedInMisses: true }) : null;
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
        strategy: name === "momo" ? `momentum over the last ${process.env.CALLWISE_ROUNDS || 6} Chainlink rounds` : `mean reversion vs the ${process.env.CALLWISE_ROUNDS || 6}-round mean`,
        onchain: rec,
        ensRecords: e ? { wilson: e.wilson, stats: e.stats, confidence: e.confidence, asof: e.asof, proof: e.proof, description: e.description } : null,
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
    const p = agent.books.pnl();
    const calls = Object.values(agent.store.state.calls);
    const settled = calls.filter((c) => c.settled && c.outcome !== "void");
    const hitsN = settled.filter((c) => c.outcome === "hit").length;
    const px = await hbarUsd();
    const toUsd = (h: number) => (px ? Math.round(h * px * 10_000) / 10_000 : null);
    const covered = (o: string) => settled.filter((c) => c.outcome === o).reduce((a, c) => a + c.buyers.length, 0);
    return {
      account: agent.market.id,
      demo: DEMO,
      ...p,
      netUsd: toUsd(p.netHbar),
      hbarUsd: px,
      topics: agent.topics(),
      contract: agent.escrow()?.contractId ?? null,
      // fields the callwise-web board reads
      callsSettled: settled.length,
      hitRate: settled.length ? Math.round((hitsN / settled.length) * 10_000) / 10_000 : 0,
      paidUsd: toUsd(covered("hit") * Number(ECON.cover) / 1e8),
      refundedUsd: toUsd(covered("miss") * Number(ECON.cover + ECON.bond) / 1e8),
      sellers: SELLER_NAMES.length,
      note: "Market P&L from its own ledger (HBAR). Sepolia gas for ENS writes is testnet ETH and is not booked.",
    };
  }

  function ledger(url: URL) {
    const rows = agent.store.state.ledger;
    const limit = Math.min(Number(url.searchParams.get("limit") || 200), 1000);
    const v = verifyChain(rows.map((r) => r.json));
    const topic = agent.topics()?.ledger ?? null;
    return {
      topic,
      topicLink: topic ? hashscanTopic(topic) : null,
      verified: v.ok,
      count: rows.length,
      items: rows.slice(-limit).map((r) => ({ ...JSON.parse(r.json), seq: r.seq ?? null })),
    };
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url || "/", "http://x");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (req.method === "OPTIONS") return send(res, 204, {});
    if (req.method !== "GET") return send(res, 405, { error: "GET only" });
    const done = (p: Promise<unknown>) => p.then((b) => send(res, 200, b)).catch((e) => (log(`api ${path}: ${(e as Error).message.slice(0, 160)}`), send(res, 500, { error: "internal" })));
    const m = path.match(/^\/calls\/(\d+)\/buy$/);
    if (m) {
      buy(req, res, url, m[1]).catch((e) => {
        log(`buy #${m[1]}: ${(e as Error).message.slice(0, 200)}`);
        if (!res.headersSent) send(res, 502, { error: "payment processing failed" });
      });
      return;
    }
    if (path === "/health") return send(res, 200, { ok: true, account: agent.market.id, demo: DEMO, horizon: HORIZON_S, contract: agent.escrow()?.contractId ?? null, topics: agent.topics(), now: nowS() });
    if (path === "/stats") return done(stats());
    if (path === "/sellers") return done(sellers());
    if (path === "/ledger") return done(Promise.resolve(ledger(url)));
    if (path === "/calls" || path === "/settlements") {
      return done(
        (async () => {
          const root = await ensReady();
          const px = await hbarUsd();
          const want = path === "/settlements" ? "settled" : url.searchParams.get("status");
          const all = Object.values(agent.store.state.calls).sort((a, b) => Number(b.id) - Number(a.id));
          const items = all
            .filter((c) => (want === "settled" ? c.settled : want === "open" ? !c.settled : true))
            .slice(0, 200)
            .map((c) => callView(c, root, px))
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
      return c ? done(hbarUsd().then(async (px) => callView(c, await ensReady(), px))) : send(res, 404, { error: "unknown call" });
    }
    send(res, 404, { error: "not found" });
  });
  server.listen(port, () => log(`callwise-market api on :${port}${DEMO ? ` (DEMO horizon ${HORIZON_S}s)` : ""}`));
  return server;
}
