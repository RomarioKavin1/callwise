// Read-only access to CallEscrow on Hedera testnet: hashio JSON-RPC for state and receipts, the mirror node for
// event logs (bounded timestamp ranges, at most 7 days per query). No keys. Behind an interface so tests can mock it.
import { AbiCoder, Contract, Interface, JsonRpcProvider, getAddress, keccak256, toBeHex, zeroPadValue } from "ethers";
import { KIT } from "./config.ts";

export const ESCROW_ABI = [
  "function getCall(uint256 id) view returns (tuple(address seller, bytes32 commit, uint64 postedAt, uint64 buyDeadline, uint64 expiry, uint64 revealDeadline, uint32 horizon, uint8 maxBuyers, bool revealed, bool up, uint8 outcome, uint256 coverPerBuyer, uint256 bondPerBuyer, uint80 startRound, int256 startPrice, uint80 endRound, int256 endPrice, address[] buyers))",
  "function isBuyer(uint256 id, address buyer) view returns (bool)",
  "function owed(address) view returns (uint256)",
  "event Covered(uint256 indexed id, address indexed buyer, uint256 amount)",
  "event Revealed(uint256 indexed id, bool up)",
  "event Settled(uint256 indexed id, uint8 outcome, uint80 endRound, int256 endPrice)",
  "event Paid(address indexed to, uint256 amount)",
  "event Owed(address indexed to, uint256 amount)",
];
export const escrowIface = new Interface(ESCROW_ABI);
export const TOPIC = {
  Covered: escrowIface.getEvent("Covered")!.topicHash,
  Revealed: escrowIface.getEvent("Revealed")!.topicHash,
  Settled: escrowIface.getEvent("Settled")!.topicHash,
  Paid: escrowIface.getEvent("Paid")!.topicHash,
  Owed: escrowIface.getEvent("Owed")!.topicHash,
};

export const OUTCOMES = ["OPEN", "HIT", "MISS", "VOID"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export type ContractRef = { address: string; contractId: string };
export const DEFAULT_CONTRACT: ContractRef = {
  address: process.env.CALLWISE_CONTRACT_EVM || "0x62d62c85678A7538A1ed234967983c344238538F",
  contractId: process.env.CALLWISE_CONTRACT || "0.0.11720179",
};

/** A call as stored on-chain (amounts in tinybar, prices 8 dp). */
export type OnchainCall = {
  id: string;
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
  startRound: bigint;
  startPrice: bigint;
  endRound: bigint;
  endPrice: bigint;
  buyers: string[];
};

export type Log = { topics: string[]; data: string; txHash: string; timestamp?: string };

export interface Chain {
  contract: ContractRef;
  getCall(id: string): Promise<OnchainCall>;
  isBuyer(id: string, evm: string): Promise<boolean>;
  /** Logs this contract emitted in one EVM tx (by hash), or null if the receipt is not found. */
  receiptLogs(txHash: string): Promise<Log[] | null>;
  /** Mirror-node logs of this contract matching topics, between two unix times (span <= 7 days). */
  logs(q: { topic0: string; topic1?: string; topic2?: string; from: number; to: number }): Promise<Log[]>;
  /** All logs of this contract at one consensus timestamp (i.e. one transaction). */
  logsAt(timestamp: string): Promise<Log[]>;
}

/** commit = keccak256(abi.encode(seller, up, salt)), identical to CallEscrow.commitOf. */
export function commitOf(seller: string, up: boolean, salt: string): string {
  return keccak256(AbiCoder.defaultAbiCoder().encode(["address", "bool", "bytes32"], [seller, up, salt]));
}

export const topicAddr = (evm: string) => zeroPadValue(getAddress(evm), 32).toLowerCase();
export const topicUint = (n: string | bigint) => toBeHex(BigInt(n), 32).toLowerCase();

export function decodeCall(id: string, r: any): OnchainCall {
  return {
    id: String(id),
    seller: String(r.seller).toLowerCase(),
    commit: String(r.commit).toLowerCase(),
    postedAt: Number(r.postedAt),
    buyDeadline: Number(r.buyDeadline),
    expiry: Number(r.expiry),
    revealDeadline: Number(r.revealDeadline),
    horizon: Number(r.horizon),
    maxBuyers: Number(r.maxBuyers),
    revealed: Boolean(r.revealed),
    up: Boolean(r.up),
    outcome: OUTCOMES[Number(r.outcome)] ?? "OPEN",
    coverPerBuyer: BigInt(r.coverPerBuyer),
    bondPerBuyer: BigInt(r.bondPerBuyer),
    startRound: BigInt(r.startRound),
    startPrice: BigInt(r.startPrice),
    endRound: BigInt(r.endRound),
    endPrice: BigInt(r.endPrice),
    buyers: [...r.buyers].map((b: string) => b.toLowerCase()),
  };
}

type MirrorLog = { topics: string[]; data: string; transaction_hash: string; timestamp: string };
const fromMirror = (l: MirrorLog): Log => ({ topics: l.topics.map((t) => t.toLowerCase()), data: l.data, txHash: l.transaction_hash, timestamp: l.timestamp });

async function mirrorLogs(contractId: string, query: string): Promise<Log[]> {
  const out: Log[] = [];
  let url: string | null = `${KIT.mirror}/contracts/${contractId}/results/logs?${query}`;
  for (let page = 0; url && page < 10; page++) {
    const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`mirror logs: HTTP ${r.status}`);
    const j = (await r.json()) as { logs?: MirrorLog[]; links?: { next?: string | null } };
    out.push(...(j.logs ?? []).map(fromMirror));
    url = j.links?.next ? new URL(j.links.next, KIT.mirror).toString() : null;
  }
  return out;
}

