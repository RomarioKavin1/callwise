// Rewrite the descriptive records (description, agent-context, url) on the root name, market.<root> and the house
// seller names from records.ts. Dry run by default; --write sends one Sepolia tx per changed name with
// SEPOLIA_OWNER_KEY. The root `agent-context` lists every label in the live `callwise.sellers` record (outside
// sellers too) with its live `description`. `callwise.*` records on the root are never touched here.
//   pnpm --filter callwise-ens refresh-context [--write]
import { callwiseRoot, urText, writeTexts } from "./index.ts";
import { txLink } from "./config.ts";
import { env } from "./env.ts";
import { MARKET_LABEL, SELLER_LABELS } from "./config.ts";
import { callwiseUrl, houseSellers, marketRecords, rootAgentContext, sellerPitch } from "./records.ts";

const write = process.argv.includes("--write");
const root = callwiseRoot();

/** Every listed seller with its description: the pitch from records.ts for house sellers, the live record otherwise. */
async function listedSellers() {
  const house = houseSellers();
  const labels = (await urText(root, "callwise.sellers")).split(",").map((s) => s.trim()).filter(Boolean);
  if (!labels.length) return house;
  return Promise.all(labels.map(async (label) => house.find((h) => h.label === label) ?? { label, description: (await urText(`${label}.${root}`, "description")) || "An outside seller." }));
}

const rootWant = { "agent-context": rootAgentContext(root, await listedSellers()), url: callwiseUrl() };
// label "" is the root name itself
const targets: [string, Record<string, string>][] = [["", rootWant], [MARKET_LABEL, marketRecords(root)], ...SELLER_LABELS.map((l) => [l, sellerPitch(l, root)] as [string, Record<string, string>])];
for (const [label, want] of targets) {
  const name = label ? `${label}.${root}` : root;
  const changed: Record<string, string> = {};
  for (const [k, v] of Object.entries(want)) if ((await urText(name, k)) !== v) changed[k] = v;
  const keys = Object.keys(changed);
  console.log(`${name}: ${keys.length ? `changed ${keys.join(", ")}` : "up to date"}`);
  if (process.argv.includes("--show")) for (const k of keys) console.log(`--- ${name} ${k}\n${changed[k]}\n---`);
  if (!keys.length || !write) continue;
  const r = await writeTexts(label, changed, env("SEPOLIA_OWNER_KEY"), root);
  console.log(`  wrote: ${txLink(r.hash)}`);
}
if (!write) console.log("dry run. Pass --write to send. --show prints the new text.");
