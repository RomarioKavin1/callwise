// callwise-ens: read Callwise live from Sepolia ENSv2 (Universal Resolver) and write seller records
// with the per-key roles setup granted. The only fixed input is the root name: the argument,
// env CALLWISE_ENS, or state.json. Everything else (sellers, contract, stats) is read from ENS.
import { Interface, Wallet, ZeroAddress, dnsEncode, namehash, type ContractTransactionResponse } from "ethers";
import {
  MARKET_KEY_ENV,
  PITCH_KEYS,
  STATS_KEYS,
  contracts,
  getProvider,
  resolverAt,
  type PitchKey,
  type StatsKey,
} from "./config.ts";
import { env, loadEnv } from "./env.ts";
import { loadState } from "./state.ts";

export { PITCH_KEYS, STATS_KEYS, type PitchKey, type StatsKey } from "./config.ts";
export { txLink, addrLink, ETHERSCAN } from "./config.ts";
// Seller subnames (setup and the market's outside-seller registration).
export { registerSeller, sellerLabelTaken, checkSellerLabel, SELLER_LABEL_RE, RESERVED_LABELS, RESERVED_PREFIXES, type RegisterSellerOpts, type RegisterSellerResult } from "./subnames.ts";

const resolverIface = new Interface([
  "function text(bytes32 node, string key) view returns (string)",
  "function addr(bytes32 node, uint256 coinType) view returns (bytes)",
]);

/** The root name: explicit argument, else env CALLWISE_ENS, else state.json. */
export function callwiseRoot(rootName?: string): string {
  loadEnv();
  const name = rootName || process.env.CALLWISE_ENS || loadState().name;
  if (!name) throw new Error("no Callwise root: pass one, set CALLWISE_ENS, or run `pnpm --filter callwise-ens setup`");
  return name;
}

/** One text record via the Universal Resolver. Returns "" if unset or the name does not resolve. */
export async function urText(name: string, key: string): Promise<string> {
  const { ur } = contracts();
  const data = resolverIface.encodeFunctionData("text", [namehash(name), key]);
  try {
    const [result] = (await ur.resolve(dnsEncode(name, 255), data)) as [string, string];
    return resolverIface.decodeFunctionResult("text", result)[0] as string;
  } catch {
    return "";
  }
}

/** The resolver the Universal Resolver finds for a name (zero address if none). */
export async function urResolverOf(name: string): Promise<string> {
  const { ur } = contracts();
  try {
    const [resolver] = (await ur.findResolver(dnsEncode(name, 255))) as [string];
    return resolver;
  } catch {
    return ZeroAddress;
  }
}

export async function urTexts(name: string, keys: readonly string[]): Promise<Record<string, string>> {
  const values = await Promise.all(keys.map((k) => urText(name, k)));
  return Object.fromEntries(keys.map((k, i) => [k, values[i]]));
}

const num = (s: string): number | null => (s === "" || !Number.isFinite(Number(s)) ? null : Number(s));
const json = (s: string): unknown => {
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};

export interface CallwiseSeller {
  label: string;
  name: string;
  payTo: string;
  x402: string;
  mcp: string;
  /** `callwise.stats`, JSON-parsed when it is JSON (raw string otherwise; null if unset). */
  stats: unknown;
  /** `callwise.wilson` as a number (null if unset or not numeric). */
  wilson: number | null;
  confidence: number | null;
  asof: string;
  proof: string;
  description: string;
  agentContext: string;
  url: string;
}

export interface CallwiseMarket {
  name: string;
  payTo: string;
  x402: string;
  mcp: string;
  proof: string;
  asof: string;
  description: string;
  agentContext: string;
  url: string;
}

export interface Callwise {
  root: string;
  /** `callwise.contract` on the root, e.g. `hedera:testnet:0.0.123`. */
  contract: string;
  url: string;
  agentContext: string;
  market: CallwiseMarket;
  sellers: CallwiseSeller[];
}

const ALL_KEYS = [...PITCH_KEYS, ...STATS_KEYS] as const;

async function readName(name: string) {
  return urTexts(name, ALL_KEYS);
}

