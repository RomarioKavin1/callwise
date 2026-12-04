// Point ENS at the current CallEscrow: sets `callwise.contract` on the root to `hedera:testnet:<contractId>` from
// packages/callwise-contracts/deployments/testnet.json, and keeps the contract it replaces in
// `callwise.contract.previous` so history links still resolve. Run at the v2 cut-over, by the root owner.
//
//   pnpm --filter callwise-ens set-contract                 dry run: prints the live record and what would change
//   pnpm --filter callwise-ens set-contract --write         writes with SEPOLIA_OWNER_KEY (one Sepolia tx)
//   pnpm --filter callwise-ens set-contract --write --context   also rewrites the root `agent-context` (v2 wording)
//
// Buyers (the kit, the house buyer, the web page) read `callwise.contract` to find the escrow, so write this
// right after the market is restarted on v2, not before: until then the market still sells v1 calls.
import { callwiseRoot, urText, writeTexts } from "./index.ts";
import { txLink } from "./config.ts";
import { env } from "./env.ts";
import { contractRecord, houseSellers, rootAgentContext } from "./records.ts";

const args = process.argv.slice(2);
const write = args.includes("--write");
const context = args.includes("--context");
const root = callwiseRoot(args.find((a) => !a.startsWith("--")));

const want = contractRecord();
if (!/^hedera:testnet:0\.0\.\d+$/.test(want)) throw new Error(`deployments/testnet.json has no contract id (got "${want}")`);
const [live, previous, liveContext] = await Promise.all([urText(root, "callwise.contract"), urText(root, "callwise.contract.previous"), urText(root, "agent-context")]);

const record: Record<string, string> = {};
if (live !== want) {
  record["callwise.contract"] = want;
  // Remember what is being replaced (comma-separated, oldest first), once.
  if (live && !previous.split(",").includes(live)) record["callwise.contract.previous"] = [previous, live].filter(Boolean).join(",");
}
// The seller list in the context follows the live `callwise.sellers` record (outside sellers included).
const listed = (await urText(root, "callwise.sellers")).split(",").map((s) => s.trim()).filter(Boolean);
const sellers = listed.length ? await Promise.all(listed.map(async (label) => houseSellers().find((h) => h.label === label) ?? { label, description: (await urText(`${label}.${root}`, "description")) || "An outside seller." })) : houseSellers();
const wantContext = rootAgentContext(root, sellers);
if (context && liveContext !== wantContext) record["agent-context"] = wantContext;

console.log(`root                        ${root}`);
console.log(`callwise.contract           ${live || "(unset)"}${live === want ? "  (already current)" : `  ->  ${want}`}`);
console.log(`callwise.contract.previous  ${previous || "(unset)"}${record["callwise.contract.previous"] ? `  ->  ${record["callwise.contract.previous"]}` : ""}`);
if (context) console.log(`agent-context               ${record["agent-context"] ? "will be rewritten" : "already current"}`);

if (!Object.keys(record).length) {
  console.log("nothing to write");
} else if (!write) {
  console.log(`dry run: would write ${Object.keys(record).join(", ")}. Pass --write to send the tx.`);
} else {
  const w = await writeTexts("", record, env("SEPOLIA_OWNER_KEY"), root);
  console.log(`wrote ${w.keys.join(", ")} on ${w.name}: ${txLink(w.hash)}`);
  console.log(`callwise.contract is now    ${await urText(root, "callwise.contract")}`);
}
