// CallEscrow adapter. The ABI and address come from packages/callwise-contracts: deployments/testnet.json is the
// current contract (v2, call ids from 1000) and deployments/testnet-v1.json the first one (v1, ids 0..999), kept so
// v1 calls still open at the cut-over can be settled. JSON-RPC `value` is weibar (tinybar * 1e10).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Contract, Interface, type InterfaceAbi, type Signer, type TransactionReceipt } from "ethers";
import { GAS_CAP, REPO_DIR, TESTNET } from "./config.ts";
import { provider } from "./hedera.ts";

const PKG = join(REPO_DIR, "packages", "callwise-contracts");
const DEPLOYMENT = join(PKG, "deployments", "testnet.json");
const DEPLOYMENT_V1 = join(PKG, "deployments", "testnet-v1.json");
const ARTIFACT = join(PKG, "contracts", "out", "CallEscrow.sol", "CallEscrow.json");

export type Deployment = { version?: 1 | 2; address: string; contractId: string; deployTx?: string; feed?: string; market?: string; listingFee?: string | number; minBond?: string | number; firstCallId?: number; abi: InterfaceAbi };

/** The current deployment (v2). */
export function loadDeployment(): Deployment | null {
  if (!existsSync(DEPLOYMENT)) return null;
  const d = JSON.parse(readFileSync(DEPLOYMENT, "utf8")) as Deployment;
  if (!d.abi && existsSync(ARTIFACT)) d.abi = JSON.parse(readFileSync(ARTIFACT, "utf8")).abi;
  return d.address && d.abi ? d : null;
}

/** The v1 deployment, when it is recorded and is not the current one. */
export function loadDeploymentV1(): Deployment | null {
  if (!existsSync(DEPLOYMENT_V1)) return null;
  const d = JSON.parse(readFileSync(DEPLOYMENT_V1, "utf8")) as Deployment;
  return d.address && d.abi ? { ...d, version: 1 } : null;
}

export function loadAbi(): InterfaceAbi {
  const d = loadDeployment();
  if (d) return d.abi;
  if (existsSync(ARTIFACT)) return JSON.parse(readFileSync(ARTIFACT, "utf8")).abi as InterfaceAbi;
  throw new Error("CallEscrow ABI not found (packages/callwise-contracts not built)");
}

export const weibar = (tinybar: bigint) => tinybar * 10_000_000_000n;
export const OUTCOME = ["open", "hit", "miss", "void"] as const;
export type Outcome = (typeof OUTCOME)[number];

export type ChainCall = {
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
  up: boolean;
  outcome: Outcome;
  coverPerBuyer: bigint;
  bondPerBuyer: bigint;
  /** v2: 0 until settlement (the first round after posting is proven there). v1: the round in force at posting. */
  startRound: bigint;
  startPrice: bigint;
  endRound: bigint;
  endPrice: bigint;
  buyers: string[];
};

export function toChainCall(id: bigint, c: any): ChainCall {
  return {
    id,
    seller: String(c.seller).toLowerCase(),
    commit: String(c.commit),
    postedAt: Number(c.postedAt),
    buyDeadline: Number(c.buyDeadline),
    expiry: Number(c.expiry),
    revealDeadline: Number(c.revealDeadline),
    horizon: Number(c.horizon),
    maxBuyers: Number(c.maxBuyers),
    revealed: Boolean(c.revealed),
    up: Boolean(c.up),
    outcome: OUTCOME[Number(c.outcome)] ?? "open",
    coverPerBuyer: BigInt(c.coverPerBuyer),
    bondPerBuyer: BigInt(c.bondPerBuyer),
    startRound: BigInt(c.startRound),
    startPrice: BigInt(c.startPrice),
    endRound: BigInt(c.endRound),
    endPrice: BigInt(c.endPrice),
    buyers: (c.buyers as string[]).map((b) => b.toLowerCase()),
  };
}

/**
 * Gas limit: estimate + 15 % plus `extraGas` (Hedera charges >= 80 % of the limit, so don't over-pad), and never
 * above GAS_CAP. A call that would need more than the cap is not sent at all: no contract call can make the market
 * burn unbounded gas.
 */
