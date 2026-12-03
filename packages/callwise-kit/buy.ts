// Callwise buyer kit CLI.
//   npx tsx buy.ts list              sellers, their on-chain record and implied confidence
//   npx tsx buy.ts quote [id|best]   EV of the open calls (no payment)
//   npx tsx buy.ts buy <id|best>     pay 1 HBAR over x402, print the call and HashScan links
// Env: HEDERA_ACCOUNT_ID, HEDERA_PRIVATE_KEY (a testnet ECDSA account); optional CALLWISE_ENS, CALLWISE_API, CALLWISE_TRADE_EDGE.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

dotenv.config({ path: [join(process.cwd(), ".env"), join(dirname(fileURLToPath(import.meta.url)), ".env")], quiet: true });
const { buyCall, credsFromEnv, defaultTradeEdge, discover, listSellers, paymentLink, quote, breakEvenP, readEns } = await import("./src/index.ts");

const [cmd = "help", arg = "best"] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const asJson = process.argv.includes("--json");
const out = (o: unknown) => console.log(JSON.stringify(o, null, 2));
const pct = (x: number | null) => (x === null ? "  -  " : `${(x * 100).toFixed(1)}%`.padStart(6));
const rel = (s: number) => (s >= 60 ? `${Math.round(s / 60)} min` : `${s} s`);

async function main() {
  if (cmd === "help" || cmd === "-h") {
    console.log("usage: npx tsx buy.ts list | quote [callId|best] | buy <callId|best>   [--json]");
    return;
  }
  let m: Awaited<ReturnType<typeof discover>>;
  try {
    m = await discover();
  } catch (e) {
    if (cmd !== "list") throw e;
    // `list` still works from ENS alone while the market endpoint is not published.
    m = { api: "", source: "ens", ens: await readEns() };
    console.error(`note: ${(e as Error).message}`);
  }
  const via = m.source === "ens" ? `ENS ${m.ens!.name}` : `CALLWISE_API${m.ensError ? ` (ENS: ${m.ensError})` : m.ens ? ` (ENS ${m.ens.root} has no endpoint yet)` : ""}`;

  if (cmd === "list") {
    const sellers = await listSellers(m);
    if (asJson) return out({ market: m.api, via, sellers });
    console.log(`market ${m.api || "(no endpoint yet)"}  (via ${via})\n`);
    console.log("seller  ENS name                          record (hit/miss)  hit rate  wilson  p(post)  implied conf  source");
    for (const s of sellers) {
      console.log(
        `${s.label.padEnd(7)} ${(s.ens ?? "-").padEnd(33)} ${`${s.hits}/${s.misses}`.padStart(10)}       ${pct(s.settled ? s.hitRate : null)}   ${pct(s.wilson)}  ${pct(s.p)}   ${pct(s.confidence)}       ${s.source}`,
      );
    }
    console.log(`\np(post) = Beta(1,1) posterior (hits+1)/(n+2). Implied confidence = bond / (bond + cover).`);
    return;
  }

  if (cmd === "quote" || cmd === "buy") {
    const tradeEdge = defaultTradeEdge();
    const { quote: q, ranked } = await quote(m, arg, tradeEdge);
    if (cmd === "quote") {
      if (asJson) return out({ market: m.api, via, tradeEdge, breakEvenP: breakEvenP(tradeEdge), chosen: q, ranked });
      console.log(`market ${m.api} (via ${via}); tradeEdge ${tradeEdge} HBAR, break-even p ${breakEvenP(tradeEdge).toFixed(3)}\n`);
      if (!ranked.length) console.log("no open calls with a free slot right now (calls are posted hourly; the buy window is the first 15 min)");
      for (const r of ranked) console.log(`#${r.callId.padEnd(4)} ${r.seller.padEnd(7)} p ${r.p.toFixed(3)}  EV ${r.ev >= 0 ? "+" : ""}${r.ev.toFixed(3)} HBAR  conf ${pct(r.confidence)}  slots ${r.slotsLeft}  window ${rel(r.buyWindowS)}`);
      return;
    }
    if (!q) throw new Error(arg === "best" ? "no open call with a free slot right now; try again after the next post (hourly)" : `call ${arg} is not open or has no free slot`);
    const creds = credsFromEnv();
    if (!asJson) console.log(`buying call #${q.callId} from ${q.seller} (p ${q.p}, EV ${q.ev} HBAR at tradeEdge ${tradeEdge}) as ${creds.accountId}...`);
    const r = await buyCall(m, q.callId, creds, asJson ? () => {} : (s) => console.log(s));
    const link = await paymentLink(r.paymentTx, 60_000);
    if (asJson) return out({ ...r, quote: q, paymentLink: link });
    console.log(`
CALL #${r.callId}  ${r.direction.toUpperCase()}  (HBAR/USD vs ${r.startPriceUsd ?? "?"} USD)${r.demo ? "  [demo horizon]" : ""}
  seller    ${r.seller}
  expiry    ${r.expiryIso} (in ${rel(r.expiry - Math.floor(Date.now() / 1000))})
  payment   ${r.paymentTx}
            ${link ?? r.links.payment}
  cover tx  ${r.coverTx ?? "-"}
            ${r.links.cover ?? "-"}
  contract  ${r.links.contract ?? "-"}
  you       ${r.links.account}
${r.terms ?? ""}`);
    return;
  }
  throw new Error(`unknown command ${cmd}`);
}

main().catch((e) => {
  console.error(`error: ${(e as Error).message}`);
  process.exit(1);
});
