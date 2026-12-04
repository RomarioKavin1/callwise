// Callwise seller kit: post a sealed call on CallEscrow, seal it with the market, reveal and settle after expiry,
// read your record, and register an ENS name. Standalone like the buyer kit (ethers + fetch, no monorepo deps).
//
// CallEscrow v2 (call ids from 1000) is where new calls are posted. Calls posted on the retired v1 (ids below 1000)
// are still revealed and settled on v1 (its own ABI and settle path): each call is sent to the contract saved with
// it in the secrets file, or, for an id that isn't in the file, to the contract its id belongs to.
// What a seller needs to know:
//   - horizon >= 30 min and bond >= the contract's minBond (0.6 HBAR), or postCall reverts.
//   - The start price is NOT the price when you post: it is the first Chainlink round after your post. The end
//     price is the round in force at expiry. No round between the two: VOID (bond back, not counted).
//   - reveal only works from expiry on (earlier it reverts), until expiry + 30 min. Unrevealed = MISS.
//   - settle(id, startRound, endRound) is permissionless and proves both rounds on-chain. The market settles your
//     call only if someone bought it: a call nobody bought is yours to settle (`sell settle`), and you are the one
//     paid on a HIT.
//
// The secret of every call, (up, salt), is saved to ~/.callwise/seller-calls.json (mode 600) BEFORE postCall is
// sent, so a crash can never lose a reveal. The folder follows CALLWISE_HOME; CALLWISE_SELLER_FILE overrides the file.
//
// Units: contract args are tinybar (1e8 per HBAR); the JSON-RPC tx `value` is weibar (1e18 per HBAR).
import { V1_CONTRACT, commitOf, isV1CallId } from "./chain.ts";
import { balanceHbar, fundsProblem, loadAccount } from "./wallet.ts";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AbiCoder, Contract, Interface, JsonRpcProvider, Wallet, getAddress, hexlify, keccak256, randomBytes, type Signer } from "ethers";
import { credsFromEnv, parseKey } from "./buy.ts";
import { KIT, RUN, hashscan, tildePath } from "./config.ts";
import { readEns, type EnsMarket } from "./ens.ts";
import { discover } from "./market.ts";
import { planSettle, type Round } from "./settlePath.ts";
import { chooseSettle } from "./settlePathV1.ts";
import { callwiseDir } from "./store.ts";

// ---------------------------------------------------------------- terms and units

/** The terms the market buys at (see apps/callwise-market config ECON): cover is fixed, the bond is a floor. */
export const SELL_TERMS = { coverTinybar: 60_000_000n, minBondTinybar: 60_000_000n, maxBuyers: 3, horizonS: 3600, minHorizonS: 1800 } as const;
/** HBAR of gas kept on top of bond x maxBuyers + listing fee when checking a seller's balance (a real post cost 0.454). */
export const POST_GAS_HEADROOM_HBAR = 0.6;
/** No kit tx is sent with a gas limit above this. */
const GAS_CAP = 1_500_000n;
/** `settle` needs head-room on top of the estimate: the contract checks 50k gas is left before each payout push. */
const SETTLE_HEADROOM = 90_000n;
const FIRST_CALL_ID = 1000n;
const WEIBAR_PER_TINYBAR = 10_000_000_000n;

/** "0.6" -> 60_000_000n tinybar. Refuses sub-tinybar amounts. */
export function hbarToTinybar(hbar: string | number): bigint {
  const m = /^(\d*)(?:\.(\d*))?$/.exec(String(hbar).trim());
  if (!m || (m[1] === "" && !m[2])) throw new Error(`bad HBAR amount: ${hbar}`);
  const frac = m[2] ?? "";
  if (frac.length > 8) throw new Error(`sub-tinybar HBAR amount: ${hbar}`);
  return BigInt(m[1] || "0") * 100_000_000n + BigInt(frac.padEnd(8, "0") || "0");
}
export const tinybarToHbar = (t: bigint) => Number(t) / 1e8;

/** The exact text signed (EIP-191) to seal a call with the market. */
export const sealMessage = (callId: string, up: boolean, salt: string) => `callwise seal ${callId} ${up ? "up" : "down"} ${salt}`;
/** The exact text signed (EIP-191) to register `<label>.<root>`; binds the pitch: sha256 hex of `description|url` ("" if no url). */
export const registerMessage = (label: string, evm: string, description: string, url?: string) =>
  `callwise register ${label} ${evm} ${createHash("sha256").update(`${description}|${url ?? ""}`, "utf8").digest("hex")}`;

// ---------------------------------------------------------------- key loading (one place)

export type SellerAccount = { id: string; key: string; evm: string };

/**
 * The seller's account: HEDERA_ACCOUNT_ID / HEDERA_PRIVATE_KEY from env, like the buyer side. An ECDSA key is
 * required (its EVM address is the seller on-chain). Kept to this one function so a wallet file can replace it.
 */
export async function loadSellerAccount(env: NodeJS.ProcessEnv = process.env): Promise<SellerAccount> {
  // Same precedence as buying: env HEDERA_ACCOUNT_ID + HEDERA_PRIVATE_KEY, else the local wallet (`callwise wallet new`).
  const a = await loadAccount(env, { resolve: false, role: "seller" });
  let raw: string;
  try {
    raw = "0x" + parseKey(a.key).toStringRaw();
    return { id: a.id, key: raw, evm: new Wallet(raw).address };
  } catch {
    throw new Error(`selling needs a testnet ECDSA key: use \`${RUN} wallet new\`, or an ECDSA (HEX) HEDERA_PRIVATE_KEY`);
  }
}

// ---------------------------------------------------------------- local secrets file

