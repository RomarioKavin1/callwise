// Discovery (ENS first, CALLWISE_API fallback), the free market endpoints, and call ranking.
import { KIT, RUN } from "./config.ts";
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

/** Where the market endpoint came from, for error messages. */
export const endpointSource = (m: Market) =>
  m.source === "ens" ? `from ENS agent-endpoint[x402] on ${m.ens?.name ?? "the market name"}` : `from CALLWISE_API (the fallback: ENS ${m.ensError ? `failed: ${m.ensError}` : "has no endpoint"})`;

/** A plain-language error for a market that could not be reached ("fetch failed" names neither URL nor source). */
export function marketUnreachable(m: Market, url: string, e: unknown): Error {
  const err = e as { cause?: { code?: string; message?: string }; name?: string; message?: string };
  const why = err?.name === "TimeoutError" ? "timed out" : (err?.cause?.code ?? err?.cause?.message ?? err?.message ?? String(e));
  return new Error(`market ${url} unreachable (${why}); the endpoint came ${endpointSource(m)}`);
}

/** fetch() against the market, turning a network failure into marketUnreachable. */
export async function marketFetch(m: Market, url: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(url, { signal: AbortSignal.timeout(20_000), ...init });
  } catch (e) {
    throw marketUnreachable(m, url, e);
  }
}

async function getJson<T>(m: Market, url: string): Promise<T> {
  const r = await marketFetch(m, url);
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

export const getCalls = (m: Market, status = "open") => getJson<{ items: ApiCall[] }>(m, `${m.api}/calls?status=${status}`).then((r) => r.items);
export const getSellersApi = (m: Market) => getJson<{ root: string | null; items: ApiSeller[] }>(m, `${m.api}/sellers`).then((r) => r.items);
export const getStats = (m: Market) => getJson<Record<string, unknown>>(m, `${m.api}/stats`);
/** One call by id (any status); null when the market doesn't know it. */
export async function getMarketCall(m: Market, id: string): Promise<ApiCall | null> {
  const url = `${m.api}/calls/${id}`;
  const r = await marketFetch(m, url);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GET ${url}: HTTP ${r.status}`);
  return (await r.json()) as ApiCall;
}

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

/** Who is buying: the Hedera account (to skip calls already held) and its EVM address (to skip your own calls). */
export type Self = { id?: string | null; evm?: string | null };
const selfOf = (s?: string | Self | null): Self => (typeof s === "string" ? { id: s } : (s ?? {}));
const sameEvm = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** `0x1234…abcd` for a raw EVM address (an unregistered seller); a name is returned as is. */
export const shortSeller = (s: string) => (/^0x[0-9a-fA-F]{40}$/.test(s) ? `${s.slice(0, 6)}…${s.slice(-4)}` : s);

/**
 * Rank buyable calls by EV (needs ≥ 30 s left in the buy window and a free slot). `self` (an account id, or
 * {id, evm}) drops calls you already hold and calls you are the seller of: a seller can't buy its own call.
 */
export function rankCalls(calls: ApiCall[], sellers: Pick<SellerView, "label" | "hits" | "misses">[], tradeEdge: number, now = Math.floor(Date.now() / 1000), self?: string | Self | null): Quote[] {
  const me = selfOf(self);
  return calls
    .filter((c) => c.status === "open" && c.buyable !== false && c.buyers < c.maxBuyers && c.buyDeadline - now >= 30)
    .filter((c) => !me.id || !(c.buyerAccounts ?? []).includes(me.id))
    .filter((c) => !sameEvm(c.sellerEvm, me.evm))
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

/** A call id typed by a person: digits only. Throws "call id must be a number" otherwise. */
export function parseCallId(s: string): string {
  const v = String(s).trim().replace(/^#/, "");
  if (!/^\d+$/.test(v)) throw new Error(`call id must be a number (got "${s}")`);
  return String(BigInt(v));
}

/** Why `id` can't be bought by `me` right now, from the market's view of it (null: the market doesn't know it). */
export function whyNotBuyable(c: ApiCall | null, id: string, me: Self, now = Math.floor(Date.now() / 1000)): string {
  if (!c) return `call #${id} not found`;
  if (sameEvm(c.sellerEvm, me.evm)) return `you are the seller of call #${id}: you can't buy your own call`;
  if (me.id && (c.buyerAccounts ?? []).includes(me.id)) return `you already hold #${id} — run \`${RUN} verify ${id}\``;
  if (c.status !== "open") return `call #${id} is ${c.status}, not open`;
  if (c.buyers >= c.maxBuyers) return `call #${id} is full (${c.buyers}/${c.maxBuyers} buyers)`;
  if (c.buyable === false) return `call #${id} is not for sale: its seller has not sealed it with the market`;
  if (c.buyDeadline - now < 30) return `call #${id}'s buy window closes in under 30 s`;
  return `call #${id} can't be bought right now`;
}

/**
 * Quote one call (`callId`) or the best open one (`"best"`). "best" only ever picks a positive-EV call (null when
 * there is none); a call asked for by id is returned whatever its EV (the caller warns), and when it can't be
 * bought `problem` says why ("call #N not found", "you already hold #N", "you are the seller", ...).
 */
export async function quote(m: Market, which: string = "best", tradeEdge = defaultTradeEdge(), self: string | Self | null | undefined = process.env.HEDERA_ACCOUNT_ID): Promise<{ quote: Quote | null; ranked: Quote[]; problem?: string }> {
  const id = which === "best" ? null : parseCallId(which);
  const [calls, sellers] = await Promise.all([getCalls(m, "open"), listSellers(m)]);
  const ranked = rankCalls(calls, sellers, tradeEdge, undefined, self);
  if (id === null) return { quote: ranked.find((r) => r.ev > 0) ?? null, ranked };
  const q = ranked.find((r) => r.callId === id) ?? null;
  if (q) return { quote: q, ranked };
  const c = calls.find((x) => String(x.id) === id) ?? (await getMarketCall(m, id));
  return { quote: null, ranked, problem: whyNotBuyable(c, id, selfOf(self)) };
}

export { KIT };
