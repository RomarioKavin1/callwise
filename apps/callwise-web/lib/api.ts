import "server-only";
// Typed fetchers for the Callwise market API. The API base comes from ENS (`agent-endpoint[x402]` on the market
// name); NEXT_PUBLIC_CALLWISE_API is used only when ENS can't be read or has no endpoint. Each fetcher falls back
// to the labelled demo data in ./mock.ts when no API answers, and says so in `source`. Demo data is never
// reported as live.
import { API } from "./config";
import { readApiBase } from "./ens";
import { MOCK_SELLERS, MOCK_STATS, mockCalls, mockSettlements } from "./mock";
import type { Board, Call, Seller, Settlement, Sourced, Stats } from "./types";

const TIMEOUT_MS = 6000;

function items<T>(body: unknown): T[] | null {
  if (Array.isArray(body)) return body as T[];
  if (body && typeof body === "object" && Array.isArray((body as { items?: unknown }).items)) return (body as { items: T[] }).items;
  return null;
}

/** Where the API base came from on this read. */
export type ApiBase = { url: string; source: "ens" | "env" } | null;

/** ENS first; the env var only when ENS fails. */
export async function apiBase(): Promise<ApiBase> {
  const fromEns = await readApiBase().catch(() => null);
  if (fromEns) return { url: fromEns, source: "ens" };
  return API ? { url: API, source: "env" } : null;
}

async function getFrom(base: ApiBase, path: string): Promise<unknown> {
  if (!base) throw new Error("no market API: ENS has no agent-endpoint[x402] and NEXT_PUBLIC_CALLWISE_API is not set");
  const res = await fetch(`${base.url}${path}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    next: { revalidate: 15 },
    headers: { accept: "application/json" },
  });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

async function withFallback<T>(load: () => Promise<T | null>, demo: () => T): Promise<Sourced<T>> {
  try {
    const data = await load();
    if (data !== null) return { data, source: "live" };
  } catch {
    // fall through to demo data
  }
  return { data: demo(), source: "demo" };
}

/** Calls still sealed: posted and not yet settled (open to buy, sold out, or waiting for settlement). */
const sealed = (c: Call) => c.status !== "settled";

export async function getBoard(): Promise<Board> {
  const now = Date.now();
  let topics: Board["topics"] = null;
  const base = await apiBase();
  const get = (path: string) => getFrom(base, path);
  const [sellers, calls, settlements, stats] = await Promise.all([
    withFallback(async () => items<Seller>(await get("/sellers")), () => MOCK_SELLERS),
    withFallback(async () => items<Call>(await get("/calls"))?.filter(sealed) ?? null, () => mockCalls(now)),
    withFallback(async () => items<Settlement>(await get("/settlements")), () => mockSettlements(now)),
    withFallback(
      async () => {
        const b = (await get("/stats")) as (Stats & { topics?: Board["topics"] }) | null;
        if (!b || typeof b.revenueHbar !== "number") return null;
        topics = b.topics ?? null;
        return b;
      },
      () => MOCK_STATS,
    ),
  ]);
  return { sellers, calls, settlements, stats, topics, now, api: base };
}