export function gasLimitFor(estimate: bigint, extraGas = 0n, cap = GAS_CAP): bigint {
  const want = (estimate * 115n) / 100n + extraGas;
  if (estimate > cap) throw new Error(`needs ${estimate} gas, over the ${cap} cap: not sent`);
  return want > cap ? cap : want;
}

const NONCE_RETRY_MS = Number(process.env.CALLWISE_NONCE_RETRY_MS || 4000);
/** True when a JSON-RPC relay refused a tx for its nonce (nothing ran on-chain). */
export function isWrongNonce(e: unknown): boolean {
  const s = `${(e as { message?: string })?.message ?? ""} ${JSON.stringify((e as { info?: unknown })?.info ?? "")}`;
  return /WRONG_NONCE|nonce too low|nonce has already been used/i.test(s);
}

async function send(c: Contract, method: string, args: unknown[], valueTinybar = 0n, extraGas = 0n): Promise<TransactionReceipt> {
  const fn = c.getFunction(method);
  const overrides: Record<string, bigint> = valueTinybar ? { value: weibar(valueTinybar) } : {};
  const est = await fn.estimateGas(...args, overrides);
  const gasLimit = gasLimitFor(est, extraGas);
  let tx;
  try {
    tx = await fn.send(...args, { ...overrides, gasLimit });
  } catch (e) {
    // Hedera's relay can reject with WRONG_NONCE right after this account's previous tx confirmed (the pending
    // nonce lags). Nothing was executed, so wait for the nonce to catch up and send once more.
    if (!isWrongNonce(e)) throw e;
    await new Promise((r) => setTimeout(r, NONCE_RETRY_MS));
    tx = await fn.send(...args, { ...overrides, gasLimit });
  }
  const rc = await tx.wait();
  if (!rc || rc.status !== 1) throw new Error(`${method} reverted (${tx.hash})`);
  return rc;
}

/**
 * v2 `settle` checks, before each payout push, that enough gas is left to forward the full PAYOUT_GAS (50k). A gas
 * estimate is "gas used", which does not include that head-room, so settle gets this much on top.
 */
const SETTLE_HEADROOM = 90_000n;

/** Decode a revert into the contract's custom error name when possible. */
export function revertName(e: unknown, iface: Interface): string {
  const err = e as { data?: string; info?: { error?: { data?: string } }; shortMessage?: string; message?: string; revert?: { name?: string } };
  if (err?.revert?.name) return err.revert.name;
  const data = err?.data ?? err?.info?.error?.data;
  if (typeof data === "string" && data.startsWith("0x") && data.length >= 10) {
    try {
      const parsed = iface.parseError(data);
      if (parsed) return parsed.name + (parsed.args.length ? `(${parsed.args.join(",")})` : "");
    } catch {
      /* unknown selector */
    }
  }
  return (err?.shortMessage ?? err?.message ?? String(e)).slice(0, 160);
}

/** One deployed CallEscrow. `version` 2 is the current contract; 1 is the first one (history + leftover settles). */
export class Escrow {
  readonly iface: Interface;
  readonly read: Contract;
  readonly version: 1 | 2;
  /** The first call id of this contract (v1: 0, v2: 1000). */
  readonly firstCallId: bigint;
  constructor(readonly deployment: Deployment) {
    this.iface = new Interface(deployment.abi);
    this.read = new Contract(deployment.address, this.iface, provider);
    this.version = deployment.version ?? (this.iface.getFunction("nextCallId") ? 2 : 1);
    this.firstCallId = BigInt(deployment.firstCallId ?? (this.version === 2 ? 1000 : 0));
  }
  get address() {
    return this.deployment.address;
  }
  get contractId() {
    return this.deployment.contractId;
  }
  as(signer: Signer) {
    return new Contract(this.deployment.address, this.iface, signer);
  }

