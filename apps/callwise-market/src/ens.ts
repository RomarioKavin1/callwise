// Thin adapter over packages/callwise-ens (loaded lazily, so the market runs before ENS setup is done).
// The market key (CW_MARKET_SEPOLIA_KEY) writes only the stats keys on each seller's subname.
import type { SellerStatsRecord } from "./stats.ts";

type EnsModule = {
  callwiseRoot(root?: string): string;
  resolveCallwise(root?: string): Promise<any>;
  writeStats(label: string, record: Record<string, string | number | object>, key?: string, root?: string): Promise<{ name: string; hash: string; keys: string[] }>;
  checkSellerLabel(label: string): string | null;
  sellerLabelTaken(label: string, root?: string): Promise<boolean>;
  registerSeller(o: { label: string; sellerAddr: string; description: string; url?: string; onTx?: (step: string, hash: string) => void }): Promise<{ name: string; resolver: string; txs: Record<string, string>; created: boolean }>;
};

let mod: EnsModule | null | undefined;
async function load(): Promise<EnsModule | null> {
  if (mod !== undefined) return mod;
  try {
    const m = (await import("callwise-ens")) as unknown as EnsModule;
    m.callwiseRoot(); // throws when there is no root yet
    mod = m;
  } catch {
    mod = null;
    setTimeout(() => (mod = undefined), 5 * 60_000).unref(); // look again later
  }
  return mod;
}

export async function ensReady(): Promise<string | null> {
  const m = await load();
  return m ? m.callwiseRoot() : null;
}

/** The records written for one seller. Values are short strings (gas on Sepolia). */
export type StatsExtra = { payTo?: string; x402?: string };

export function statsTexts(r: SellerStatsRecord, extra: StatsExtra = {}): Record<string, string> {
  return {
    "callwise.stats": JSON.stringify({ posted: r.posted, hits: r.hits, misses: r.misses, voids: r.voids, unrevealed: r.unrevealed, settled: r.settled, hitRate: r.hitRate }),
    "callwise.wilson": String(r.wilson),
    "callwise.confidence": String(r.confidence),
    "callwise.asof": String(r.asof),
    "callwise.proof": r.proof,
    ...(extra.payTo ? { "callwise.payTo": extra.payTo } : {}),
    ...(extra.x402 ? { "agent-endpoint[x402]": extra.x402 } : {}),
  };
}

export async function writeSellerStats(label: string, r: SellerStatsRecord, extra: StatsExtra = {}): Promise<{ name: string; hash: string } | null> {
  const m = await load();
  if (!m) return null;
  const w = await m.writeStats(label, statsTexts(r, extra));
  return { name: w.name, hash: w.hash };
}

export async function writeMarketRecords(record: Record<string, string>): Promise<{ name: string; hash: string } | null> {
  const m = await load();
  if (!m) return null;
  const w = await m.writeStats("market", record);
  return { name: w.name, hash: w.hash };
}

/** Stats-role keys on a seller's name (e.g. its x402 endpoint), written with the market key. */
export async function writeSellerRecords(label: string, record: Record<string, string>): Promise<{ name: string; hash: string } | null> {
  const m = await load();
  if (!m) return null;
  const w = await m.writeStats(label, record);
  return { name: w.name, hash: w.hash };
}

let cache: { at: number; v: any } | null = null;
/** Live read via the Universal Resolver, cached 60 s. */
export async function readCallwise(): Promise<any | null> {
  const m = await load();
  if (!m) return null;
  if (cache && Date.now() - cache.at < 60_000) return cache.v;
  const v = await m.resolveCallwise();
  cache = { at: Date.now(), v };
  return v;
}

/** The ENS module for outside-seller registration (null until ENS is set up). */
export async function ensModule(): Promise<Pick<EnsModule, "checkSellerLabel" | "sellerLabelTaken" | "registerSeller"> | null> {
  return load();
}

/** Drop the cached Callwise read (after a new seller is listed on the root). */
export function invalidateEnsCache() {
  cache = null;
}
