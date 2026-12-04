/**
 * callwise-contracts: ABI, deployment loader, typed Call decoding and HBAR unit helpers for CallEscrow.
 *
 * Units on Hedera (verified on testnet in archive/hearsay/spikes/RESULTS.md):
 *   - JSON-RPC `value` (ethers `{ value }`) is in WEIBAR: 1 HBAR = 1e18.
 *   - Inside the EVM (msg.value, contract arguments, balances, events) everything is TINYBAR: 1 HBAR = 1e8.
 *   - The relay divides by 1e10 and silently truncates sub-tinybar values. Never send them.
 * So: contract args (coverPerBuyer, bondPerBuyer, listingFee...) take tinybar; the tx `value` takes weibar.
 */
import { AbiCoder, Contract, keccak256, type ContractRunner } from "ethers";
import testnet from "../deployments/testnet.json" with { type: "json" };
import testnetV1 from "../deployments/testnet-v1.json" with { type: "json" };
import { CALL_ESCROW_ABI } from "./abi.ts";
import { CALL_ESCROW_V1_ABI } from "./abi-v1.ts";
import { TESTNET } from "./constants.ts";

export { CALL_ESCROW_ABI, CALL_ESCROW_V1_ABI, TESTNET };

/** v2 call ids start here; every smaller id is a v1 call (contract 0.0.11720179). */
export const FIRST_CALL_ID = 1000n;
export const isV1CallId = (id: bigint | number | string) => BigInt(id) < FIRST_CALL_ID;

export interface Deployment {
  /** 1 = the first CallEscrow (ids 0..999), 2 = the current one (ids from 1000). */
  version: 1 | 2;
  network: "testnet";
  chainId: number;
  address: string;
  contractId: string;
  deployTx: string;
  deployTxLink?: string;
  deployer?: string;
  feed: string;
  market: string;
  listingFee: string; // tinybar
  /** v2: the smallest bondPerBuyer `postCall` accepts (tinybar). */
  minBond?: string;
  firstCallId: number;
  deployedAt?: string;
  /** Earlier deployments, newest last (their full records live next to this file). */
  previous?: { version: number; address: string; contractId: string; deployTx: string; deployTxLink?: string; deployedAt?: string; file: string }[];
  abi: unknown[];
}


/** The current deployment (CallEscrow v2). */
export function loadDeployment(network: "testnet" = "testnet"): Deployment {
  if (network !== "testnet") throw new Error("callwise-contracts: testnet only");
  return testnet as Deployment;
}

/** The first deployment (CallEscrow v1). History only: its calls are ids 0..999. */
export function loadDeploymentV1(): Deployment {
  return testnetV1 as Deployment;
}

/** The deployment a call id belongs to. */
export const deploymentOf = (id: bigint | number | string): Deployment => (isV1CallId(id) ? loadDeploymentV1() : loadDeployment());

/** An ethers Contract bound to the deployed CallEscrow (v2, or v1 when given the v1 deployment). */
export function callEscrow(runner?: ContractRunner | null, d: Deployment = loadDeployment()): Contract {
  return new Contract(d.address, d.version === 1 ? CALL_ESCROW_V1_ABI : CALL_ESCROW_ABI, runner ?? null);
}

// ------------------------------------------------------------------ units

export const TINYBAR_PER_HBAR = 100_000_000n;
export const WEIBAR_PER_TINYBAR = 10_000_000_000n;

/** "0.8" | 0.8 -> 80_000_000n. Throws on more than 8 decimals (sub-tinybar). */
export function hbarToTinybar(hbar: string | number | bigint): bigint {
  if (typeof hbar === "bigint") return hbar * TINYBAR_PER_HBAR;
  const s = typeof hbar === "number" ? (/e/i.test(String(hbar)) ? hbar.toFixed(8) : String(hbar)) : hbar.trim();
  const m = /^(-?)(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m || (m[2] === "" && !m[3])) throw new Error(`bad HBAR amount: ${hbar}`);
  const frac = m[3] ?? "";
  if (frac.length > 8 && /[1-9]/.test(frac.slice(8))) throw new Error(`sub-tinybar HBAR amount: ${hbar}`);
  const t = BigInt(m[2] || "0") * TINYBAR_PER_HBAR + BigInt((frac.slice(0, 8) || "0").padEnd(8, "0"));
  return m[1] ? -t : t;
}

