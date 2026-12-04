// Outside sellers: the checks behind `POST /calls/:id/seal` and `POST /sellers/register`. Pure (chain reads are
// passed in), so they are unit-tested without a network.
//   seal:     the seller hands the market its (up, salt), signed (EIP-191) by the call's on-chain seller. The market
//             can then tell buyers the direction, and reveal after expiry if the seller goes offline.
//   register: the seller asks for `<label>.<root>` on ENS; the root owner key creates it with per-key roles.
import { createHash } from "node:crypto";
import { getAddress, isHexString, verifyMessage } from "ethers";
import { ECON, HORIZON_S } from "./config.ts";
import { commitOf } from "./strategy.ts";
import type { CallRec } from "./store.ts";

export type Rejection = { status: number; error: string };
export const isRejection = (x: unknown): x is Rejection => typeof x === "object" && x !== null && "status" in x && "error" in x;

/** The exact text the seller signs (personal_sign) to seal a call. `salt` is the 0x-hex string sent in the body. */
export const sealMessage = (callId: string, up: boolean, salt: string) => `callwise seal ${callId} ${up ? "up" : "down"} ${salt}`;
/** sha256 hex of `description|url` (url "" when absent): binds the pitch to the signature. Strings as sent. */
export const pitchHash = (description: string, url?: string) => createHash("sha256").update(`${description}|${url ?? ""}`, "utf8").digest("hex");
/**
 * The exact text the seller signs to register a name: `callwise register <label> <evm> <sha256(description|url)>`.
 * `evm`, `description` and `url` are the strings sent in the body (so nobody can replay a signature with a
 * different pitch).
 */
export const registerMessage = (label: string, evm: string, description: string, url?: string) => `callwise register ${label} ${evm} ${pitchHash(description, url)}`;

const SIG_RE = /^0x[0-9a-fA-F]{130}$/;
function recover(message: string, signature: string): string | null {
  try {
    return getAddress(verifyMessage(message, signature));
  } catch {
    return null;
  }
}

export type SealBody = { up: boolean; salt: string; signature: string };

export function parseSealBody(b: unknown): SealBody | Rejection {
  const o = (b ?? {}) as Record<string, unknown>;
  if (typeof o.up !== "boolean") return { status: 400, error: "body.up must be a boolean" };
  if (typeof o.salt !== "string" || !isHexString(o.salt, 32)) return { status: 400, error: "body.salt must be 0x + 64 hex chars (32 bytes)" };
  if (typeof o.signature !== "string" || !SIG_RE.test(o.signature)) return { status: 400, error: "body.signature must be a 65-byte 0x-hex EIP-191 signature" };
  return { up: o.up, salt: o.salt, signature: o.signature };
}

/**
 * Check a seal against the on-chain call: the signature over `sealMessage` must recover to the call's seller, and
 * `commitOf(seller, up, salt)` must equal the on-chain commit. Returns null when the seal is good.
 */
export function verifySeal(callId: string, s: SealBody, cc: { seller: string; commit: string }): Rejection | null {
  const signer = recover(sealMessage(callId, s.up, s.salt), s.signature);
  if (!signer) return { status: 400, error: "bad signature" };
  if (signer.toLowerCase() !== cc.seller.toLowerCase()) return { status: 403, error: `signature is from ${signer}, not this call's seller ${getAddress(cc.seller)}` };
  if (commitOf(cc.seller, s.up, s.salt).toLowerCase() !== cc.commit.toLowerCase()) return { status: 422, error: "(up, salt) does not match the on-chain commit" };
  return null;
}

/**
 * The terms the market sells at: x402 takes 1 HBAR and the market escrows `ECON.cover` per buyer, so an outside call
 * must carry exactly that cover (a larger one would make the market pay the difference), at least the standard
 * bond, at most the standard buyer count, and the market's horizon. Returns a reason, or null when standard.
 */
export function termsProblem(c: Pick<CallRec, "coverPerBuyer" | "bondPerBuyer" | "maxBuyers" | "horizon">): string | null {
  if (BigInt(c.coverPerBuyer) !== ECON.cover) return `coverPerBuyer must be ${ECON.cover} tinybar`;
  if (BigInt(c.bondPerBuyer) < ECON.bond) return `bondPerBuyer must be at least ${ECON.bond} tinybar`;
  if (c.maxBuyers < 1 || c.maxBuyers > ECON.maxBuyers) return `maxBuyers must be 1-${ECON.maxBuyers}`;
  if (c.horizon !== HORIZON_S) return `horizon must be ${HORIZON_S} s`;
  return null;
}

/** Does the market hold this call's secret (a house call, or one an outside seller sealed)? */
export const hasSecret = (c: Pick<CallRec, "up" | "salt">) => c.up !== undefined && c.salt !== undefined;