  async callCount(): Promise<bigint> {
    return BigInt(await this.read.callCount());
  }
  /** One past the last call id: ids run firstCallId .. nextCallId() - 1. */
  async nextCallId(): Promise<bigint> {
    return this.firstCallId + (await this.callCount());
  }
  async exists(id: bigint): Promise<boolean> {
    return id >= this.firstCallId && id < (await this.nextCallId());
  }
  async getCall(id: bigint): Promise<ChainCall> {
    return toChainCall(id, await this.read.getCall(id));
  }
  async sellerStats(addr: string) {
    const r = await this.read.sellerStats(addr);
    return { posted: BigInt(r[0]), hits: BigInt(r[1]), misses: BigInt(r[2]), voids: BigInt(r[3]), unrevealed: BigInt(r[4]), earned: BigInt(r[5]), slashed: BigInt(r[6]) };
  }
  async marketFees(): Promise<bigint> {
    return BigInt(await this.read.marketFees());
  }

  async postCall(seller: Signer, commit: string, horizon: number, cover: bigint, bond: bigint, maxBuyers: number, listingFee: bigint) {
    const rc = await send(this.as(seller), "postCall", [commit, horizon, cover, bond, maxBuyers], bond * BigInt(maxBuyers) + listingFee);
    const ev = rc.logs.map((l) => this.safeParse(l)).find((p) => p?.name === "Posted");
    if (!ev) throw new Error(`postCall: no Posted event (${rc.hash})`);
    return { id: BigInt(ev.args.id), hash: rc.hash };
  }
  async cover(market: Signer, id: bigint, buyer: string, cover: bigint) {
    return (await send(this.as(market), "cover", [id, buyer], cover)).hash;
  }
  async reveal(signer: Signer, id: bigint, up: boolean, salt: string) {
    return (await send(this.as(signer), "reveal", [id, up, salt])).hash;
  }
  /** v2: `startRound` is ignored by the contract for a VOID with no round during the call and for an unrevealed MISS. */
  async settle(signer: Signer, id: bigint, startRound: bigint, endRound: bigint) {
    if (this.version !== 2) throw new Error("settle(id, start, end) is v2 only");
    return (await send(this.as(signer), "settle", [id, startRound, endRound], 0n, SETTLE_HEADROOM)).hash;
  }
  /** v1 only: the first round at or after expiry. */
  async settleV1(signer: Signer, id: bigint, roundId: bigint) {
    if (this.version !== 1) throw new Error("settleV1 is v1 only");
    return (await send(this.as(signer), "settle", [id, roundId])).hash;
  }
  /** v1 only: no round since expiry. */
  async settleAtLatestV1(signer: Signer, id: bigint) {
    if (this.version !== 1) throw new Error("settleAtLatestV1 is v1 only");
    return (await send(this.as(signer), "settleAtLatest", [id])).hash;
  }
  async withdrawMarketFees(market: Signer) {
    return (await send(this.as(market), "withdrawMarketFees", [])).hash;
  }
  private safeParse(l: { topics: readonly string[]; data: string }) {
    try {
      return this.iface.parseLog(l);
    } catch {
      return null;
    }
  }
}

// ---------------------------------------------------------------- Chainlink HBAR/USD

const FEED_ABI = [
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function getRoundData(uint80 roundId) view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
];
export const feed = new Contract(TESTNET.feed, FEED_ABI, provider);
export type FeedRound = { roundId: bigint; answer: bigint; updatedAt: number };

export async function latestRound(): Promise<FeedRound> {
  const r = await feed.latestRoundData();
  return { roundId: BigInt(r[0]), answer: BigInt(r[1]), updatedAt: Number(r[3]) };
}
export async function getRound(id: bigint): Promise<FeedRound | null> {
  try {
    const r = await feed.getRoundData(id);
    return Number(r[3]) === 0 ? null : { roundId: BigInt(r[0]), answer: BigInt(r[1]), updatedAt: Number(r[3]) };
  } catch {
    return null;
  }
}
/** The last `n` round prices, oldest first (stops at a phase boundary). */
export async function recentPrices(n: number): Promise<bigint[]> {
  const latest = await latestRound();
  const out = [latest.answer];
  let id = latest.roundId;
  for (let i = 1; i < n; i++) {
    const r = await getRound(id - 1n);
    if (!r) break;
    out.unshift(r.answer);
    id = r.roundId;
  }
  return out;
}
