// Discovery (ENS first, CALLWISE_API fallback), the free market endpoints, and call ranking.
import { KIT } from "./config.ts";
import { apiBaseFrom, readEns, type EnsMarket } from "./ens.ts";
import { buyerEV, impliedConfidence, posteriorP, round4 } from "./ev.ts";

export type Market = { api: string; source: "ens" | "env"; ens: EnsMarket | null; ensError?: string };

/** Find the market API: `agent-endpoint[x402]` on the ENS market name, else the CALLWISE_API env var. */
export async function discover(opts: { root?: string; allowEnvFallback?: boolean } = {}): Promise<Market> {
  let ens: EnsMarket | null = null;
  let ensError: string | undefined;
  try {
    ens = await readEns(opts.root);
  } catch (e) {
    ensError = (e as Error).message;
  }
  const fromEns = ens ? apiBaseFrom(ens.x402) : null;
  if (fromEns) return { api: fromEns, source: "ens", ens };
  const env = process.env.CALLWISE_API?.replace(/\/+$/, "");
  if (env && opts.allowEnvFallback !== false) return { api: env, source: "env", ens, ensError };
  throw new Error(
    `no market endpoint: ${ens ? `agent-endpoint[x402] on ${ens.name} is not set yet` : `ENS read failed (${ensError})`}; set CALLWISE_API=http://host:8790 to use one directly`,
  );
}

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`GET ${url}: HTTP ${r.status}`);
  return (await r.json()) as T;
}

export type ApiCall = {
  id: string;
  seller: string;
  sellerEvm: string;
  sellerEns: string | null;
  status: "open" | "closed" | "expired" | "settled";
  expiry: number;
  buyDeadline: number;
  priceHbar: number;
  coverHbar: number;
  bondHbar: number;
  buyers: number;
  /** Hedera accounts that already bought this call (a buyer can hold each call once). */
  buyerAccounts?: string[];
  maxBuyers: number;
  /** The market holds the call's secret and can sell it now (false: e.g. an outside seller has not sealed it). */
  buyable?: boolean;
  demo?: boolean;
};

export type ApiSeller = {
  name: string;
  ens: string;
  account: string;
  evm: string;
  onchain: { hits: number; misses: number; settled: number; hitRate: number; wilson: number; posted: number; confidence: number } | null;
};

export const getCalls = (m: Market, status = "open") => getJson<{ items: ApiCall[] }>(`${m.api}/calls?status=${status}`).then((r) => r.items);
export const getSellersApi = (m: Market) => getJson<{ root: string | null; items: ApiSeller[] }>(`${m.api}/sellers`).then((r) => r.items);
export const getStats = (m: Market) => getJson<Record<string, unknown>>(`${m.api}/stats`);

export type SellerView = {
  label: string;
  ens: string | null;
  account: string | null;
  hits: number;
  misses: number;
  settled: number;
  hitRate: number;
  wilson: number | null;
  confidence: number;
  p: number;
  source: "chain (market API)" | "ENS" | "none";
};

/** One row per seller: ENS names joined with the market's live on-chain stats. */
export async function listSellers(m: Market): Promise<SellerView[]> {
  const api = await getSellersApi(m).catch(() => [] as ApiSeller[]);
  const labels = new Set<string>([...(m.ens?.sellers.map((s) => s.label) ?? []), ...api.map((s) => s.name)]);
  return [...labels].map((label) => {
    const e = m.ens?.sellers.find((s) => s.label === label) ?? null;
    const a = api.find((s) => s.name === label) ?? null;
    const hits = a?.onchain?.hits ?? e?.stats?.hits ?? 0;
    const misses = a?.onchain?.misses ?? e?.stats?.misses ?? 0;
    const settled = hits + misses;
    return {
      label,
      ens: e?.name ?? a?.ens ?? null,
      account: e?.account ?? a?.account ?? null,
      hits,
      misses,
      settled,
      hitRate: settled ? round4(hits / settled) : 0,
      wilson: a?.onchain?.wilson ?? e?.wilson ?? null,
      confidence: e?.confidence ?? a?.onchain?.confidence ?? 0.5,
      p: round4(posteriorP(hits, misses)),
      source: a?.onchain ? "chain (market API)" : e?.stats ? "ENS" : "none",
    };
  });
}

export type Quote = {
  callId: string;
  seller: string;
  sellerEns: string | null;
  p: number;
  ev: number;
  tradeEdge: number;
  confidence: number;
  priceHbar: number;
  coverHbar: number;
  bondHbar: number;
  slotsLeft: number;
  buyWindowS: number;
  expiry: number;
};

/** Rank buyable calls by EV (needs ≥ 30 s left in the buy window and a free slot). */
export function rankCalls(calls: ApiCall[], sellers: Pick<SellerView, "label" | "hits" | "misses">[], tradeEdge: number, now = Math.floor(Date.now() / 1000), self?: string): Quote[] {
  return calls
    .filter((c) => c.status === "open" && c.buyable !== false && c.buyers < c.maxBuyers && c.buyDeadline - now >= 30)
    .filter((c) => !self || !(c.buyerAccounts ?? []).includes(self))
    .map((c) => {
      const s = sellers.find((x) => x.label === c.seller);
      const p = posteriorP(s?.hits ?? 0, s?.misses ?? 0);
      const ev = buyerEV(p, tradeEdge, { price: c.priceHbar, cover: c.coverHbar, bond: c.bondHbar });
      return {
        callId: String(c.id),
        seller: c.seller,
        sellerEns: c.sellerEns,
        p: round4(p),
        ev: round4(ev),
        tradeEdge,
        confidence: round4(impliedConfidence(c.bondHbar, c.coverHbar)),
        priceHbar: c.priceHbar,
        coverHbar: c.coverHbar,
        bondHbar: c.bondHbar,
        slotsLeft: c.maxBuyers - c.buyers,
        buyWindowS: c.buyDeadline - now,
        expiry: c.expiry,
      };
    })
    .sort((a, b) => b.ev - a.ev || b.buyWindowS - a.buyWindowS);
}

/** What one correct call is worth to the buyer's trading (HBAR); set CALLWISE_TRADE_EDGE for your book. */
export const defaultTradeEdge = () => Number(process.env.CALLWISE_TRADE_EDGE ?? 2);

/** Quote one call (`callId`) or the best open one (`"best"`). */
export async function quote(m: Market, which: string = "best", tradeEdge = defaultTradeEdge(), self = process.env.HEDERA_ACCOUNT_ID): Promise<{ quote: Quote | null; ranked: Quote[] }> {
  const [calls, sellers] = await Promise.all([getCalls(m, "open"), listSellers(m)]);
  const ranked = rankCalls(calls, sellers, tradeEdge, undefined, self);
  // "best" only ever picks a positive-EV call; a call asked for by id is returned whatever its EV (the caller warns).
  const q = which === "best" ? (ranked.find((r) => r.ev > 0) ?? null) : (ranked.find((r) => r.callId === String(which)) ?? null);
  return { quote: q, ranked };
}

export { KIT };