export type SellerCall = {
  /** Set once postCall is mined (absent if the post crashed before; recovered from the chain by commit). */
  callId?: string;
  up: boolean;
  salt: string;
  commit: string;
  seller: string;
  contract: string;
  tx?: string;
  bondTinybar: string;
  at: number;
  sealed?: boolean;
  sealError?: string;
  revealTx?: string;
  settleTx?: string;
  outcome?: "hit" | "miss" | "void";
};
type SellerFile = { v: 1; calls: SellerCall[] };

/** CALLWISE_SELLER_FILE, else seller-calls.json in the kit folder (CALLWISE_HOME, default ~/.callwise). */
export const sellerFile = () => process.env.CALLWISE_SELLER_FILE || join(callwiseDir(), "seller-calls.json");

export function loadCalls(path = sellerFile()): SellerCall[] {
  if (!existsSync(path)) return [];
  return (JSON.parse(readFileSync(path, "utf8")) as SellerFile).calls ?? [];
}

/** Atomic write (tmp + rename), directory 700, file 600. */
export function saveCalls(calls: SellerCall[], path = sellerFile()): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify({ v: 1, calls } satisfies SellerFile, null, 1) + "\n", { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

function updateCall(commit: string, patch: Partial<SellerCall>, path = sellerFile()): SellerCall {
  const calls = loadCalls(path);
  const c = calls.find((x) => x.commit === commit);
  if (!c) throw new Error(`no local call with commit ${commit}`);
  Object.assign(c, patch);
  saveCalls(calls, path);
  return c;
}

// ---------------------------------------------------------------- chain

const ESCROW_ABI = [
  "function postCall(bytes32 commit, uint32 horizon, uint256 coverPerBuyer, uint256 bondPerBuyer, uint8 maxBuyers) payable returns (uint256 id)",
  "function reveal(uint256 id, bool up, bytes32 salt)",
  "function settle(uint256 id, uint80 startRoundId, uint80 endRoundId)",
  "function withdrawOwed()",
  "function listingFee() view returns (uint256)",
  "function minBond() view returns (uint256)",
  "function callCount() view returns (uint256)",
  "function nextCallId() view returns (uint256)",
  "function owed(address) view returns (uint256)",
  "function sellerStats(address seller) view returns (uint256 posted, uint256 hits, uint256 misses, uint256 voids, uint256 unrevealed, uint256 earned, uint256 slashed)",
  "function getCall(uint256 id) view returns (tuple(address seller, bytes32 commit, uint64 postedAt, uint64 buyDeadline, uint64 expiry, uint64 revealDeadline, uint32 horizon, uint8 maxBuyers, bool revealed, bool up, uint8 outcome, uint256 coverPerBuyer, uint256 bondPerBuyer, uint80 startRound, int256 startPrice, uint80 endRound, int256 endPrice, address[] buyers))",
  "event Posted(uint256 indexed id, address indexed seller, bytes32 commit, uint32 horizon, uint64 postedAt, uint64 expiry, uint256 coverPerBuyer, uint256 bondPerBuyer, uint8 maxBuyers)",
  "error BadValue()", "error NotMarket()", "error UnknownCall()", "error BuyWindowClosed()", "error Full()", "error DuplicateBuyer()",
  "error BadReveal()", "error RevealClosed()", "error NotYet()", "error AlreadySettled()", "error TransferFailed()", "error GasTooLow()",
  "error RoundMissing(uint80 roundId)", "error EndRoundAfterExpiry(uint256 updatedAt)", "error NotLastRoundBeforeExpiry(uint256 nextUpdatedAt)",
  "error EndRoundWrongPhase(uint80 laterPhaseFirstRound)", "error StartRoundNotAfterPost(uint256 updatedAt)", "error NotFirstRoundAfterPost(uint256 prevUpdatedAt)",
  "error StartRoundWrongPhase()",
];
/** The retired CallEscrow v1 (ids 0..999): same getCall/reveal, but settle takes one round, or settleAtLatest. */
const ESCROW_V1_ABI = [
  "function reveal(uint256 id, bool up, bytes32 salt)",
  "function settle(uint256 id, uint80 roundId)",
  "function settleAtLatest(uint256 id)",
  "function listingFee() view returns (uint256)",
  "function callCount() view returns (uint256)",
  "function owed(address) view returns (uint256)",
  "function sellerStats(address seller) view returns (uint256 posted, uint256 hits, uint256 misses, uint256 voids, uint256 unrevealed, uint256 earned, uint256 slashed)",
  ESCROW_ABI.find((x) => x.startsWith("function getCall"))!,
  "error UnknownCall()", "error BadReveal()", "error RevealClosed()", "error NotYet()", "error AlreadySettled()", "error TransferFailed()",
  "error NotFirstRound(uint256 prevUpdatedAt)", "error RoundTooEarly(uint256 updatedAt)", "error UseRoundProof(uint256 latestUpdatedAt)",
];
const FEED_ABI = [
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function getRoundData(uint80 roundId) view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
];
const FEED = "0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a"; // Chainlink HBAR/USD, Hedera testnet
const OUTCOME = ["open", "hit", "miss", "void"] as const;

export type ChainCall = {
  id: string;
  seller: string;
  commit: string;
  postedAt: number;
  expiry: number;
  buyDeadline: number;
  revealDeadline: number;
  revealed: boolean;
  up: boolean;
  outcome: (typeof OUTCOME)[number];
  buyers: number;
  bondPerBuyer: bigint;
  coverPerBuyer: bigint;
  /** Set at settlement (0 before, and when there was no start round). */
  startRound: bigint;
  startPrice: bigint;
  endRound: bigint;
  endPrice: bigint;
};
export type Stats = { posted: bigint; hits: bigint; misses: bigint; voids: bigint; unrevealed: bigint; earned: bigint; slashed: bigint };

/** What the seller kit needs from CallEscrow (a fake in tests). Every write returns the EVM tx hash. */
export interface SellerEscrow {
  address: string;
  /** 1 = the retired CallEscrow v1 (ids below 1000; settle with `settleV1`). Absent = the current one (v2). */
  version?: 1 | 2;
  listingFee(): Promise<bigint>;
  /** The contract's floor for bondPerBuyer (tinybar). */
  minBond(): Promise<bigint>;
  /** One past the last call id (ids start at 1000). */
  nextCallId(): Promise<bigint>;
  postCall(commit: string, horizon: number, cover: bigint, bond: bigint, maxBuyers: number, valueTinybar: bigint): Promise<{ id: string; hash: string }>;
  getCall(id: string): Promise<ChainCall>;
  reveal(id: string, up: boolean, salt: string): Promise<string>;
  /** `startRound` is ignored by the contract for a VOID with no round during the call and for an unrevealed MISS. */
  settle(id: string, startRound: bigint, endRound: bigint): Promise<string>;
  /** v1 only: `settle(id, roundId)` with the first round at/after expiry, or `settleAtLatest(id)` when roundId is null. */
  settleV1?(id: string, roundId: bigint | null): Promise<string>;
  sellerStats(addr: string): Promise<Stats>;
  owed(addr: string): Promise<bigint>;
  latestRound(): Promise<Round>;
  getRound(id: bigint): Promise<Round | null>;
}

const provider = () => new JsonRpcProvider(KIT.hashio, 296, { staticNetwork: true, batchMaxCount: 1 });

/** A contract reference (0x…, 0.0.N or hedera:testnet:0.0.N) to its EVM address. */
async function resolveContract(ref: string, what: string): Promise<string> {
  ref = ref.trim().replace(/^hedera:testnet:/, "");
  if (/^0x[0-9a-fA-F]{40}$/.test(ref)) return getAddress(ref);
  if (!/^0\.0\.\d+$/.test(ref)) throw new Error(`no CallEscrow address (${what} is "${ref}"); set CALLWISE_CONTRACT`);
  if (ref === V1_CONTRACT.contractId) return getAddress(V1_CONTRACT.address);
  const r = await fetch(`${KIT.mirror}/contracts/${ref}`, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`mirror: contract ${ref} HTTP ${r.status}`);
  return getAddress(((await r.json()) as { evm_address: string }).evm_address);
}

/**
 * The current CallEscrow's EVM address (where new calls are posted): CALLWISE_CONTRACT (0x… or 0.0.N), else ENS
 * `callwise.contract` on the root.
 */
export async function escrowAddress(ens?: EnsMarket | null): Promise<string> {
  const env = process.env.CALLWISE_CONTRACT?.trim();
  if (env) return resolveContract(env, "CALLWISE_CONTRACT");
  return resolveContract((ens ?? (await readEns())).contract || "", "ENS callwise.contract");
}

/** The retired CallEscrow v1's EVM address: ENS `callwise.contract.previous`, else the kit's built-in v1. */
export async function previousEscrowAddress(ens?: EnsMarket | null): Promise<string> {
  const prev = ens?.previousContract?.trim();
  if (prev) return resolveContract(prev, "ENS callwise.contract.previous").catch(() => getAddress(V1_CONTRACT.address));
  return getAddress(V1_CONTRACT.address);
}

function revertName(e: unknown, iface: Interface): string {
  const err = e as { revert?: { name?: string }; data?: string; info?: { error?: { data?: string } }; shortMessage?: string; message?: string };
  if (err?.revert?.name) return err.revert.name;
  const data = err?.data ?? err?.info?.error?.data;
  if (typeof data === "string" && data.length >= 10) {
    try {
      const p = iface.parseError(data);
      if (p) return p.name;
    } catch {}
  }
  return (err?.shortMessage ?? err?.message ?? String(e)).slice(0, 160);
}

/**
 * Live CallEscrow over hashio, signing with the seller's key. Gas limit = estimate + 15 % (Hedera bills ≥ 80 %),
 * never above GAS_CAP; a call that would need more is not sent.
 */
export function liveEscrow(address: string, signer: Signer, version: 1 | 2 = 2): SellerEscrow {
  const c = new Contract(address, version === 1 ? ESCROW_V1_ABI : ESCROW_ABI, signer);
  const feed = new Contract(FEED, FEED_ABI, signer.provider);
  const send = async (method: string, args: unknown[], valueTinybar = 0n, extraGas = 0n) => {
    const fn = c.getFunction(method);
    const ov = valueTinybar ? { value: valueTinybar * WEIBAR_PER_TINYBAR } : {};
    try {
      const est = await fn.estimateGas(...args, ov);
      if (est > GAS_CAP) throw new Error(`needs ${est} gas, over the ${GAS_CAP} cap: not sent`);
      const want = (est * 115n) / 100n + extraGas;
      const tx = await fn.send(...args, { ...ov, gasLimit: want > GAS_CAP ? GAS_CAP : want });
      const rc = await tx.wait();
      if (!rc || rc.status !== 1) throw new Error(`${method} reverted (${tx.hash})`);
      return rc;
    } catch (e) {
      throw new Error(`${method}: ${revertName(e, c.interface)}`);
    }
  };
  const toCall = (id: string, r: any): ChainCall => ({
    id,
    seller: String(r.seller).toLowerCase(),
    commit: String(r.commit),
    postedAt: Number(r.postedAt),
    expiry: Number(r.expiry),
    buyDeadline: Number(r.buyDeadline),
    revealDeadline: Number(r.revealDeadline),
    revealed: Boolean(r.revealed),
    up: Boolean(r.up),
    outcome: OUTCOME[Number(r.outcome)] ?? "open",
    buyers: (r.buyers as string[]).length,
    bondPerBuyer: BigInt(r.bondPerBuyer),
    coverPerBuyer: BigInt(r.coverPerBuyer),
    startRound: BigInt(r.startRound),
    startPrice: BigInt(r.startPrice),
    endRound: BigInt(r.endRound),
    endPrice: BigInt(r.endPrice),
  });
  return {
    address,
    version,
    listingFee: async () => BigInt(await c.listingFee()),
    minBond: async () => BigInt(await c.minBond()),
    nextCallId: async () => BigInt(await c.nextCallId()),
    async postCall(commit, horizon, cover, bond, maxBuyers, valueTinybar) {
      const rc = await send("postCall", [commit, horizon, cover, bond, maxBuyers], valueTinybar);
      const ev = rc.logs.map((l) => { try { return c.interface.parseLog(l); } catch { return null; } }).find((p) => p?.name === "Posted");
      if (!ev) throw new Error(`postCall: no Posted event (${rc.hash})`);
      return { id: String(ev.args.id), hash: rc.hash };
    },
    getCall: async (id) => toCall(id, await c.getCall(id)),
    reveal: async (id, up, salt) => (await send("reveal", [id, up, salt])).hash,
    async settle(id, startRound, endRound) {
      if (version === 1) throw new Error(`call ${id} is on CallEscrow v1: settle it with settleV1`);
      return (await send("settle", [id, startRound, endRound], 0n, SETTLE_HEADROOM)).hash;
    },
    async settleV1(id, roundId) {
      if (version !== 1) throw new Error("settleV1 is for CallEscrow v1 only");
      return (roundId !== null ? await send("settle", [id, roundId]) : await send("settleAtLatest", [id])).hash;
    },
    async sellerStats(addr) {
      const r = await c.sellerStats(addr);
      return { posted: BigInt(r[0]), hits: BigInt(r[1]), misses: BigInt(r[2]), voids: BigInt(r[3]), unrevealed: BigInt(r[4]), earned: BigInt(r[5]), slashed: BigInt(r[6]) };
    },
    owed: async (addr) => BigInt(await c.owed(addr)),
    async latestRound() {
      const r = await feed.latestRoundData();
      return { roundId: BigInt(r[0]), answer: BigInt(r[1]), updatedAt: Number(r[3]) };
    },
    async getRound(id) {
      try {
        const r = await feed.getRoundData(id);
        return Number(r[3]) === 0 ? null : { roundId: BigInt(r[0]), answer: BigInt(r[1]), updatedAt: Number(r[3]) };
      } catch {
        return null;
      }
    },
  };
}

// ---------------------------------------------------------------- context

export type SellCtx = {
  account: SellerAccount;
  signer: Signer;
  escrow: SellerEscrow;
  /**
   * The escrow at another address (the retired v1, for calls saved against it). Absent: only `escrow` is reachable.
   */
  escrowFor?: (address: string) => SellerEscrow;
  /** The retired CallEscrow v1's address (ENS `callwise.contract.previous`), for call ids below 1000. */
  v1Address?: string;
  /** Market API base from ENS (`discover()`), or null when it can't be found right now. */
  market: string | null;
  marketError?: string;
  file: string;
  fetch: typeof fetch;
  /** The seller account's HBAR balance (null: unknown). Absent: no balance check before posting. */
  balanceHbar?: () => Promise<number | null>;
  now: () => number;
  log: (s: string) => void;
};

/**
 * Build the live context: key, the current CallEscrow (from ENS) plus the retired v1 (ENS
 * `callwise.contract.previous`) for older calls, and the market endpoint (from ENS; optional for post/reveal/settle).
 */
export async function sellContext(log: (s: string) => void = () => {}): Promise<SellCtx> {
  const account = await loadSellerAccount();
  const signer = new Wallet(account.key, provider());
  let market: string | null = null;
  let marketError: string | undefined;
  let ens: EnsMarket | null = null;
  try {
    const m = await discover();
    market = m.api;
    ens = m.ens;
  } catch (e) {
    marketError = (e as Error).message;
  }
  const current = await escrowAddress(ens);
  const v1Address = await previousEscrowAddress(ens);
  const cache = new Map<string, SellerEscrow>();
  const escrowFor = (address: string) => {
    const a = getAddress(address);
    if (!cache.has(a)) cache.set(a, liveEscrow(a, signer, a === v1Address ? 1 : 2));
    return cache.get(a)!;
  };
  return { account, signer, escrow: escrowFor(current), escrowFor, v1Address, market, marketError, file: sellerFile(), fetch, balanceHbar: () => balanceHbar(account.id), now: () => Math.floor(Date.now() / 1000), log };
}

const sameAddr = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The escrow a call saved against `address` lives on (the current one, or the retired v1). */
export function escrowOf(ctx: SellCtx, address: string): SellerEscrow {
  if (sameAddr(address, ctx.escrow.address)) return ctx.escrow;
  const e = ctx.escrowFor?.(address);
  if (!e) throw new Error(`call is on contract ${address}, not ${ctx.escrow.address}, and no other contract is configured`);
  return e;
}

/** The escrow for a call id that is not in the local file: ids below 1000 are on v1, the rest on the current one. */
function escrowForId(ctx: SellCtx, id: string): SellerEscrow {
  if (/^\d+$/.test(id) && isV1CallId(id)) return escrowOf(ctx, ctx.v1Address ?? V1_CONTRACT.address);
  return ctx.escrow;
}

const isV1 = (e: SellerEscrow) => e.version === 1;

async function postJson(ctx: SellCtx, path: string, body: unknown): Promise<{ status: number; json: any }> {
  if (!ctx.market) throw new Error(`market not found (${ctx.marketError ?? "no endpoint"})`);
  const r = await ctx.fetch(`${ctx.market}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(90_000) });
  const text = await r.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = { error: text.slice(0, 200) };
  }
  return { status: r.status, json };
}

/** The horizon the market sells (its /health; the DEMO market uses a short one), else the standard 1 h. */
async function marketHorizon(ctx: SellCtx): Promise<number> {
  if (!ctx.market) return SELL_TERMS.horizonS;
  try {
    const r = await ctx.fetch(`${ctx.market}/health`, { signal: AbortSignal.timeout(10_000) });
    const h = Number(((await r.json()) as { horizon?: number }).horizon);
    return Number.isInteger(h) && h > 0 ? h : SELL_TERMS.horizonS;
  } catch {
    return SELL_TERMS.horizonS;
  }
}

/** A local call whose post crashed before we saw its id: find it on-chain by commit (scans the latest calls). */
async function recoverId(ctx: SellCtx, c: SellerCall, scan = 100): Promise<string | null> {
  const esc = escrowOf(ctx, c.contract);
  if (isV1(esc)) return null; // the v1 era is over: a v1 post that never got an id is not looked for
  const n = Number(await esc.nextCallId());
  for (let i = n - 1; i >= Math.max(Number(FIRST_CALL_ID), n - scan); i--) {
    const cc = await esc.getCall(String(i));
    if (cc.commit.toLowerCase() === c.commit.toLowerCase() && cc.seller === c.seller.toLowerCase()) {
      updateCall(c.commit, { callId: String(i) }, ctx.file);
      return String(i);
    }
  }
  return null;
}

/**
 * Your local calls, on whichever contract each was posted to (its `contract` in the file): v1 calls (ids below
 * 1000) are revealed and settled on v1, the rest on the current contract.
 */
function pick(ctx: SellCtx, which: string): SellerCall[] {
  const mine = loadCalls(ctx.file).filter((c) => sameAddr(c.seller, ctx.account.evm));
  if (which === "all") return mine;
  const found = mine.filter((x) => x.callId === which);
  // Ids never overlap across contracts, but prefer the contract the id belongs to if the file is odd.
  const want = escrowForId(ctx, which).address;
  const c = found.find((x) => sameAddr(x.contract, want)) ?? found[0];
  if (!c) throw new Error(`call ${which} is not in ${tildePath(ctx.file)}`);
  return [c];
}


// ---------------------------------------------------------------- post / seal

export type PostResult = { callId: string; up: boolean; commit: string; tx: string; link: string; bondHbar: number; valueHbar: number; sealed: boolean; sealNote: string };

/**
 * Post a sealed call: new salt -> commit -> save the secret locally -> postCall (value = bond·maxBuyers + listing
 * fee) -> seal with the market. A market that can't be reached does not fail the post: seal later with `sell seal`.
 */
export async function postCall(ctx: SellCtx, up: boolean, bondHbar: string | number = "0.6"): Promise<PostResult> {
  const bond = hbarToTinybar(bondHbar);
  if (bond < SELL_TERMS.minBondTinybar) throw new Error(`bond must be at least ${tinybarToHbar(SELL_TERMS.minBondTinybar)} HBAR per buyer (the market's floor)`);
  const [listingFee, horizon, minBond] = await Promise.all([ctx.escrow.listingFee(), marketHorizon(ctx), ctx.escrow.minBond()]);
  if (bond < minBond) throw new Error(`bond must be at least ${tinybarToHbar(minBond)} HBAR per buyer (the contract's minBond)`);
  if (horizon < SELL_TERMS.minHorizonS) throw new Error(`the market's horizon is ${horizon}s, but CallEscrow needs at least ${SELL_TERMS.minHorizonS}s`);
  const value = bond * BigInt(SELL_TERMS.maxBuyers) + listingFee;
  if (ctx.balanceHbar) {
    const need = tinybarToHbar(value) + POST_GAS_HEADROOM_HBAR;
    const bad = fundsProblem(await ctx.balanceHbar().catch(() => null), need, ctx.account.id, `posting (bond ${tinybarToHbar(bond)} x ${SELL_TERMS.maxBuyers} + ${tinybarToHbar(listingFee)} listing fee + ~${POST_GAS_HEADROOM_HBAR} gas)`);
    if (bad) throw new Error(bad);
  }
  const salt = hexlify(randomBytes(32));
  const seller = getAddress(ctx.account.evm);
  const commit = commitOf(seller, up, salt);
  // The secret is on disk before the tx is sent.
  const entry: SellerCall = { up, salt, commit, seller, contract: ctx.escrow.address, bondTinybar: bond.toString(), at: ctx.now() };
  saveCalls([...loadCalls(ctx.file), entry], ctx.file);
  ctx.log(`posting ${up ? "UP" : "DOWN"} (horizon ${horizon}s, bond ${tinybarToHbar(bond)} HBAR x ${SELL_TERMS.maxBuyers}, sending ${tinybarToHbar(value)} HBAR incl. ${tinybarToHbar(listingFee)} listing fee)...`);
  const { id, hash } = await ctx.escrow.postCall(commit, horizon, SELL_TERMS.coverTinybar, bond, SELL_TERMS.maxBuyers, value);
  updateCall(commit, { callId: id, tx: hash }, ctx.file);
  ctx.log(`posted call #${id}: ${hashscan.tx(hash)}`);
  const s = await sealCall(ctx, id);
  return { callId: id, up, commit, tx: hash, link: hashscan.tx(hash), bondHbar: tinybarToHbar(bond), valueHbar: tinybarToHbar(value), sealed: s.sealed, sealNote: s.note };
}

export type SealResult = { callId: string; sealed: boolean; note: string; buyable?: boolean };

/** Hand the market this call's (up, salt), signed with the seller key. Never throws for an unreachable market. */
export async function sealCall(ctx: SellCtx, callId: string): Promise<SealResult> {
  const c = pick(ctx, callId)[0];
  if (!sameAddr(c.contract, ctx.escrow.address)) return { callId, sealed: false, note: `call ${callId} is on the retired contract ${c.contract}: the market no longer sells it` };
  const signature = await ctx.signer.signMessage(sealMessage(callId, c.up, c.salt));
  const later = `market not reachable yet; run \`${RUN} sell seal ${callId}\` later`;
  let r: { status: number; json: any };
  try {
    r = await postJson(ctx, `/calls/${callId}/seal`, { up: c.up, salt: c.salt, signature });
  } catch (e) {
    updateCall(c.commit, { sealed: false, sealError: (e as Error).message.slice(0, 160) }, ctx.file);
    return { callId, sealed: false, note: `${later} (${(e as Error).message.slice(0, 120)})` };
  }
  if (r.status === 200) {
    updateCall(c.commit, { sealed: true, sealError: undefined }, ctx.file);
    const note = r.json.buyable === false ? `sealed, but not buyable: ${r.json.problem ?? "buy window closed or full"}` : "sealed with the market: buyers can now buy it";
    return { callId, sealed: true, note, buyable: r.json.buyable };
  }
  const why = `HTTP ${r.status}: ${r.json?.error ?? "?"}`;
  updateCall(c.commit, { sealed: false, sealError: why }, ctx.file);
  // 404 / 405 / 5xx: the market doesn't have /seal yet or is down. 4xx with a reason: the market refused it.
  if ((r.status === 404 && !/unknown call/.test(String(r.json?.error))) || r.status === 405 || r.status >= 500) return { callId, sealed: false, note: `${later} (${why})` };
  return { callId, sealed: false, note: `market refused the seal: ${why}` };
}

// ---------------------------------------------------------------- reveal / settle

export type StepResult = { callId: string; action: string; tx?: string; link?: string; note?: string };

/** Reveal expired, unrevealed calls from the local file (never before expiry: the contract reverts, by design). */
export async function revealCalls(ctx: SellCtx, which = "all"): Promise<StepResult[]> {
  const out: StepResult[] = [];
  for (const c of pick(ctx, which)) {
    const id = c.callId ?? (await recoverId(ctx, c));
    if (!id) {
      out.push({ callId: "?", action: "skip", note: `commit ${c.commit.slice(0, 10)}… not found on-chain (post never landed)` });
      continue;
    }
    const esc = escrowOf(ctx, c.contract);
    const cc = await esc.getCall(id);
    const t = ctx.now();
    if (cc.outcome !== "open") {
      updateCall(c.commit, { outcome: cc.outcome }, ctx.file);
      if (which !== "all") out.push({ callId: id, action: "skip", note: `already settled: ${cc.outcome}` });
      continue;
    }
    if (cc.revealed) {
      if (which !== "all") out.push({ callId: id, action: "skip", note: "already revealed" });
      continue;
    }
    if (t < cc.expiry) {
      out.push({ callId: id, action: "wait", note: `expires ${inTime(cc.expiry - t)}; reveal after that` });
      continue;
    }
    if (t >= cc.revealDeadline) {
      out.push({ callId: id, action: "skip", note: "reveal window closed (counts as a MISS)" });
      continue;
    }
    try {
      const tx = await esc.reveal(id, c.up, c.salt);
      updateCall(c.commit, { revealTx: tx }, ctx.file);
      out.push({ callId: id, action: "revealed", tx, link: hashscan.tx(tx), note: `${c.up ? "up" : "down"}${isV1(esc) ? " (CallEscrow v1)" : ""}` });
    } catch (e) {
      out.push({ callId: id, action: "error", note: (e as Error).message });
    }
  }
  return out;
}

/** "in 57 min" / "in 40 s" (rounded up, so it never says "in 0 min"). */
export const inTime = (s: number) => (s >= 60 ? `in ${Math.ceil(s / 60)} min` : `in ${Math.max(0, s)} s`);

/**
 * Settle after expiry (permissionless; any call id works, `all` = yours from the local file). Each call is settled
 * on the contract it lives on.
 *   v2: same search as the market: `settle(id, startRound, endRound)` with the first Chainlink round after posting
 *       and the round in force at expiry; `settle(id, 0, endRound)` when no round landed during the call (VOID);
 *       `settle(id, 0, 0)` for a call never revealed by its deadline (MISS).
 *   v1: `settle(id, roundId)` with the first round at/after expiry, or `settleAtLatest(id)` when the feed has not
 *       moved since expiry or the call was never revealed.
 */
export async function settleCalls(ctx: SellCtx, which = "all", graceS = 10): Promise<StepResult[]> {
  const local = (id: string) => pick(ctx, "all").find((c) => c.callId === id && sameAddr(c.contract, escrowForId(ctx, id).address)) ?? pick(ctx, "all").find((c) => c.callId === id);
  const ids: { id: string; commit?: string; esc: SellerEscrow }[] =
    which === "all"
      ? pick(ctx, "all").filter((c) => c.callId && !c.outcome).map((c) => ({ id: c.callId!, commit: c.commit, esc: escrowOf(ctx, c.contract) }))
      : [(() => {
          const c = local(which);
          return { id: which, commit: c?.commit, esc: c ? escrowOf(ctx, c.contract) : escrowForId(ctx, which) };
        })()];
  const out: StepResult[] = [];
  for (const { id, commit, esc } of ids) {
    const cc = await esc.getCall(id);
    const t = ctx.now();
    if (cc.outcome !== "open") {
      if (commit) updateCall(commit, { outcome: cc.outcome }, ctx.file);
      if (which !== "all") out.push({ callId: id, action: "skip", note: `already settled: ${cc.outcome}` });
      continue;
    }
    if (t < cc.expiry + graceS) {
      out.push({ callId: id, action: "wait", note: `settle opens ${inTime(cc.expiry + graceS - t)}` });
      continue;
    }
    if (!cc.revealed && t < cc.revealDeadline) {
      out.push({ callId: id, action: "wait", note: "not revealed yet: reveal first (or wait for the reveal deadline: then it settles as a MISS)" });
      continue;
    }
    let send: () => Promise<string>;
    let how: string;
    if (isV1(esc)) {
      if (!esc.settleV1) throw new Error(`call ${id} is on CallEscrow v1, which this kit can't settle here`);
      let roundId: bigint | null = null;
      if (cc.revealed) {
        const ch = await chooseSettle(cc.expiry, t, await esc.latestRound(), (r: bigint) => esc.getRound(r), graceS);
        if (ch.kind === "wait") {
          out.push({ callId: id, action: "wait", note: ch.reason });
          continue;
        }
        roundId = ch.kind === "round" ? ch.roundId : null;
      }
      how = roundId !== null ? `v1 settle(round ${roundId})` : cc.revealed ? "v1 settleAtLatest: no feed round since expiry" : "v1 settleAtLatest: never revealed";
      send = () => esc.settleV1!(id, roundId);
    } else if (!cc.revealed) {
      how = "settle(0, 0): never revealed";
      send = () => esc.settle(id, 0n, 0n);
    } else {
      const plan = await planSettle(cc, t, await esc.latestRound(), (r: bigint) => esc.getRound(r), graceS);
      if (plan.kind === "wait" || plan.kind === "stuck") {
        out.push({ callId: id, action: plan.kind === "wait" ? "wait" : "error", note: plan.kind === "wait" ? plan.reason : `the feed cannot prove this call's rounds yet: ${plan.reason}` });
        continue;
      }
      const endRound = plan.endRound;
      const startRound = plan.kind === "price" ? plan.startRound : 0n;
      how = plan.kind === "price" ? `settle(start ${startRound}, end ${endRound})` : `settle(0, end ${endRound}): no Chainlink round during the call`;
      send = () => esc.settle(id, startRound, endRound);
    }
    try {
      const tx = await send();
      const after = await esc.getCall(id);
      if (commit) updateCall(commit, { settleTx: tx, outcome: after.outcome === "open" ? undefined : after.outcome }, ctx.file);
      const prices = after.startRound !== 0n && after.endRound !== 0n ? ` (${Number(after.startPrice) / 1e8} -> ${Number(after.endPrice) / 1e8} USD)` : "";
      out.push({ callId: id, action: "settled", tx, link: hashscan.tx(tx), note: `${after.outcome.toUpperCase()}${prices} via ${how}` });
    } catch (e) {
      out.push({ callId: id, action: /AlreadySettled/.test((e as Error).message) ? "skip" : "error", note: (e as Error).message });
    }
  }
  return out;
}

// ---------------------------------------------------------------- status / register

export type StatusResult = {
  account: string;
  evm: string;
  contract: string;
  market: string | null;
  file: string;
  stats: { posted: number; hits: number; misses: number; voids: number; unrevealed: number; earnedHbar: number; slashedHbar: number; owedHbar: number };
  calls: { callId: string | null; contract: string; direction: "up" | "down"; status: string; buyers: number | null; sealed: boolean; expiry: number | null; next: string | null; post: string | null }[];
};

/** Your on-chain record (`sellerStats`) and each local call's live state. */
export async function status(ctx: SellCtx, limit = 20): Promise<StatusResult> {
  const evm = getAddress(ctx.account.evm);
  const [s, owed] = await Promise.all([ctx.escrow.sellerStats(evm), ctx.escrow.owed(evm)]);
  const t = ctx.now();
  const calls: StatusResult["calls"] = [];
  for (const c of pick(ctx, "all").slice(-limit).reverse()) {
    const id = c.callId ?? null;
    let st = "unknown (post not confirmed)";
    let buyers: number | null = null;
    let expiry: number | null = null;
    let next: string | null = null;
    const esc = escrowOf(ctx, c.contract);
    if (id) {
      const cc = await esc.getCall(id);
      buyers = cc.buyers;
      expiry = cc.expiry;
      if (cc.outcome !== "open") {
        st = cc.outcome.toUpperCase();
        if (c.outcome !== cc.outcome) updateCall(c.commit, { outcome: cc.outcome }, ctx.file);
      } else if (t < cc.buyDeadline) st = "open (buy window)";
      else if (t < cc.expiry) st = "running";
      else st = cc.revealed ? "expired, revealed" : "expired, unrevealed";
      if (cc.outcome === "open" && !c.sealed && t < cc.expiry && !isV1(esc)) next = `${RUN} sell seal ${id}`;
      else if (cc.outcome === "open" && !cc.revealed && t >= cc.expiry && t < cc.revealDeadline) next = `${RUN} sell reveal ${id}`;
      else if (cc.outcome === "open" && t >= cc.expiry + 10 && (cc.revealed || t >= cc.revealDeadline)) next = `${RUN} sell settle ${id}`;
    }
    calls.push({ callId: id, contract: isV1(esc) ? `${esc.address} (v1)` : esc.address, direction: c.up ? "up" : "down", status: st, buyers, sealed: Boolean(c.sealed), expiry, next, post: c.tx ? hashscan.tx(c.tx) : null });
  }
  return {
    account: ctx.account.id,
    evm,
    contract: ctx.escrow.address,
    market: ctx.market,
    file: ctx.file,
    stats: {
      posted: Number(s.posted), hits: Number(s.hits), misses: Number(s.misses), voids: Number(s.voids), unrevealed: Number(s.unrevealed),
      earnedHbar: tinybarToHbar(s.earned), slashedHbar: tinybarToHbar(s.slashed), owedHbar: tinybarToHbar(owed),
    },
    calls,
  };
}

export type RegisterResult = { label: string; name: string | null; status: string; txs: Record<string, string>; links?: Record<string, string>; error?: string };

/**
 * Ask the market for `<label>.<root>` on ENS. Needs ≥ 1 posted call. The market's root owner key creates the name;
 * your EVM address gets the pitch-key roles (description, agent-context, url), the market the stats keys.
 */
export async function registerSeller(ctx: SellCtx, label: string, description: string, url?: string, pollMs = 5000, timeoutMs = 240_000): Promise<RegisterResult> {
  const evm = getAddress(ctx.account.evm);
  const signature = await ctx.signer.signMessage(registerMessage(label, evm, description, url));
  const r = await postJson(ctx, "/sellers/register", { label, evm, description, ...(url ? { url } : {}), signature });
  if (r.status === 202) {
    ctx.log(`registration of ${label} is running on Sepolia; waiting...`);
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      await new Promise((ok) => setTimeout(ok, pollMs));
      const p = await ctx.fetch(`${ctx.market}/sellers/register/${label}`, { signal: AbortSignal.timeout(20_000) }).then((x) => x.json() as Promise<any>).catch(() => null);
      if (p && p.status !== "pending") return { label, name: p.name, status: p.status, txs: p.txs ?? {}, links: p.links, error: p.error };
    }
    return { label, name: null, status: "pending", txs: {}, error: `still running; check ${ctx.market}/sellers/register/${label}` };
  }
  if (r.status !== 200) throw new Error(`register refused, HTTP ${r.status}: ${r.json?.error ?? "?"}`);
  return { label, name: r.json.name, status: r.json.status, txs: r.json.txs ?? {}, links: r.json.links, error: r.json.error };
}

// ---------------------------------------------------------------- CLI subcommands (mounted as `callwise sell …`)

const flag = (args: string[], name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const positional = (args: string[]) => args.filter((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--") && args[i - 1] !== "--json"));
const printSteps = (rs: StepResult[]) => {
  if (!rs.length) console.log("nothing to do");
  for (const r of rs) console.log(`#${r.callId.padEnd(5)} ${r.action.padEnd(9)} ${r.note ?? ""}${r.link ? `  ${r.link}` : ""}`);
};
const out = (o: unknown) => console.log(JSON.stringify(o, null, 2));

export const SELL_USAGE = `usage: sell <command>
  post <up|down> [--bond <hbar>]       post a sealed call (bond per buyer, default and minimum 0.6; 3 buyer slots + 0.1 listing fee
                                        + ~0.5 gas: about 2.4 HBAR at the default bond, checked before sending)
                                        up/down is measured from the first Chainlink round AFTER your post to the price in force at expiry
  seal <callId>                         (re)send a call's secret to the market
  reveal <callId|all>                   reveal your expired, unrevealed calls (the contract rejects a reveal before expiry; if a call
                                        has buyers and you haven't, the market reveals for you about a minute after expiry)
  settle <callId|all>                   settle expired calls (permissionless; the market only settles calls with buyers)
                                        calls on the retired CallEscrow v1 (ids below 1000) are revealed and settled on v1
  status                                your on-chain record and your calls
  register <label> "<description>" [--url https://…]   get <label>.<root> on ENS (after your first call)
  add --json for machine output`;

/** `sell` subcommands: each takes the args after its name. Keys come from loadSellerAccount(). */
export const sellCommands: Record<string, (args: string[]) => Promise<void>> = {
  async post(args) {
    const [dir] = positional(args);
    if (dir !== "up" && dir !== "down") throw new Error("usage: sell post <up|down> [--bond <hbar>]");
    const json = args.includes("--json");
    const ctx = await sellContext(json ? () => {} : console.log);
    const r = await postCall(ctx, dir === "up", flag(args, "--bond") ?? "0.6");
    if (json) return out(r);
    console.log(`\ncall #${r.callId} ${dir.toUpperCase()}  bond ${r.bondHbar} HBAR/buyer  sent ${r.valueHbar} HBAR\n  post ${r.link}\n  ${r.sealNote}\n  secret saved in ${tildePath(ctx.file)}\n  after expiry: ${RUN} sell reveal ${r.callId} && ${RUN} sell settle ${r.callId} (if you don't reveal, the market reveals for you about a minute after expiry when the call has buyers)`);
  },
  async seal(args) {
    const [id] = positional(args);
    if (!id) throw new Error("usage: sell seal <callId>");
    const r = await sealCall(await sellContext(), id);
    if (args.includes("--json")) return out(r);
    console.log(`#${id}: ${r.note}`);
  },
  async reveal(args) {
    const r = await revealCalls(await sellContext(), positional(args)[0] ?? "all");
    if (args.includes("--json")) return out(r);
    printSteps(r);
  },
  async settle(args) {
    const r = await settleCalls(await sellContext(), positional(args)[0] ?? "all");
    if (args.includes("--json")) return out(r);
    printSteps(r);
  },
  async status(args) {
    const r = await status(await sellContext());
    if (args.includes("--json")) return out(r);
    const s = r.stats;
    console.log(`seller ${r.account} (${r.evm})  contract ${r.contract}  market ${r.market ?? "(not found)"}`);
    console.log(`record: ${s.posted} posted, ${s.hits} hit, ${s.misses} miss (${s.unrevealed} unrevealed), ${s.voids} void; earned ${s.earnedHbar} HBAR, slashed ${s.slashedHbar} HBAR${s.owedHbar ? `, owed ${s.owedHbar} HBAR` : ""}\n`);
    for (const c of r.calls) console.log(`#${String(c.callId ?? "?").padEnd(5)} ${c.direction.padEnd(4)} ${c.status.padEnd(20)} buyers ${c.buyers ?? "-"}  ${c.sealed ? "sealed" : "NOT sealed"}${c.next ? `  next: ${c.next}` : ""}`);
    if (!r.calls.length) console.log(`no calls in ${tildePath(r.file)}`);
  },
  async register(args) {
    const [label, description] = positional(args);
    if (!label || !description) throw new Error('usage: sell register <label> "<description>" [--url https://…]');
    const json = args.includes("--json");
    const r = await registerSeller(await sellContext(json ? () => {} : console.log), label, description, flag(args, "--url"));
    if (json) return out(r);
    console.log(`${r.name ?? label}: ${r.status}${r.error ? ` (${r.error})` : ""}`);
    for (const [k, v] of Object.entries(r.links ?? r.txs)) console.log(`  ${k.padEnd(16)} ${v}`);
  },
};