/** The live, read-only chain: hashio for state, the mirror node for logs. */
export function liveChain(contract: ContractRef = DEFAULT_CONTRACT): Chain {
  const provider = new JsonRpcProvider(KIT.hashio, 296, { staticNetwork: true });
  const c = new Contract(contract.address, ESCROW_ABI, provider);
  return {
    contract,
    async getCall(id) {
      return decodeCall(id, await c.getCall(BigInt(id)));
    },
    async isBuyer(id, evm) {
      return Boolean(await c.isBuyer(BigInt(id), evm));
    },
    async receiptLogs(txHash) {
      const r = await provider.getTransactionReceipt(txHash);
      if (!r) return null;
      return r.logs
        .filter((l) => l.address.toLowerCase() === contract.address.toLowerCase())
        .map((l) => ({ topics: l.topics.map((t) => t.toLowerCase()), data: l.data, txHash }));
    },
    async logs({ topic0, topic1, topic2, from, to }) {
      const q = new URLSearchParams({ topic0, order: "asc", limit: "100" });
      if (topic1) q.set("topic1", topic1);
      if (topic2) q.set("topic2", topic2);
      return mirrorLogs(contract.contractId, `${q}&timestamp=gte:${from}&timestamp=lte:${to}`);
    },
    async logsAt(timestamp) {
      return mirrorLogs(contract.contractId, `timestamp=${timestamp}&limit=100`);
    },
  };
}

/** Resolve a contract id (0.0.N) to its EVM address via the mirror node. */
export async function contractRef(contractId: string): Promise<ContractRef> {
  if (contractId === DEFAULT_CONTRACT.contractId) return DEFAULT_CONTRACT;
  const r = await fetch(`${KIT.mirror}/contracts/${contractId}`, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`mirror /contracts/${contractId}: HTTP ${r.status}`);
  const j = (await r.json()) as { evm_address: string };
  return { address: getAddress(j.evm_address), contractId };
}

/** `callwise.contract` on the ENS root is `hedera:testnet:0.0.N`. */
export const contractIdFromEns = (s: string | undefined | null) => (/(0\.0\.\d+)\s*$/.exec(s ?? "")?.[1] ?? null);
