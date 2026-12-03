import "server-only";
// Typed fetchers for the Callwise API. Each falls back to the labelled demo data in ./mock.ts
// when the API is unset or fails, and says so in `source`. Demo data is never reported as live.
import { API } from "./config";
import { MOCK_SELLERS, MOCK_STATS, mockCalls, mockSettlements } from "./mock";
import type { Board, Call, Seller, Settlement, Sourced, Stats } from "./types";

const TIMEOUT_MS = 3000;
export const REVALIDATE_S = 15;

/** Accepts a bare array or `{ items: [...] }` / `{ data: [...] }`. */
function list<T>(body: unknown): T[] | null {
  if (Array.isArray(body)) return body as T[];
  if (body && typeof body === "object") {
    const o = body as Record<string, unknown>;
    if (Array.isArray(o.items)) return o.items as T[];
    if (Array.isArray(o.data)) return o.data as T[];
  }
  return null;
}

async function get(path: string): Promise<unknown> {
  if (!API) throw new Error("NEXT_PUBLIC_CALLWISE_API is not set");
  const res = await fetch(`${API}${path}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    next: { revalidate: REVALIDATE_S },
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

export const getSellers = () => withFallback(async () => list<Seller>(await get("/sellers")), () => MOCK_SELLERS);
export const getCalls = (now: number) => withFallback(async () => list<Call>(await get("/calls")), () => mockCalls(now));
export const getSettlements = (now: number) => withFallback(async () => list<Settlement>(await get("/settlements")), () => mockSettlements(now));
export const getStats = () =>
  withFallback(
    async () => {
      const b = (await get("/stats")) as Partial<Stats> | null;
      return b && typeof b.callsSettled === "number" ? (b as Stats) : null;
    },
    () => MOCK_STATS,
  );

export async function getBoard(): Promise<Board> {
  const now = Date.now();
  const [sellers, calls, settlements, stats] = await Promise.all([getSellers(), getCalls(now), getSettlements(now), getStats()]);
  return { sellers, calls, settlements, stats };
}
