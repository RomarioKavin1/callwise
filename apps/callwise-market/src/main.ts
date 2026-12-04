// Callwise market agent: API on :8790 + house sellers + the settle loop (every CALLWISE_TICK_S, default 60 s).
import { DATA_DIR, DEMO, HORIZON_S, TICK_S, log, publicX402 } from "./config.ts";
import { CallwiseAgent } from "./agent.ts";
import { startApi } from "./api.ts";
import { Store } from "./store.ts";
import { readCallwise, writeMarketRecords, writeSellerRecords } from "./ens.ts";

// A stray promise rejection (e.g. from inside the RPC client) must not kill the market: every step of the loop
// already catches its own errors and retries next tick, and state is written after each change.
process.on("unhandledRejection", (e) => log(`unhandled rejection (kept running): ${String((e as Error)?.message ?? e).slice(0, 300)}`));

const store = new Store(DATA_DIR);
const agent = new CallwiseAgent(store);
log(`callwise-market ${agent.market.id}${DEMO ? ` DEMO horizon ${HORIZON_S}s` : ""}; contract ${agent.escrow()?.contractId ?? "not deployed yet"}`);
// If the house set changed since lines were booked (CALLWISE_HOUSE_ACCOUNTS edited), publish one correction line.
const note = agent.books.reclassify();
if (note) log(`ledger: ${note.what}`);
const server = startApi(agent);
void publishEndpoints();

/**
 * Publish this market's public buy endpoint to ENS (market + every seller name), so buyers discover it by
 * resolving ENS alone. Writes only when the record differs (the quick-tunnel URL changes on redeploy).
 */
async function publishEndpoints() {
  const x402 = publicX402();
  if (!x402) return log("ens: CALLWISE_PUBLIC_URL unset, endpoints not published");
  try {
    const cw = await readCallwise();
    if (!cw) return log("ens: not configured, endpoints not published");
    if (cw.market?.x402 !== x402) {
      const w = await writeMarketRecords({ "agent-endpoint[x402]": x402, "callwise.payTo": `hedera:testnet:${agent.market.id}` });
      log(`ens: market endpoint -> ${x402} (${w?.hash ?? "skipped"})`);
    }
    for (const s of cw.sellers ?? []) {
      if (s.x402 === x402) continue;
      const w = await writeSellerRecords(s.label, { "agent-endpoint[x402]": x402 });
      log(`ens: ${s.name} endpoint -> ${x402} (${w?.hash ?? "skipped"})`);
    }
  } catch (e) {
    log(`ens: publishing endpoints failed: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`);
  }
}

let stopping = false;
async function loop() {
  while (!stopping) {
    await agent.tick();
    await new Promise((r) => setTimeout(r, TICK_S * 1000));
  }
}
void loop();

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    stopping = true;
    log(`${sig}: stopping`);
    server.close();
    agent.hedera.close();
    setTimeout(() => process.exit(0), 500).unref();
  });
}
