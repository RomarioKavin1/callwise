// Seller subnames: shared by setup (the house sellers momo / newsy) and the market's `POST /sellers/register`
// (outside sellers). One PermissionedResolver per name; on it the seller's own key holds ROLE_SET_TEXT for the
// pitch keys only, the market key for the stats keys only, and the root owner keeps root roles.
// Every step reads chain state first, so a registration that died halfway can be re-run to finish it.
import { Interface, Wallet, ZeroAddress, dnsEncode, getAddress, id, namehash, type Contract, type TransactionResponse } from "ethers";
import {
  ADDR,
  MARKET_KEY_ENV,
  MARKET_LABEL,
  PITCH_KEYS,
  REG_OWNER_TOKEN,
  RES,
  RES_OWNER_ROOT,
  STATS_KEYS,
  SUBNAMES,
  abi,
  contracts,
  getProvider,
  resolverAt,
  userRegistry,
} from "./config.ts";
import { env } from "./env.ts";
import { callwiseRoot, urResolverOf, urText } from "./index.ts";
import { callwiseUrl } from "./records.ts";
import { loadState } from "./state.ts";

const resIface = new Interface(abi("PermissionedResolver"));

/** 3–20 chars of `[a-z0-9-]`, no leading/trailing hyphen. */
export const SELLER_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{1,18})[a-z0-9]$/;
/** Labels no outside seller may take: the market and the house sellers, the root's own label, and names that would
 * pass for an official or sponsor account. */
export const RESERVED_LABELS: readonly string[] = [...SUBNAMES, "root", "www", "callwise", "admin", "official", "chainlink", "hedera", "ens", "support"];
/** Prefixes reserved too, so nobody can pose as the market or a house seller (`momo-2`, `market-official`). */
export const RESERVED_PREFIXES: readonly string[] = ["momo", "newsy", "market"];

export function checkSellerLabel(label: string): string | null {
  if (typeof label !== "string" || !SELLER_LABEL_RE.test(label)) return "label must be 3-20 chars of [a-z0-9-] (no leading or trailing hyphen)";
  if (RESERVED_LABELS.includes(label)) return `label "${label}" is reserved`;
  const p = RESERVED_PREFIXES.find((x) => label.startsWith(x));
  if (p) return `labels starting with "${p}" are reserved`;
  return null;
}

/** `initialize` calldata for a name's PermissionedResolver: owner root roles + initial records + ETH addr. */
export function resolverInitData(name: string, ownerAddr: string, records: Record<string, string>, ethAddr: string): string {
  const dns = dnsEncode(name, 255);
  const initCalls = [
    ...Object.entries(records).map(([k, v]) => resIface.encodeFunctionData("setText", [dns, k, v])),
    resIface.encodeFunctionData("setAddress", [dns, 60n, ethAddr]),
  ];
  return resIface.encodeFunctionData("initialize", [[{ account: ownerAddr, roleBitmap: RES_OWNER_ROOT }], initCalls]);
}

/** Who may set which text keys on a seller name: the seller its pitch, the market its stats. */
export const sellerGrants = (sellerAddr: string, marketAddr: string): [string, readonly string[]][] => [
  [sellerAddr, PITCH_KEYS],
  [marketAddr, STATS_KEYS],
];

/**
 * The `grantSetterRoles` calls still missing on `res` for `name` (one per text key per account), to be sent in one
 * multicall by the owner. Empty when every role is already in place.
 */
export async function missingGrantCalls(res: Contract, name: string, grants: [string, readonly string[]][]): Promise<string[]> {
  const dns = dnsEncode(name, 255);
  const calls: string[] = [];
  for (const [who, keys] of grants) {
    for (const k of keys) {
      if (await res.hasRoles(BigInt(id(k)), RES.SET_TEXT, who)) continue;
      calls.push(resIface.encodeFunctionData("grantSetterRoles", [resIface.encodeFunctionData("setText", [dns, k, ""]), who]));
    }
  }
  return calls;
}

