import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

/**
 * Load secrets without printing them. Order: $HEARSAY_ENV, then the nearest `.env` walking up
 * from this package (a git worktree lives inside the main checkout, so this finds the real one).
 */
function loadEnv(): string | null {
  const explicit = process.env.HEARSAY_ENV;
  if (explicit) {
    dotenv.config({ path: explicit, quiet: true });
    return explicit;
  }
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 10; i++) {
    const p = join(dir, ".env");
    if (existsSync(p)) {
      dotenv.config({ path: p, quiet: true });
      return p;
    }
    const up = resolve(dir, "..");
    if (up === dir) break;
    dir = up;
  }
  return null;
}

export const envPath = loadEnv();

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`missing env ${name} (env file: ${envPath ?? "none found"})`);
  return v;
}

export const lz = (num: number | bigint) => "0x" + BigInt(num).toString(16).padStart(40, "0");
export const idNum = (id: string) => Number(id.split(".")[2]);

export const NETWORK = process.env.HEDERA_NETWORK || "testnet";
if (NETWORK !== "testnet") throw new Error(`Gate 1 runs on testnet only (HEDERA_NETWORK=${NETWORK})`);

export const operatorId = () => need("HEDERA_OPERATOR_ID");
export const operatorKey = () => need("HEDERA_OPERATOR_KEY");

export const TESTNET = {
  mirror: "https://testnet.mirrornode.hedera.com/api/v1",
  rpc: "https://testnet.hashio.io/api",
  router: "0.0.19264", // SaucerSwap V1 router
  whbarToken: "0.0.15058", // path token (not the 0.0.15057 wrapper contract)
  usdc: "0.0.5449", // SaucerSwap testnet USDC, 6 dp
  usdcDecimals: 6,
  gas: 300_000,
};

export const MAINNET = {
  rpc: process.env.HEDERA_MAINNET_RPC || "https://mainnet.hashio.io/api",
  chainlinkHbarUsd: process.env.CHAINLINK_HBAR_USD || "0xAF685FB45C12b92b5054ccb9313e135525F9b5d5",
  router: "0.0.3045981", // SaucerSwap V1 router
  whbarToken: "0.0.1456986", // 0x…163B5a (router.WHBAR() returns the 0x…163B59 wrapper)
  usdc: "0.0.456858",
};

export const CAP_HBAR = 5;

export const hashscanTx = (consensusTs: string) => `https://hashscan.io/testnet/transaction/${consensusTs}`;
export const hashscanTopic = (topicId: string) => `https://hashscan.io/testnet/topic/${topicId}`;
export const mirrorTxId = (txId: string) => {
  // 0.0.123@1700000000.000000123 -> 0.0.123-1700000000-000000123
  const [acct, ts] = txId.split("@");
  const [s, n] = ts.split(".");
  return `${acct}-${s}-${n}`;
};
