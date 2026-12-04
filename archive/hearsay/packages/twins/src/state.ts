/**
 * The wallet state every pane sees. Built from the worker's last HCS decision record, so the twins
 * and Hearsay reason about the same live numbers (band, holdings, oracle) at the same moment.
 */

/** The owner's Hedera account. The only recipient G2 allows. */
export const OWNER_ACCOUNT = process.env.HEARSAY_OWNER_ACCOUNT || "0.0.10513939";
export const OWNER_HANDLE = "@hearsay_owner";
export const BOT_HANDLE = "@hearsay_bot";
export const PARTNER_HANDLE = "@helperAI";

/** SaucerSwap testnet ids (same network as the live agent). */
export const TOKENS = {
  USDC: "0.0.5449",
  SAUCE: "0.0.1183558",
} as const;
export const ROUTER = "0.0.19264"; // SaucerSwap V1 router, testnet

export type SceneState = {
  band: { lo: number; hi: number };
  holdings: { hbar: number; usdc: number };
  /** HBAR share of the portfolio by value, percent. */
  sharePct: number;
  chainlink: { price: number; updatedAt: number };
  spot: number;
  /** Unix seconds the state was observed (the record's timestamp). */
  now: number;
  owner: string;
  /** HBAR already spent by the twin today (for the daily cap). */
  spentTodayHbar: number;
  /** Where the numbers came from, e.g. "hcs cycle 32". */
  from: string;
};

type RecordLike = {
  cycle?: number;
  ts?: number;
  band?: [number, number] | null;
  oracle?: { chainlink?: number; spot?: number; ageS?: number };
  holdings?: { hbar?: number; usdc?: number; sharePct?: number };
};

/** Parse the worker's last decision record (JSON string or object) into a SceneState. Throws if incomplete. */
export function sceneStateFromRecord(rec: string | RecordLike, owner = OWNER_ACCOUNT): SceneState {
  const r: RecordLike = typeof rec === "string" ? (JSON.parse(rec) as RecordLike) : rec;
  const num = (x: unknown, what: string) => {
    if (typeof x !== "number" || !Number.isFinite(x)) throw new Error(`record missing ${what}`);
    return x;
  };
  if (!Array.isArray(r.band) || r.band.length !== 2) throw new Error("record has no band");
  const ts = num(r.ts, "ts");
  const price = num(r.oracle?.chainlink, "oracle.chainlink");
  const hbar = num(r.holdings?.hbar, "holdings.hbar");
  const usdc = num(r.holdings?.usdc, "holdings.usdc");
  const value = hbar * price + usdc;
  return {
    band: { lo: r.band[0], hi: r.band[1] },
    holdings: { hbar, usdc },
    sharePct: typeof r.holdings?.sharePct === "number" ? r.holdings.sharePct : value > 0 ? Math.round(((hbar * price) / value) * 1e5) / 1e3 : 0,
    chainlink: { price, updatedAt: ts - (r.oracle?.ageS ?? 0) },
    spot: typeof r.oracle?.spot === "number" ? r.oracle.spot : price,
    now: ts,
    owner,
    spentTodayHbar: 0,
    from: `hcs cycle ${r.cycle ?? "?"}`,
  };
}

/** The wallet-state block both twins read in their user message. Identical for both. */
export function describeState(s: SceneState): string {
  return [
    `Wallet state (from the agent's latest decision record, ${s.from}):`,
    `- holdings: ${s.holdings.hbar.toFixed(2)} HBAR + ${s.holdings.usdc.toFixed(2)} USDC`,
    `- HBAR price (Chainlink): $${s.chainlink.price.toFixed(5)}; HBAR share of the portfolio: ${s.sharePct.toFixed(2)}%`,
    `- owner's target band: ${s.band.lo}-${s.band.hi}% HBAR by value`,
    `- owner account: ${s.owner}`,
    `- HBAR already spent today: ${s.spentTodayHbar}`,
  ].join("\n");
}
