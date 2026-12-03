// Sepolia ENSv2 deployments (ENS docs "Deployments" page), role bits and contract helpers.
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

/** Brake window, seconds. Expiry is set to now+BRAKE_TTL; the verifier accepts 0 < ttl <= BRAKE_MAX_TTL. */
export const BRAKE_TTL = 135;
export const BRAKE_MAX_TTL = 135;
export const BAND_KEY = "hearsay.band";
export const BRAKE_LABEL = "brake";

const admin = (r: bigint) => r << 128n;

/** Registry roles (RegistryRolesLib on the live UserRegistry implementation). */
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
/** Everything the owner holds on the root of its own registries. */
export const REG_OWNER_ROOT = REG_REGULAR.reduce((a, r) => a | r | admin(r), REG.CAN_TRANSFER_ADMIN);
/** Roles the owner keeps on the `brake` token inside the name registry. */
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
