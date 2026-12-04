// Env and fixed testnet facts for the house buyer. Keys are read here and never printed.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const here = dirname(fileURLToPath(import.meta.url));
export const APP_DIR = join(here, "..");
export const REPO_DIR = join(APP_DIR, "..", "..");
dotenv.config({ path: join(REPO_DIR, ".env"), quiet: true });

if ((process.env.HEDERA_NETWORK || "testnet") !== "testnet") throw new Error("callwise-buyer runs on testnet only");

export const TESTNET = {
  rpc: process.env.CALLWISE_HEDERA_RPC || "https://testnet.hashio.io/api",
  mirror: "https://testnet.mirrornode.hedera.com/api/v1",
  router: "0.0.19264", // SaucerSwap V1 router
  whbar: "0.0.15058", // WHBAR token (path token)
  usdc: "0.0.5449", // SaucerSwap testnet USDC, 6 dp
  gas: 300_000, // sell_hbar used ~144k
  gasBuyHbar: 900_000, // buy_hbar unwraps WHBAR inside the router; 300k ran out (INSUFFICIENT_GAS on the inner approve)
};

const num = (k: string, d: number) => (process.env[k] !== undefined && process.env[k] !== "" ? Number(process.env[k]) : d);

export const CFG = {
  everyMin: num("CALLWISE_BUYER_EVERY_MIN", 5), // must be shorter than the 15 min buy window
  /** Assumed HBAR value of acting on a correct call (see README: an assumption, not data). */
  // Value (HBAR) of acting on a right call (and lost on a wrong one). Assumption: a ~400 HBAR book x ~0.5 % average
  // 1 h move = ~2 HBAR. Break-even hit rate at the 0.6/0.6 terms is then ~64 %, so weaker sellers are skipped.
  // The live testnet swap is 1 HBAR, so the trade is a proxy for that book, not the book itself. What the swap
  // really made or lost is measured per position (src/pnl.ts) and logged to HCS as `kind: "position"`.
  tradeEdge: num("CALLWISE_TRADE_EDGE", 2),
  /** Fixed size of the swap made on each bought call (HBAR). Never above swapCapHbar. */
  swapHbar: num("CALLWISE_BUYER_SWAP_HBAR", 1),
  /** Hard cap the SwapCap policy enforces on any swap (HBAR). */
  swapCapHbar: num("CALLWISE_BUYER_SWAP_CAP_HBAR", 2),
  slippageBps: num("CALLWISE_BUYER_SLIPPAGE_BPS", 500),
  /** Lifetime HBAR budget for buys + swaps tracked in .state (the agent stops buying past it). */
  budgetHbar: num("CALLWISE_BUYER_BUDGET_HBAR", 15),
  /** Minimum EV (HBAR) to buy. */
  minEv: num("CALLWISE_BUYER_MIN_EV", 0),
  stateDir: process.env.CALLWISE_BUYER_STATE_DIR || join(APP_DIR, ".state"),
  marketState: process.env.CALLWISE_MARKET_STATE || join(REPO_DIR, "apps", "callwise-market", ".state", "state.json"),
};

export type Account = { id: string; key: string; evm: string };

export function buyerAccount(): Account {
  const id = process.env.CW_BUYER_ID, key = process.env.CW_BUYER_KEY, evm = process.env.CW_BUYER_EVM;
  if (!id || !key || !evm) throw new Error("missing CW_BUYER_ID / CW_BUYER_KEY / CW_BUYER_EVM");
  return { id, key, evm: evm.toLowerCase() };
}

/** The buyer's decisions topic on testnet (used when no state file or env var names one). */
export const DECISIONS_TOPIC = "0.0.11720787";

export const lz = (id: string) => "0x" + BigInt(id.split(".")[2]).toString(16).padStart(40, "0");
export const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), "[buyer]", ...a);
