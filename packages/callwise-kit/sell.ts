// Callwise seller kit CLI.
//   npx tsx sell.ts post <up|down> [--bond 0.6]   post a sealed call, save its secret, seal it with the market
//   npx tsx sell.ts seal <callId>                 retry sealing (e.g. the market was unreachable)
//   npx tsx sell.ts reveal <callId|all>           reveal after expiry
//   npx tsx sell.ts settle <callId|all>           settle after expiry (permissionless)
//   npx tsx sell.ts status                        your record (sellerStats) and calls
//   npx tsx sell.ts register <label> "<pitch>"    get <label>.<root> on ENS
// Env: HEDERA_ACCOUNT_ID, HEDERA_PRIVATE_KEY (a testnet ECDSA account); optional CALLWISE_ENS, CALLWISE_API,
// CALLWISE_CONTRACT, CALLWISE_SELLER_FILE (default ~/.callwise/seller-calls.json).
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

dotenv.config({ path: [join(process.cwd(), ".env"), join(dirname(fileURLToPath(import.meta.url)), ".env")], quiet: true });
const { sellCommands, SELL_USAGE } = await import("./src/sell.ts");

const [cmd = "help", ...args] = process.argv.slice(2);
const run = sellCommands[cmd];
if (!run) {
  console.log(SELL_USAGE);
  process.exit(cmd === "help" || cmd === "-h" ? 0 : 1);
}
run(args).catch((e) => {
  console.error(`error: ${(e as Error).message}`);
  process.exit(1);
});