/** Can a buyer pay for this call right now? (open, a free slot, the secret held, standard terms or a house call) */
export const isBuyable = (c: CallRec, status: string) => status === "open" && c.v !== 1 && !c.notBuyable && hasSecret(c) && (Boolean(c.sellerName) || termsProblem(c) === null);

// ---------------------------------------------------------------- register

export type RegisterBody = { label: string; evm: string; description: string; url?: string; signature: string };

export type RegisterDeps = {
  /** Label format and reserved names (callwise-ens `checkSellerLabel`): a reason, or null. */
  checkLabel(label: string): string | null;
  /** Is `<label>.<root>` already on ENS (or reserved)? */
  labelTaken(label: string): Promise<boolean>;
  /** How many of `evm`'s calls settled with at least one buyer (the market's own store: every buyer comes through it). */
  settledWithBuyers(evm: string): number | Promise<number>;
  /** The label this market already registered (or is registering) for `evm`, if any. */
  labelOfEvm(evm: string): string | null;
  /** The EVM address this market already registered (or is registering) under `label`, if any. */
  evmOfLabel(label: string): string | null;
};

export async function validateRegister(b: unknown, d: RegisterDeps): Promise<RegisterBody | Rejection> {
  const o = (b ?? {}) as Record<string, unknown>;
  const { label, evm, description, url, signature } = o;
  if (typeof label !== "string") return { status: 400, error: "body.label must be a string" };
  if (typeof evm !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(evm)) return { status: 400, error: "body.evm must be a 0x EVM address" };
  if (typeof description !== "string" || !description.trim() || description.length > 280) return { status: 400, error: "body.description must be 1-280 chars" };
  if (url !== undefined && (typeof url !== "string" || !/^https:\/\/\S{1,200}$/.test(url))) return { status: 400, error: "body.url must be an https URL" };
  if (typeof signature !== "string" || !SIG_RE.test(signature)) return { status: 400, error: "body.signature must be a 65-byte 0x-hex EIP-191 signature" };
  const reserved = reservedLabel(label);
  if (reserved) return { status: 400, error: reserved };
  const bad = d.checkLabel(label);
  if (bad) return { status: 400, error: bad };
  const signer = recover(registerMessage(label, evm, description, url as string | undefined), signature);
  if (!signer) return { status: 400, error: "bad signature" };
  if (signer !== getAddress(evm)) return { status: 403, error: `signature is from ${signer}, not ${getAddress(evm)}` };
  const addr = getAddress(evm).toLowerCase();
  const mine = d.labelOfEvm(addr);
  if (mine && mine !== label) return { status: 409, error: `${getAddress(evm)} is already registered as "${mine}"` };
  const holder = d.evmOfLabel(label);
  if (holder && holder !== addr) return { status: 409, error: `label "${label}" is taken` };
  if (!holder && (await d.labelTaken(label))) return { status: 409, error: `label "${label}" is taken` };
  if ((await d.settledWithBuyers(addr)) < 1) return { status: 403, error: "register after at least one of your calls has settled with a buyer in it" };
  return { label, evm: addr, description: description.trim(), url: url as string | undefined, signature };
}

/** Labels no outside seller may take, and prefixes that would pass for the market or its house sellers. */
export const RESERVED_LABELS = ["market", "momo", "newsy", "admin", "official", "chainlink", "hedera", "ens", "support", "root", "www", "callwise"] as const;
export const RESERVED_PREFIXES = ["momo", "newsy", "market"] as const;

export function reservedLabel(label: string): string | null {
  if ((RESERVED_LABELS as readonly string[]).includes(label)) return `label "${label}" is reserved`;
  const p = RESERVED_PREFIXES.find((x) => label.startsWith(x));
  return p ? `labels starting with "${p}" are reserved` : null;
}

/** Calls by `evm` that settled with at least one buyer. */
export const settledCallsWithBuyers = (calls: Pick<CallRec, "seller" | "settled" | "buyers">[], evm: string) =>
  calls.filter((c) => c.seller === evm.toLowerCase() && c.settled && c.buyers.length > 0).length;

/** New seller registrations allowed per rolling 24 h (each costs the root owner Sepolia gas). */
export const REGISTER_PER_DAY = Math.max(0, Number(process.env.CALLWISE_REGISTER_PER_DAY ?? 10) || 0);

/**
 * Is the daily limit hit for a registration of `label`? Resuming a label this market already started does not
 * count as a new one.
 */
export function registrationLimitHit(sellers: { label: string; at: number }[], label: string, nowS: number, limit = REGISTER_PER_DAY): boolean {
  if (sellers.some((o) => o.label === label)) return false;
  return sellers.filter((o) => nowS - o.at < 86_400).length >= limit;
}
