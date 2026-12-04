import "server-only";
// Live ENS reads (Sepolia, ENSv2 Universal Resolver), checked against the chain they claim to mirror.
// The only fixed input is the root name in CALLWISE_ENS. Sellers, their Hedera accounts and the contract
// all come from ENS records; the on-chain side is read from the Hedera mirror node, not from the market API.
// Cached for 60 s across requests.
import { AbiCoder, Contract, Interface, JsonRpcProvider, dnsEncode, id, namehash } from "ethers";
import { unstable_cache } from "next/cache";

export const ENS_ROOT = process.env.CALLWISE_ENS || "";
const RPC = process.env.SEPOLIA_RPC || "https://ethereum-sepolia-rpc.publicnode.com";
const MIRROR = "https://testnet.mirrornode.hedera.com/api/v1";
/** ENSv2 Universal Resolver on Sepolia. */
const UNIVERSAL_RESOLVER = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const TIMEOUT_MS = 8000;

/** The raw text records shown on the page, in display order. */
export const SHOWN_KEYS = ["callwise.wilson", "callwise.stats", "agent-endpoint[x402]", "callwise.proof"] as const;
const READ_KEYS = [...SHOWN_KEYS, "callwise.payTo"] as const;

export type ChainCheck = {
  status: "verified" | "mismatch" | "unknown";
  /** Wilson lower bound recomputed from on-chain `sellerStats`. */
  wilson: number | null;
  hits: number | null;
  misses: number | null;
  voids: number | null;
  contract: string | null;
};

export type EnsSeller = {
  name: string;
  records: Record<(typeof SHOWN_KEYS)[number], string>;
  check: ChainCheck;
};

export type EnsRead = { root: string; contract: string; sellers: EnsSeller[]; readAt: number } | { root: string; error: string; readAt: number };

const textIface = new Interface(["function text(bytes32 node, string key) view returns (string)"]);

async function texts(ur: Contract, name: string, keys: readonly string[]): Promise<Record<string, string>> {
  const values = await Promise.all(
    keys.map(async (key) => {
      try {
        const [data] = (await ur.resolve(dnsEncode(name, 255), textIface.encodeFunctionData("text", [namehash(name), key]))) as [string];
        return textIface.decodeFunctionResult("text", data)[0] as string;
      } catch {
        return "";
      }
    }),
  );
  return Object.fromEntries(keys.map((k, i) => [k, values[i]]));
}

/** Wilson score lower bound, z = 1.96, rounded to 4 places (same maths the market writes to ENS). */
export function wilsonLower(hits: number, n: number, z = 1.96): number {
  if (n <= 0) return 0;
  const p = hits / n;
  const z2 = z * z;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return Math.round(Math.max(0, (centre - margin) / (1 + z2 / n)) * 10_000) / 10_000;
}

