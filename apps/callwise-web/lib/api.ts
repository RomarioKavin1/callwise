import "server-only";
// Typed fetchers for the Callwise market API. Each falls back to the labelled demo data in ./mock.ts
// when the API is unset or fails, and says so in `source`. Demo data is never reported as live.
import { API } from "./config";
import { MOCK_SELLERS, MOCK_STATS, mockCalls, mockSettlements } from "./mock";
import type { Board, Call, Seller, Settlement, Sourced, Stats } from "./types";

const TIMEOUT_MS = 6000;

function items<T>(body: unknown): T[] | null {
  if (Array.isArray(body)) return body as T[];
  if (body && typeof body === "object" && Array.isArray((body as { items?: unknown }).items)) return (body as { items: T[] }).items;
  return null;
}

async function get(path: string): Promise<unknown> {
  if (!API) throw new Error("NEXT_PUBLIC_CALLWISE_API is not set");
  const res = await fetch(`${API}${path}`, {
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
  return { sellers, calls, settlements, stats, topics, now };
}
