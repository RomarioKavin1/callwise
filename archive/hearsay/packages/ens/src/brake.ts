// Brake subnames: g-<nonce>.brake.<name>, minted by the page key to a guest for <= BRAKE_MAX_TTL seconds.
// ENS does not cap the expiry or the roles a registrar hands out, so the verifier enforces both.
import { Wallet, ZeroAddress, hexlify, randomBytes, type ContractTransactionResponse } from "ethers";
import { BRAKE_LABEL, BRAKE_MAX_TTL, BRAKE_TTL, contracts, getProvider, userRegistry } from "./config.ts";
import { env } from "./env.ts";
import { readBand, type Band } from "./read.ts";

export interface BrakeFacts {
  /** Owner via findOwner/ownerOf (zero once expired). Never latestOwnerOf. */
  owner: string;
  expiry: bigint;
  /** Owner's roles on the brake token's resource. */
  tokenRoles: bigint;
  /** Owner's roles on the brake registry root (would let them mint or renew). */
  rootRoles: bigint;
}

export interface BrakeVerdict {
  ok: boolean;
  reason: string;
  ttl: number;
}

export const BRAKE_LABEL_RE = /^g-[0-9a-z]{4,32}$/;

/** The pure rule. `now` is unix seconds (use the chain's latest block time). */
export function evaluateBrake(
  label: string,
  facts: BrakeFacts,
  now: number,
  used: ReadonlySet<string> = new Set(),
  maxTtl: number = BRAKE_MAX_TTL,
): BrakeVerdict {
  const ttl = Number(facts.expiry - BigInt(Math.floor(now)));
  if (!BRAKE_LABEL_RE.test(label)) return { ok: false, reason: "bad-label", ttl };
  if (used.has(label)) return { ok: false, reason: "replay", ttl };
  if (!facts.owner || facts.owner === ZeroAddress) return { ok: false, reason: "no-owner", ttl };
  if (ttl <= 0) return { ok: false, reason: "expired", ttl };
  if (ttl > maxTtl) return { ok: false, reason: "ttl-too-long", ttl };
  if (facts.tokenRoles !== 0n) return { ok: false, reason: "guest-has-token-roles", ttl };
  if (facts.rootRoles !== 0n) return { ok: false, reason: "guest-has-root-roles", ttl };
  return { ok: true, reason: "ok", ttl };
}

const firstLabel = (name: string) => name.split(".")[0];

const brakeRegistryCache = new Map<string, string>();
/** brake.<name>'s registry, discovered on-chain: ETHRegistry -> name registry -> "brake" subregistry. */
export async function brakeRegistryOf(name: string): Promise<string> {
  const hit = brakeRegistryCache.get(name);
  if (hit) return hit;
  if (!name.endsWith(".eth") || name.split(".").length !== 2) throw new Error(`expected <label>.eth, got ${name}`);
  const { ethRegistry } = contracts();
  const nameRegistry = (await ethRegistry.getSubregistry(firstLabel(name))) as string;
  if (nameRegistry === ZeroAddress) throw new Error(`${name} has no subregistry`);
  const brakeReg = (await userRegistry(nameRegistry).getSubregistry(BRAKE_LABEL)) as string;
  if (brakeReg === ZeroAddress) throw new Error(`brake.${name} has no subregistry`);
  brakeRegistryCache.set(name, brakeReg);
  return brakeReg;
}

export async function readBrakeFacts(name: string, label: string): Promise<BrakeFacts> {
  const reg = userRegistry(await brakeRegistryOf(name));
  const [owner, expiry, tokenId] = (await Promise.all([
    reg.findOwner(label),
    reg.findExpiry(label),
    reg.findTokenId(label),
  ])) as [string, bigint, bigint];
  if (owner === ZeroAddress) return { owner, expiry, tokenRoles: 0n, rootRoles: 0n };
  const [tokenRoles, rootRoles] = (await Promise.all([reg.roles(tokenId, owner), reg.roles(0n, owner)])) as [
    bigint,
    bigint,
  ];
  return { owner, expiry, tokenRoles, rootRoles };
}

export async function chainNow(): Promise<number> {
  const b = await getProvider().getBlock("latest");
  if (!b) throw new Error("no latest block");
  return b.timestamp;
}

/** Verify a brake label under `name`. Does not mark it used; the caller adds `label` to `used` once honoured. */
export async function verifyBrake(
  name: string,
  label: string,
  now?: number,
  used: ReadonlySet<string> = new Set(),
): Promise<BrakeVerdict> {
  if (!BRAKE_LABEL_RE.test(label)) return { ok: false, reason: "bad-label", ttl: 0 };
  const [facts, t] = await Promise.all([readBrakeFacts(name, label), now ?? chainNow()]);
  return evaluateBrake(label, facts, t, used);
}

export const newBrakeLabel = () => `g-${Date.now().toString(36)}${hexlify(randomBytes(3)).slice(2)}`;

export interface TakenBrake {
  label: string;
  fullName: string;
  expiry: number;
  hash: string;
  tx: ContractTransactionResponse;
}

export function pageWallet(): Wallet {
  return new Wallet(env("ENS_PAGE_KEY"), getProvider());
}

/**
 * Page key registers g-<nonce>.brake.<name> to `guest`, expiring at chain-now + ttl, with `roles` (default none).
 * Returns as soon as the tx is broadcast; await `tx.wait()` separately.
 * `ttl` and `roles` are overridable only so tests can prove the verifier rejects bad brakes.
 */
export async function takeBrake(
  name: string,
  guest: string,
  opts: { ttl?: number; roles?: bigint; signer?: Wallet; label?: string } = {},
): Promise<TakenBrake> {
  const signer = opts.signer ?? pageWallet();
  const label = opts.label ?? newBrakeLabel();
  const [regAddr, now] = await Promise.all([brakeRegistryOf(name), chainNow()]);
  const expiry = now + (opts.ttl ?? BRAKE_TTL);
  const reg = userRegistry(regAddr, signer);
  const args = [label, guest, ZeroAddress, ZeroAddress, opts.roles ?? 0n, expiry] as const;
  // Sepolia charges ~3x fork gas for new state; estimate (also a free pre-flight) and add headroom.
  const gas = (await reg.register.estimateGas(...args)) as bigint;
  const tx = (await reg.register(...args, { gasLimit: (gas * 13n) / 10n })) as ContractTransactionResponse;
  return { label, fullName: `${label}.${BRAKE_LABEL}.${name}`, expiry, hash: tx.hash, tx };
}

/** What the agent needs from ENS: the owner's band and the brake check. */
export interface BandSource {
  readonly name: string;
  readBand(): Promise<Band>;
  verifyBrake(label: string, now?: number, used?: ReadonlySet<string>): Promise<BrakeVerdict>;
}

export function ensBandSource(name: string): BandSource {
  return {
    name,
    readBand: () => readBand(name),
    verifyBrake: (label, now, used) => verifyBrake(name, label, now, used),
  };
}