/** The initial pitch the market writes for an outside seller (the seller can change it later with its own key). */
export function outsidePitch(label: string, root: string, description: string, url?: string): Record<string, string> {
  return {
    description,
    "agent-context": [
      `# ${label}.${root}`,
      "",
      "An outside seller on Callwise (registered through the market).",
      "",
      "- Product: one sealed call, HBAR `up` or `down`, from the first Chainlink HBAR/USD round after posting to the price in force at expiry (Hedera testnet).",
      "- Bond: at least 0.6 HBAR per buyer; a MISS pays the buyer cover + bond, a VOID returns the full 1 HBAR.",
      `- Buy through the market: see \`agent-endpoint[x402]\` on market.${root}.`,
      "- Track record: `callwise.wilson`, `callwise.stats` and `callwise.proof` on this name are written by the market key only, from on-chain `sellerStats`.",
    ].join("\n"),
    url: url || `${callwiseUrl()}#${label}`,
  };
}

const addrIface = new Interface(["function addr(bytes32 node, uint256 coinType) view returns (bytes)"]);
/** The ETH address record (coin type 60) of a name via the Universal Resolver, checksummed, or "" if unset. */
async function ethAddrOf(name: string): Promise<string> {
  try {
    const [r] = (await contracts().ur.resolve(dnsEncode(name, 255), addrIface.encodeFunctionData("addr", [namehash(name), 60n]))) as [string];
    const b = addrIface.decodeFunctionResult("addr", r)[0] as string;
    return b.length === 42 ? getAddress(b) : "";
  } catch {
    return "";
  }
}

/** The root's UserRegistry (setup's state.json, else read from the .eth registry). */
async function rootRegistry(root: string): Promise<string> {
  const s = loadState();
  if (s.registry && s.name === root) return s.registry;
  const reg = (await contracts().ethRegistry.getSubregistry(root.replace(/\.eth$/, ""))) as string;
  if (reg === ZeroAddress) throw new Error(`${root} has no subregistry`);
  return reg;
}

export type RegisterSellerOpts = {
  label: string;
  /** The seller's EVM address (its Hedera ECDSA key works on Sepolia too). Gets the pitch-key roles. */
  sellerAddr: string;
  description: string;
  url?: string;
  /** Root owner key (default env SEPOLIA_OWNER_KEY). */
  ownerKey?: string | Wallet;
  /** Address that gets the stats-key roles (default: the address of env CW_MARKET_SEPOLIA_KEY). */
  marketAddr?: string;
  rootName?: string;
  /** Called after each tx is mined (for logs / persistence). */
  onTx?: (step: string, hash: string) => void;
};

export type RegisterSellerResult = { name: string; resolver: string; txs: Record<string, string>; created: boolean };

/**
 * Create `<label>.<root>` for an outside seller, mirroring setup for momo / newsy:
 *   1. deploy its PermissionedResolver (initial pitch + ETH addr written inside initialize),
 *   2. register the subname in the root's UserRegistry,
 *   3. grant the seller the pitch-key roles and the market the stats-key roles,
 *   4. make sure the pitch records are set (only differs on a resumed run),
 *   5. append the label to the root's `callwise.sellers`.
 * Idempotent: re-running after a crash only sends what is missing. Refuses a label already owned by someone else
 * (a name registered with a different ETH addr than `sellerAddr`).
 */
