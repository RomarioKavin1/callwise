// Env, accounts and economics for the Callwise market agent. Keys are read here and never printed.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const here = dirname(fileURLToPath(import.meta.url));
export const APP_DIR = join(here, "..");
export const REPO_DIR = join(APP_DIR, "..", "..");
dotenv.config({ path: join(REPO_DIR, ".env"), quiet: true });

if ((process.env.HEDERA_NETWORK || "testnet") !== "testnet") throw new Error("callwise-market runs on testnet only");

export const TESTNET = {
  rpc: process.env.CALLWISE_HEDERA_RPC || "https://testnet.hashio.io/api",
  chainId: 296,
  mirror: "https://testnet.mirrornode.hedera.com/api/v1",
  feed: "0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a",
  facilitator: "https://api.testnet.blocky402.com",
  network: "hedera:testnet" as const,
};

/** Economics, all in tinybar (1e8 per HBAR). */
export const TINYBAR = 100_000_000n;
export const ECON = {
  price: 100_000_000n, // 1 HBAR via x402
  // Market keeps price - cover = 0.4 HBAR per buyer: it pays the cover tx gas (~0.2 HBAR) and stays profitable.
  // A blind buyer at 50 % still loses: 0.5 x (0.6 + 0.6 - 1.0) - 0.5 x 1.0 = -0.4 HBAR per call.
  cover: 60_000_000n, // 0.6 HBAR escrowed per buyer
  bond: 60_000_000n, // 0.6 HBAR per buyer slot
  listingFee: 10_000_000n, // 0.1 HBAR
  maxBuyers: 3,
};

/** CallEscrow v2 rejects a shorter horizon (MIN_HORIZON). A DEMO horizon below it cannot be posted. */
export const MIN_HORIZON_S = 1800;
/** No market tx is ever sent with a gas limit above this (settle uses ~0.3M; Hedera bills >= 80 % of the limit). */
export const GAS_CAP = BigInt(process.env.CALLWISE_GAS_CAP || 1_500_000);
export const DEMO_HORIZON_S = Number(process.env.CALLWISE_DEMO_HORIZON || 0) || 0;
export const DEMO = DEMO_HORIZON_S > 0;
export const HORIZON_S = DEMO ? DEMO_HORIZON_S : 3600;
export const POST_INTERVAL_S = Number(process.env.CALLWISE_POST_INTERVAL_S || 3600);
export const TICK_S = Number(process.env.CALLWISE_TICK_S || 60);
export const SETTLE_GRACE_S = 10;
/** After this long past expiry the market settles a house call itself (backstop). */
export const SETTLE_BACKSTOP_S = Number(process.env.CALLWISE_SETTLE_BACKSTOP_S || 600);
/**
 * v2 reveals only work from expiry on. House calls are revealed on the first tick REVEAL_GRACE_S past expiry
 * (hashio's block time lags wall-clock). After OUTSIDE_REVEAL_BACKSTOP_S past expiry the market reveals an outside
 * seller's sealed call itself (when the call has buyers and the seller has not revealed): the seller gets first go
 * for about a minute, and the reveal stays well inside the 30 min grace.
 */
export const REVEAL_GRACE_S = 10;
export const OUTSIDE_REVEAL_BACKSTOP_S = Math.min(Number(process.env.CALLWISE_REVEAL_BACKSTOP_S || 60), 1500);
export const PORT = Number(process.env.CALLWISE_PORT || 8790);
export const DATA_DIR = process.env.CALLWISE_DATA_DIR || join(APP_DIR, ".state");
export const AUTOPOST = (process.env.CALLWISE_AUTOPOST ?? "1") !== "0";

export type Agent = { name: string; id: string; key: string; evm: string };

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`missing env ${name}`);
  return v;
}

export function agent(name: "MARKET" | "MOMO" | "NEWSY" | "BUYER"): Agent {
  return { name: name.toLowerCase(), id: need(`CW_${name}_ID`), key: need(`CW_${name}_KEY`), evm: need(`CW_${name}_EVM`).toLowerCase() };
}

/** Our own accounts (ids and EVM addresses). A counterparty outside this set is "outside". */
export function houseSet(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const s = new Set<string>();
  for (const n of ["MARKET", "MOMO", "NEWSY", "BUYER"]) {
    for (const k of [`CW_${n}_ID`, `CW_${n}_EVM`]) {
      const v = env[k];
      if (v) s.add(v.toLowerCase());
    }
  }
  // Network fees are a cost, not a counterparty: never label them "outside".
  s.add("hedera-network-fees");
  // Other accounts we control (the deployer/operator, spike and test buyers), comma-separated ids or EVM addresses.
  for (const v of (env.CALLWISE_HOUSE_ACCOUNTS ?? "").split(",")) if (v.trim()) s.add(v.trim().toLowerCase());
  return s;
}

/** The public buy endpoint published to ENS `agent-endpoint[x402]` (null without CALLWISE_PUBLIC_URL). */
export function publicX402(): string | null {
  const base = process.env.CALLWISE_PUBLIC_URL?.replace(/\/$/, "");
  return base ? `${base}/calls/{id}/buy` : null;
}

export const hashscanTx = (consensusOrId: string) => `https://hashscan.io/testnet/transaction/${consensusOrId}`;
export const hashscanTopic = (id: string) => `https://hashscan.io/testnet/topic/${id}`;
export const hashscanAccount = (id: string) => `https://hashscan.io/testnet/account/${id}`;
export const hashscanContract = (id: string) => `https://hashscan.io/testnet/contract/${id}`;
export const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);
