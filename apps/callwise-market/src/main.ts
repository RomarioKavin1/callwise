// Callwise market agent: API on :8790 + house sellers + the settle loop (every CALLWISE_TICK_S, default 60 s).
import { DATA_DIR, DEMO, HORIZON_S, TICK_S, log } from "./config.ts";
import { CallwiseAgent } from "./agent.ts";
import { startApi } from "./api.ts";
import { Store } from "./store.ts";

const store = new Store(DATA_DIR);
const agent = new CallwiseAgent(store);
log(`callwise-market ${agent.market.id}${DEMO ? ` DEMO horizon ${HORIZON_S}s` : ""}; contract ${agent.escrow()?.contractId ?? "not deployed yet"}`);
const server = startApi(agent);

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