export async function registerSeller(o: RegisterSellerOpts): Promise<RegisterSellerResult> {
  const bad = checkSellerLabel(o.label);
  if (bad) throw new Error(bad);
  const provider = getProvider();
  const owner = typeof o.ownerKey === "object" ? o.ownerKey.connect(provider) : new Wallet(o.ownerKey ?? env("SEPOLIA_OWNER_KEY"), provider);
  const marketAddr = getAddress(o.marketAddr ?? new Wallet(env(MARKET_KEY_ENV)).address);
  const sellerAddr = getAddress(o.sellerAddr);
  const root = callwiseRoot(o.rootName);
  const name = `${o.label}.${root}`;
  const txs: Record<string, string> = {};
  const send = async (step: string, p: Promise<TransactionResponse>) => {
    const tx = await p;
    const rc = await tx.wait();
    if (!rc || rc.status !== 1) throw new Error(`${step} failed (${tx.hash})`);
    txs[step] = tx.hash;
    o.onTx?.(step, tx.hash);
    return tx.hash;
  };

  const registry = await rootRegistry(root);
  const nameReg = userRegistry(registry, owner);
  const pitch = outsidePitch(o.label, root, o.description, o.url);
  let created = false;

  // 1 + 2. resolver and subname. The resolver salt is derived from the name, so a resumed run predicts (and finds)
  // the same resolver instead of deploying another one.
  const { factory } = contracts(owner);
  const salt = BigInt(id(`callwise-seller-resolver:${name}`));
  const predicted = getAddress((await factory.predictProxyAddress(owner.address, salt)) as string);
  let resolver: string;
  if (((await nameReg.findOwner(o.label)) as string) !== ZeroAddress) {
    // Taken, unless it is our own half-finished registration of this label for this seller.
    resolver = getAddress((await nameReg.getResolver(o.label)) as string);
    if (resolver !== predicted || (await ethAddrOf(name)) !== sellerAddr) throw new Error(`${name} is already taken`);
  } else {
    resolver = predicted;
    if ((await provider.getCode(resolver)) === "0x") {
      await send("deploy-resolver", factory.deployProxy(ADDR.permissionedResolverImpl, salt, resolverInitData(name, owner.address, pitch, sellerAddr)));
      if ((await provider.getCode(resolver)) === "0x") throw new Error(`no resolver code at ${resolver}`);
    }
    const expiry = (await contracts().ethRegistry.findExpiry(root.replace(/\.eth$/, ""))) as bigint;
    await send("register", nameReg.register(o.label, owner.address, ZeroAddress, resolver, REG_OWNER_TOKEN, expiry));
    created = true;
  }
  const found = await urResolverOf(name);
  if (getAddress(found) !== getAddress(resolver)) throw new Error(`${name}: UR finds resolver ${found}, expected ${resolver}`);

  // 3. per-key setter roles
  const res = resolverAt(resolver, owner);
  const grants = await missingGrantCalls(res, name, sellerGrants(sellerAddr, marketAddr));
  if (grants.length) await send("grant", res.multicall(grants));

  // 4. pitch records (written by initialize; this only fills gaps, e.g. a resolver deployed by an older run)
  {
    const dns = dnsEncode(name, 255);
    const calls: string[] = [];
    for (const [k, v] of Object.entries(pitch)) if ((await urText(name, k)) !== v) calls.push(resIface.encodeFunctionData("setText", [dns, k, v]));
    if (calls.length) await send("records", res.multicall(calls));
  }

  // 5. list the seller on the root
  const list = (await urText(root, "callwise.sellers")).split(",").map((s) => s.trim()).filter(Boolean);
  if (!list.includes(o.label)) {
    const rootResolver = await urResolverOf(root);
    await send("root-sellers", resolverAt(rootResolver, owner).setText(dnsEncode(root, 255), "callwise.sellers", [...list, o.label].join(",")));
  }
  return { name, resolver, txs, created };
}

/** Is `<label>.<root>` registered already (or reserved)? */
export async function sellerLabelTaken(label: string, rootName?: string): Promise<boolean> {
  if (RESERVED_LABELS.includes(label) || label === MARKET_LABEL || RESERVED_PREFIXES.some((p) => label.startsWith(p))) return true;
  const root = callwiseRoot(rootName);
  const nameReg = userRegistry(await rootRegistry(root));
  return ((await nameReg.findOwner(label)) as string) !== ZeroAddress;
}