/** 80_000_000n -> "0.8" */
export function tinybarToHbar(tinybar: bigint | number | string): string {
  const t = BigInt(tinybar);
  const neg = t < 0n;
  const a = neg ? -t : t;
  const whole = a / TINYBAR_PER_HBAR;
  const frac = (a % TINYBAR_PER_HBAR).toString().padStart(8, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
}

/** Tinybar -> weibar, for the JSON-RPC tx `value`. */
export const tinybarToWeibar = (tinybar: bigint): bigint => tinybar * WEIBAR_PER_TINYBAR;

/** HBAR -> weibar, for the JSON-RPC tx `value`, e.g. `{ value: hbarToWeibar("0.8") }`. */
export const hbarToWeibar = (hbar: string | number | bigint): bigint => tinybarToWeibar(hbarToTinybar(hbar));

/** Weibar (eth_getBalance) -> tinybar. Throws if not a whole number of tinybars. */
export function weibarToTinybar(weibar: bigint): bigint {
  if (weibar % WEIBAR_PER_TINYBAR !== 0n) throw new Error(`sub-tinybar weibar amount: ${weibar}`);
  return weibar / WEIBAR_PER_TINYBAR;
}

/** Exact `postCall` value in tinybar: bondPerBuyer * maxBuyers + listingFee. Send `tinybarToWeibar(...)` of it. */
export const postValueTinybar = (bondPerBuyer: bigint, maxBuyers: number, listingFee: bigint): bigint =>
  bondPerBuyer * BigInt(maxBuyers) + listingFee;

// ------------------------------------------------------------------ calls

export const OUTCOMES = ["OPEN", "HIT", "MISS", "VOID"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export interface Call {
  id: bigint;
  seller: string;
  commit: string;
  postedAt: number;
  buyDeadline: number;
  expiry: number;
  revealDeadline: number;
  horizon: number;
  maxBuyers: number;
  revealed: boolean;
  /** Only meaningful when `revealed`. */
  up: boolean;
  outcome: Outcome;
  coverPerBuyer: bigint; // tinybar
  bondPerBuyer: bigint; // tinybar
  /**
   * v2: the first round after `postedAt`, set at settlement (0 while open, for a VOID with no round during the call,
   * and for a MISS by no reveal). v1: the round in force at posting.
   */
  startRound: bigint;
  startPrice: bigint; // Chainlink HBAR/USD, 8 dp
  /** The price in force at expiry (v2). 0 while open and when MISS by no reveal. */
  endRound: bigint;
  endPrice: bigint;
  buyers: string[];
}

/** Decode the result of `getCall(id)` (an ethers Result/struct) into a typed Call. */
export function decodeCall(id: bigint | number, r: any): Call {
  return {
    id: BigInt(id),
    seller: r.seller,
    commit: r.commit,
    postedAt: Number(r.postedAt),
    buyDeadline: Number(r.buyDeadline),
    expiry: Number(r.expiry),
    revealDeadline: Number(r.revealDeadline),
    horizon: Number(r.horizon),
    maxBuyers: Number(r.maxBuyers),
    revealed: r.revealed,
    up: r.up,
    outcome: OUTCOMES[Number(r.outcome)],
    coverPerBuyer: BigInt(r.coverPerBuyer),
    bondPerBuyer: BigInt(r.bondPerBuyer),
    startRound: BigInt(r.startRound),
    startPrice: BigInt(r.startPrice),
    endRound: BigInt(r.endRound),
    endPrice: BigInt(r.endPrice),
    buyers: [...r.buyers],
  };
}

export async function getCall(escrow: Contract, id: bigint | number): Promise<Call> {
  return decodeCall(id, await escrow.getCall(id));
}

export interface SellerStats {
  posted: bigint;
  hits: bigint;
  misses: bigint; // includes unrevealed
  voids: bigint;
  unrevealed: bigint;
  earned: bigint; // tinybar
  slashed: bigint; // tinybar
}

export async function getSellerStats(escrow: Contract, seller: string): Promise<SellerStats> {
  const r = await escrow.sellerStats(seller);
  return { posted: r[0], hits: r[1], misses: r[2], voids: r[3], unrevealed: r[4], earned: r[5], slashed: r[6] };
}

/** commit = keccak256(abi.encode(seller, up, salt)); identical to the contract's commitOf. */
export function commitOf(seller: string, up: boolean, salt: string): string {
  return keccak256(AbiCoder.defaultAbiCoder().encode(["address", "bool", "bytes32"], [seller, up, salt]));
}

/** Implied confidence shown in ENS / on the page: bond / (bond + cover). */
export const impliedConfidence = (bondPerBuyer: bigint, coverPerBuyer: bigint): number =>
  Number(bondPerBuyer) / Number(bondPerBuyer + coverPerBuyer);

export const hashscanTx = (consensusTimestamp: string) => `https://hashscan.io/testnet/transaction/${consensusTimestamp}`;
export const hashscanContract = (contractId: string) => `https://hashscan.io/testnet/contract/${contractId}`;
