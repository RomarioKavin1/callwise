// Rewrite the descriptive records (description, agent-context, url) on market.<root> and the house seller names
// from records.ts. Dry run by default; --write sends one Sepolia tx per name with SEPOLIA_OWNER_KEY.
//   pnpm --filter callwise-ens refresh-context [--write]
import { callwiseRoot, urText, writeTexts } from "./index.ts";
import { txLink } from "./config.ts";
import { env } from "./env.ts";
import { MARKET_LABEL, SELLER_LABELS } from "./config.ts";
import { marketRecords, sellerPitch } from "./records.ts";

const write = process.argv.includes("--write");
const root = callwiseRoot();
const targets: [string, Record<string, string>][] = [[MARKET_LABEL, marketRecords(root)], ...SELLER_LABELS.map((l) => [l, sellerPitch(l, root)] as [string, Record<string, string>])];
for (const [label, want] of targets) {
  const name = `${label}.${root}`;
  const changed: Record<string, string> = {};
  for (const [k, v] of Object.entries(want)) if ((await urText(name, k)) !== v) changed[k] = v;
  const keys = Object.keys(changed);
  console.log(`${name}: ${keys.length ? `changed ${keys.join(", ")}` : "up to date"}`);
  if (!keys.length || !write) continue;
  const r = await writeTexts(label, changed, env("SEPOLIA_OWNER_KEY"), root);
  console.log(`  wrote: ${txLink(r.hash)}`);
}
if (!write) console.log("dry run. Pass --write to send.");