async function mirror<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${MIRROR}${path}`, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`mirror ${path}: HTTP ${res.status}`);
  return res.json() as Promise<T>;
}

const hederaId = (s: string) => s.match(/0\.0\.\d+/)?.[0] ?? null;
const SELLER_STATS = id("sellerStats(address)").slice(0, 10);

/** `sellerStats(seller)` on the contract, read through the mirror node. */
async function onchainStats(contractId: string, accountId: string) {
  const [c, a] = await Promise.all([
    mirror<{ evm_address: string }>(`/contracts/${contractId}`),
    mirror<{ evm_address: string }>(`/accounts/${accountId}`),
  ]);
  const data = SELLER_STATS + AbiCoder.defaultAbiCoder().encode(["address"], [a.evm_address]).slice(2);
  const { result } = await mirror<{ result: string }>("/contracts/call", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to: c.evm_address, data, block: "latest" }),
  });
  const [, hits, misses, voids] = AbiCoder.defaultAbiCoder().decode(["uint256", "uint256", "uint256", "uint256", "uint256", "uint256", "uint256"], result);
  return { hits: Number(hits), misses: Number(misses), voids: Number(voids) };
}

async function check(rec: Record<string, string>, rootContract: string): Promise<ChainCheck> {
  const contract = hederaId(rec["callwise.proof"]) ?? hederaId(rootContract);
  const account = hederaId(rec["callwise.payTo"]);
  const none: ChainCheck = { status: "unknown", wilson: null, hits: null, misses: null, voids: null, contract };
  if (!contract || !account) return none;
  try {
    const s = await onchainStats(contract, account);
    const wilson = wilsonLower(s.hits, s.hits + s.misses);
    const ensWilson = rec["callwise.wilson"] === "" ? NaN : Number(rec["callwise.wilson"]);
    let statsOk = true;
    try {
      const st = rec["callwise.stats"] ? (JSON.parse(rec["callwise.stats"]) as Partial<Record<"hits" | "misses" | "voids", number>>) : null;
      if (st) statsOk = st.hits === s.hits && st.misses === s.misses && st.voids === s.voids;
    } catch {
      statsOk = false;
    }
    const ok = Math.abs(ensWilson - wilson) < 0.00015 && statsOk;
    return { status: ok ? "verified" : "mismatch", wilson, ...s, contract };
  } catch {
    return none;
  }
}

async function read(root: string): Promise<EnsRead> {
  const readAt = Date.now();
  if (!root) return { root, error: "CALLWISE_ENS is not set", readAt };
  try {
    const provider = new JsonRpcProvider(RPC, 11155111, { staticNetwork: true });
    const ur = new Contract(UNIVERSAL_RESOLVER, ["function resolve(bytes name, bytes data) view returns (bytes, address)"], provider);
    const r = await texts(ur, root, ["callwise.sellers", "callwise.contract"]);
    const labels = r["callwise.sellers"].split(",").map((s) => s.trim()).filter(Boolean);
    if (!labels.length) return { root, error: "no callwise.sellers record", readAt };
    const sellers = await Promise.all(
      labels.map(async (label) => {
        const name = `${label}.${root}`;
        const rec = await texts(ur, name, READ_KEYS);
        const records = Object.fromEntries(SHOWN_KEYS.map((k) => [k, rec[k]])) as EnsSeller["records"];
        return { name, records, check: await check(rec, r["callwise.contract"]) };
      }),
    );
    provider.destroy();
    return { root, contract: r["callwise.contract"], sellers, readAt };
  } catch (e) {
    return { root, error: e instanceof Error ? e.message.slice(0, 120) : "ENS read failed", readAt };
  }
}

/** `agent-endpoint[x402]` holds the buy URL template (`<api>/calls/{id}/buy`) or the API base; return the base. */
export function apiBaseFrom(endpoint: string): string | null {
  const e = endpoint.trim();
  if (!/^https?:\/\/[^\s/]+/.test(e)) return null;
  const i = e.indexOf("/calls");
  return (i >= 0 ? e.slice(0, i) : e).replace(/\/+$/, "");
}

/** The market API base from ENS: `agent-endpoint[x402]` on the root's `callwise.market` name (default `market.<root>`). */
async function readApi(root: string): Promise<string | null> {
  if (!root) return null;
  const provider = new JsonRpcProvider(RPC, 11155111, { staticNetwork: true });
  try {
    const ur = new Contract(UNIVERSAL_RESOLVER, ["function resolve(bytes name, bytes data) view returns (bytes, address)"], provider);
    const market = (await texts(ur, root, ["callwise.market"]))["callwise.market"] || `market.${root}`;
    return apiBaseFrom((await texts(ur, market, ["agent-endpoint[x402]"]))["agent-endpoint[x402]"]);
  } catch {
    return null;
  } finally {
    provider.destroy();
  }
}

/**
 * The market API base, read from ENS and cached for 60 s, so the page follows the market when its tunnel URL
 * changes (the market rewrites the record on start). null when ENS can't be read or has no endpoint.
 */
export const readApiBase = unstable_cache(() => readApi(ENS_ROOT), ["callwise-api-base", ENS_ROOT], { revalidate: 60 });

export const readEns = unstable_cache(() => read(ENS_ROOT), ["callwise-ens", ENS_ROOT], { revalidate: 60 });
