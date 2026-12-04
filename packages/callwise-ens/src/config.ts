// Sepolia ENSv2 deployments, role bits, Callwise record keys and contract helpers.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Contract, JsonRpcProvider, type ContractRunner, type InterfaceAbi } from "ethers";
import { env } from "./env.ts";

export const ADDR = {
  ethRegistrar: "0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3",
  ethRegistry: "0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4",
  userRegistryImpl: "0x9bd8a88719068d09ecee662f36c0e3856708366a",
  permissionedResolverImpl: "0x115eb53f0c60696633855f90b138178fb40b2b2c",
  verifiableFactory: "0xda70306c98e97ece36f997a21368e53298572991",
  mockUsdc: "0x240b0316df57887dbbe58b586508b19e633a14aa",
  universalResolver: "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe",
} as const;

export const CHAIN_ID = 11155111n;
export const ETHERSCAN = "https://sepolia.etherscan.io";
export const txLink = (h: string) => `${ETHERSCAN}/tx/${h}`;
export const addrLink = (a: string) => `${ETHERSCAN}/address/${a}`;

const admin = (r: bigint) => r << 128n;

/** UserRegistry roles (RegistryRolesLib). */
export const REG = {
  REGISTRAR: 1n << 0n,
  REGISTER_RESERVED: 1n << 4n,
  SET_PARENT: 1n << 8n,
  UNREGISTER: 1n << 12n,
  RENEW: 1n << 16n,
  SET_SUBREGISTRY: 1n << 20n,
  SET_RESOLVER: 1n << 24n,
  CAN_TRANSFER_ADMIN: (1n << 28n) << 128n,
  SET_URI: 1n << 36n,
  UPGRADE: 1n << 124n,
} as const;
const REG_REGULAR = [
  REG.REGISTRAR, REG.REGISTER_RESERVED, REG.SET_PARENT, REG.UNREGISTER, REG.RENEW,
  REG.SET_SUBREGISTRY, REG.SET_RESOLVER, REG.SET_URI, REG.UPGRADE,
];
export const REG_OWNER_ROOT = REG_REGULAR.reduce((a, r) => a | r | admin(r), REG.CAN_TRANSFER_ADMIN);
/** Roles the owner keeps on each subname token. */
export const REG_OWNER_TOKEN = [REG.SET_SUBREGISTRY, REG.SET_RESOLVER, REG.RENEW, REG.UNREGISTER]
  .reduce((a, r) => a | r | admin(r), REG.CAN_TRANSFER_ADMIN);

/** PermissionedResolver roles. */
export const RES = {
  SET_ADDRESS: 1n << 0n,
  SET_TEXT: 1n << 4n,
  SET_CONTENTHASH: 1n << 8n,
  SET_ABI: 1n << 12n,
  SET_INTERFACE: 1n << 16n,
  SET_NAME: 1n << 20n,
  SET_DATA: 1n << 24n,
  LINK: 1n << 28n,
  UPGRADE: 1n << 124n,
} as const;
export const RES_OWNER_ROOT = Object.values(RES).reduce((a, r) => a | r | admin(r), 0n);

/** Text keys each seller key may set on its own subname. */
export const PITCH_KEYS = ["description", "agent-context", "url"] as const;
/** Text keys the market key may set on the market subname and every seller subname. */
export const STATS_KEYS = [
  "callwise.stats",
  "callwise.wilson",
  "callwise.asof",
  "callwise.proof",
  "callwise.payTo",
  "agent-endpoint[x402]",
] as const;
/**
 * Keys that are no longer written or read. `callwise.confidence` was bond / (bond + cover), always 0.5 at the house
 * terms; `agent-endpoint[mcp]` was never set (there is no hosted MCP server). Names set up before 4 Dec 2026 still
 * grant the market key the setter role for both, and may still hold an old `callwise.confidence` value.
 */
export const RETIRED_STATS_KEYS = ["callwise.confidence", "agent-endpoint[mcp]"] as const;
/** Keys only the root owner sets, on the root name. */
export const ROOT_KEYS = ["callwise.contract", "callwise.contract.previous", "callwise.market", "callwise.sellers"] as const;
/** Stats keys the market writes on a seller name / on its own name (both subsets of STATS_KEYS). */
export const SELLER_STATS_KEYS = ["callwise.stats", "callwise.wilson", "callwise.asof", "callwise.proof", "callwise.payTo", "agent-endpoint[x402]"] as const;
export const MARKET_STATS_KEYS = ["agent-endpoint[x402]", "callwise.payTo"] as const;
export type PitchKey = (typeof PITCH_KEYS)[number];
export type StatsKey = (typeof STATS_KEYS)[number];

export const MARKET_LABEL = "market";
export const SELLERS = {
  momo: { keyEnv: "CW_MOMO_SEPOLIA_KEY", addrEnv: "CW_MOMO_SEPOLIA_ADDR" },
  newsy: { keyEnv: "CW_NEWSY_SEPOLIA_KEY", addrEnv: "CW_NEWSY_SEPOLIA_ADDR" },
} as const;
export type SellerLabel = keyof typeof SELLERS;
export const SELLER_LABELS = Object.keys(SELLERS) as SellerLabel[];
export const SUBNAMES = [MARKET_LABEL, ...SELLER_LABELS] as const;
export const MARKET_KEY_ENV = "CW_MARKET_SEPOLIA_KEY";

const abiDir = join(dirname(fileURLToPath(import.meta.url)), "..", "abi");
const abiCache = new Map<string, InterfaceAbi>();
export function abi(name: string): InterfaceAbi {
  let a = abiCache.get(name);
  if (!a) {
    a = JSON.parse(readFileSync(join(abiDir, `${name}.json`), "utf8")) as InterfaceAbi;
    abiCache.set(name, a);
  }
  return a;
}

let provider: JsonRpcProvider | undefined;
export function getProvider(): JsonRpcProvider {
  if (!provider) {
    const url = env("SEPOLIA_RPC", false) || "https://ethereum-sepolia-rpc.publicnode.com";
    provider = new JsonRpcProvider(url, Number(CHAIN_ID), { staticNetwork: true });
  }
  return provider;
}

export const contracts = (runner: ContractRunner = getProvider()) => ({
  registrar: new Contract(ADDR.ethRegistrar, abi("ETHRegistrar"), runner),
  ethRegistry: new Contract(ADDR.ethRegistry, abi("ETHRegistry"), runner),
  factory: new Contract(ADDR.verifiableFactory, abi("VerifiableFactory"), runner),
  usdc: new Contract(ADDR.mockUsdc, abi("MockUSDC"), runner),
  ur: new Contract(ADDR.universalResolver, abi("UniversalResolver"), runner),
});
export const userRegistry = (addr: string, runner: ContractRunner = getProvider()) =>
  new Contract(addr, abi("UserRegistry"), runner);
export const resolverAt = (addr: string, runner: ContractRunner = getProvider()) =>
  new Contract(addr, abi("PermissionedResolver"), runner);
