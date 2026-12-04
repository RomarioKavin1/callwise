// Minimal read-only Callwise discovery over ENS (Sepolia, ENSv2 Universal Resolver). No keys, no writes.
// Standalone on purpose so the kit installs outside this monorepo with plain `npm install`.
import { Contract, Interface, JsonRpcProvider, dnsEncode, namehash } from "ethers";
import { KIT } from "./config.ts";

const UR_ABI = [
  "function resolve(bytes name, bytes data) view returns (bytes, address)",
];
const TEXT = new Interface(["function text(bytes32 node, string key) view returns (string)"]);

let provider: JsonRpcProvider | null = null;
const getProvider = () => (provider ??= new JsonRpcProvider(KIT.sepoliaRpc, 11155111, { staticNetwork: true }));

/** The RPC could not be reached or answered badly: unlike a missing record, this is never read as "". */
export class EnsRpcError extends Error {}

const rpcHost = () => {
  try {
    return new URL(KIT.sepoliaRpc).host;
  } catch {
    return KIT.sepoliaRpc;
  }
};

/**
 * Is this error a revert (the Universal Resolver says the name or record does not exist) rather than a transport
 * failure? Only a revert, or an undecodable answer, means "no record".
 */
export const isMissingRecord = (e: unknown) => {
  const code = (e as { code?: string })?.code;
  return code === "CALL_EXCEPTION" || code === "BAD_DATA";
};

/** A text record; "" when the name or record does not exist. Throws EnsRpcError when Sepolia can't be read. */
export async function ensText(name: string, key: string): Promise<string> {
  const ur = new Contract(KIT.universalResolver, UR_ABI, getProvider());
  try {
    const [res] = (await ur.resolve(dnsEncode(name, 255), TEXT.encodeFunctionData("text", [namehash(name), key]))) as [string];
    return TEXT.decodeFunctionResult("text", res)[0] as string;
  } catch (e) {
    if (isMissingRecord(e)) return "";
    const why = String((e as { code?: string })?.code ?? (e as Error)?.message ?? e).slice(0, 60);
    throw new EnsRpcError(`Sepolia RPC ${rpcHost()} unreachable (${why}); set SEPOLIA_RPC to another Sepolia endpoint`);
  }
}

export async function ensTexts<K extends string>(name: string, keys: readonly K[]): Promise<Record<K, string>> {
  const v = await Promise.all(keys.map((k) => ensText(name, k)));
  return Object.fromEntries(keys.map((k, i) => [k, v[i]])) as Record<K, string>;
}

const SELLER_KEYS = ["callwise.stats", "callwise.wilson", "callwise.confidence", "callwise.asof", "callwise.proof", "callwise.payTo", "description"] as const;
const MARKET_KEYS = ["agent-endpoint[x402]", "agent-endpoint[mcp]", "callwise.payTo", "callwise.proof"] as const;

export type EnsSeller = {
  label: string;
  name: string;
  /** Hedera account id, from `callwise.payTo` (`hedera:testnet:0.0.N`). */
  account: string | null;
  stats: { posted?: number; hits?: number; misses?: number; voids?: number; unrevealed?: number; settled?: number; hitRate?: number } | null;
  wilson: number | null;
  confidence: number | null;
  asof: string;
  proof: string;
  description: string;
};

export type EnsMarket = {
  root: string;
  name: string;
  contract: string;
  /** `callwise.contract.previous`: the retired CallEscrow (v1), whose calls are ids below 1000. */
  previousContract: string;
  /** Raw `agent-endpoint[x402]` on the market name. */
  x402: string;
  mcp: string;
  /** Hedera account id that x402 must pay (from `callwise.payTo`). */
  payTo: string | null;
  proof: string;
  sellers: EnsSeller[];
};

const acct = (s: string) => (/(0\.0\.\d+)$/.exec(s.trim())?.[1] ?? null);
const num = (s: string) => (s !== "" && Number.isFinite(Number(s)) ? Number(s) : null);
const parse = (s: string) => {
  try {
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
};

/** Read the market and all sellers from the Callwise root name. */
export async function readEns(root = KIT.ensRoot): Promise<EnsMarket> {
  const r = await ensTexts(root, ["callwise.contract", "callwise.contract.previous", "callwise.sellers", "callwise.market"] as const);
  if (!r["callwise.sellers"] && !r["callwise.market"]) throw new Error(`${root} has no Callwise records`);
  const marketName = r["callwise.market"] || `market.${root}`;
  const labels = r["callwise.sellers"].split(",").map((s) => s.trim()).filter(Boolean);
  const [m, ...ss] = await Promise.all([ensTexts(marketName, MARKET_KEYS), ...labels.map((l) => ensTexts(`${l}.${root}`, SELLER_KEYS))]);
  return {
    root,
    name: marketName,
    contract: r["callwise.contract"],
    previousContract: r["callwise.contract.previous"],
    x402: m["agent-endpoint[x402]"],
    mcp: m["agent-endpoint[mcp]"],
    payTo: acct(m["callwise.payTo"]),
    proof: m["callwise.proof"],
    sellers: labels.map((label, i) => ({
      label,
      name: `${label}.${root}`,
      account: acct(ss[i]["callwise.payTo"]),
      stats: parse(ss[i]["callwise.stats"]),
      wilson: num(ss[i]["callwise.wilson"]),
      confidence: num(ss[i]["callwise.confidence"]),
      asof: ss[i]["callwise.asof"],
      proof: ss[i]["callwise.proof"],
      description: ss[i].description,
    })),
  };
}

/** `agent-endpoint[x402]` may be the API base or the buy URL template; return the API base. */
export function apiBaseFrom(endpoint: string): string | null {
  const e = endpoint.trim();
  if (!/^https?:\/\//.test(e)) return null;
  const i = e.indexOf("/calls");
  return (i >= 0 ? e.slice(0, i) : e).replace(/\/+$/, "");
}