/** Read Callwise live from ENS. Sellers come from the root's `callwise.sellers` record. */
export async function resolveCallwise(rootName?: string): Promise<Callwise> {
  const root = callwiseRoot(rootName);
  const r = await urTexts(root, ["callwise.contract", "callwise.sellers", "callwise.market", "url", "agent-context"]);
  const labels = r["callwise.sellers"].split(",").map((s) => s.trim()).filter(Boolean);
  const marketName = r["callwise.market"] || `market.${root}`;
  const [m, ...sellerRecs] = await Promise.all([readName(marketName), ...labels.map((l) => readName(`${l}.${root}`))]);
  return {
    root,
    contract: r["callwise.contract"],
    url: r.url,
    agentContext: r["agent-context"],
    market: {
      name: marketName,
      payTo: m["callwise.payTo"],
      x402: m["agent-endpoint[x402]"],
      mcp: m["agent-endpoint[mcp]"],
      proof: m["callwise.proof"],
      asof: m["callwise.asof"],
      description: m.description,
      agentContext: m["agent-context"],
      url: m.url,
    },
    sellers: labels.map((label, i) => {
      const s = sellerRecs[i];
      return {
        label,
        name: `${label}.${root}`,
        payTo: s["callwise.payTo"],
        x402: s["agent-endpoint[x402]"],
        mcp: s["agent-endpoint[mcp]"],
        stats: json(s["callwise.stats"]),
        wilson: num(s["callwise.wilson"]),
        confidence: num(s["callwise.confidence"]),
        asof: s["callwise.asof"],
        proof: s["callwise.proof"],
        description: s.description,
        agentContext: s["agent-context"],
        url: s.url,
      };
    }),
  };
}

// ---------------------------------------------------------------- writes

export type StatsRecord = Partial<Record<StatsKey, string | number | object>>;
export type PitchRecord = Partial<Record<PitchKey, string>>;

const asText = (v: string | number | object) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : JSON.stringify(v));

function signerOf(key: string | Wallet): Wallet {
  return typeof key === "string" ? new Wallet(key, getProvider()) : key.connect(getProvider());
}

export interface WriteResult {
  name: string;
  hash: string;
  keys: string[];
}

/**
 * Write text records on `<label>.<root>` in one tx (multicall when more than one key).
 * The resolver is found live via the Universal Resolver. Waits for 1 confirmation.
 */
export async function writeTexts(
  label: string,
  record: Record<string, string | number | object | undefined>,
  key: string | Wallet,
  rootName?: string,
): Promise<WriteResult> {
  const root = callwiseRoot(rootName);
  const name = label === "" || label === root ? root : `${label}.${root}`;
  const entries = Object.entries(record).filter(([, v]) => v !== undefined) as [string, string | number | object][];
  if (!entries.length) throw new Error("nothing to write");
  const resolverAddr = await urResolverOf(name);
  if (resolverAddr === ZeroAddress) throw new Error(`${name} has no resolver`);
  const res = resolverAt(resolverAddr, signerOf(key));
  const dns = dnsEncode(name, 255);
  let tx: ContractTransactionResponse;
  if (entries.length === 1) {
    const [k, v] = entries[0];
    tx = (await res.setText(dns, k, asText(v))) as ContractTransactionResponse;
  } else {
    const calls = entries.map(([k, v]) => res.interface.encodeFunctionData("setText", [dns, k, asText(v)]));
    tx = (await res.multicall(calls)) as ContractTransactionResponse;
  }
  const rc = await tx.wait();
  if (!rc || rc.status !== 1) throw new Error(`write to ${name} failed (${tx.hash})`);
  return { name, hash: tx.hash, keys: entries.map(([k]) => k) };
}

/**
 * Market key writes stats keys on a seller subname (or "market"). Uses CW_MARKET_SEPOLIA_KEY unless `key` is given.
 * Only STATS_KEYS are accepted; the resolver would refuse anything else from this key anyway.
 */
export async function writeStats(sellerLabel: string, record: StatsRecord, key?: string | Wallet, rootName?: string): Promise<WriteResult> {
  for (const k of Object.keys(record)) if (!(STATS_KEYS as readonly string[]).includes(k)) throw new Error(`not a stats key: ${k}`);
  return writeTexts(sellerLabel, record, key ?? env(MARKET_KEY_ENV), rootName);
}

/** A seller writes its own pitch keys (description, agent-context, url) with its own key. */
export async function writePitch(sellerLabel: string, record: PitchRecord, key: string | Wallet, rootName?: string): Promise<WriteResult> {
  for (const k of Object.keys(record)) if (!(PITCH_KEYS as readonly string[]).includes(k)) throw new Error(`not a pitch key: ${k}`);
  return writeTexts(sellerLabel, record, key, rootName);
}
