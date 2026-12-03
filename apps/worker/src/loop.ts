import { existsSync, readFileSync } from "node:fs";
import { makeAgent } from "./agent.js";
import { bandSourceFromArgs } from "./band.js";
import { BRAKES_PATH, cooldownFromEnv, drainBrakeQueue, readBrakeQueue } from "./brakes.js";
import { runCycle } from "./runCycle.js";
import { startApi } from "./api.js";

// Long-running worker: one cycle every $HEARSAY_INTERVAL_S (default 300 s). A brake claim landing in
// .brakes.json triggers a cycle within ~$HEARSAY_BRAKE_POLL_S (default 5 s), so a pause takes effect
// promptly instead of waiting for the next scheduled cycle. Errors are logged and the loop carries on;
// a failed cycle never trades (runCycle holds on any failed input).
const INTERVAL_S = Number(process.env.HEARSAY_INTERVAL_S || 300);
const POLL_S = Number(process.env.HEARSAY_BRAKE_POLL_S || 5);
const ts = () => new Date().toISOString();

const agent = await makeAgent();
const api = process.env.HEARSAY_API === "0" ? null : startApi();
let running = false;
let stopping = false;
let nextAt = 0;

async function cycle(why: string) {
  if (running) return;
  running = true;
  try {
    const queued = readBrakeQueue();
    console.log(`${ts()} cycle (${why}), ${queued.length} brake claim(s) queued`);
    const r = await runCycle(agent, { band: bandSourceFromArgs([]), brakes: queued, brakeCooldownS: cooldownFromEnv() });
    drainBrakeQueue(queued.map((c) => c.label));
    console.log(
      `${ts()} done: band ${r.band ? `${r.band.lo}-${r.band.hi}` : "n/a"} (${r.bandSrc}) paused=${r.paused} ` +
        `action=${r.decision.action} ${r.decision.amountHbar || ""} swap=${r.swap?.status ?? "-"} hcs#${r.record.seq} ${r.record.txId}`,
    );
  } catch (e) {
    console.error(`${ts()} cycle failed: ${e instanceof Error ? e.message : e}`);
  } finally {
    running = false;
    nextAt = Date.now() + INTERVAL_S * 1000;
  }
}

function queueNonEmpty(): boolean {
  try {
    return existsSync(BRAKES_PATH) && JSON.parse(readFileSync(BRAKES_PATH, "utf8") || "[]").length > 0;
  } catch {
    return false;
  }
}

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    stopping = true;
    console.log(`${ts()} ${sig}: stopping after the current cycle`);
    api?.close();
    const wait = () => (running ? setTimeout(wait, 500) : (agent.client.close(), process.exit(0)));
    wait();
  });
}

console.log(`${ts()} hearsay worker: every ${INTERVAL_S}s, brake poll ${POLL_S}s`);
await cycle("start");
while (!stopping) {
  await new Promise((r) => setTimeout(r, POLL_S * 1000));
  if (stopping) break;
  if (queueNonEmpty()) await cycle("brake claim");
  else if (Date.now() >= nextAt) await cycle("scheduled");
}
