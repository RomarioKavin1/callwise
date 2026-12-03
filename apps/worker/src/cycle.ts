import { makeAgent } from "./agent.js";
import { bandSourceFromArgs } from "./band.js";
import { cooldownFromEnv, drainBrakeQueue, readBrakeQueue, type BrakeClaim } from "./brakes.js";
import { hashscanTopic } from "./config.js";
import { runCycle } from "./runCycle.js";

// Usage: pnpm --filter worker cycle -- [--band 20-40] [--brake g-xxxx ...] [--brake-cooldown 600] [--paused]
//                                      [--text "<tweet>" --source <handle>]
// Band: hearsay.band on $ENS_NAME (via the Universal Resolver) unless --band overrides it.
// Brakes: every --brake label plus the claims queued in apps/worker/.brakes.json.
const argv = process.argv.slice(2).filter((a) => a !== "--");
const argVal = (k: string) => (argv.indexOf(k) >= 0 ? argv[argv.indexOf(k) + 1] : undefined);
const argVals = (k: string) => argv.flatMap((a, i) => (a === k && argv[i + 1] ? [argv[i + 1]] : []));
const text = argVal("--text");
const cooldownArg = argVal("--brake-cooldown");
const queued = readBrakeQueue();
const claims: BrakeClaim[] = [...argVals("--brake").map((label) => ({ label })), ...queued];

const agent = await makeAgent();
const r = await runCycle(agent, {
  band: bandSourceFromArgs(argv),
  brakes: claims,
  brakeCooldownS: cooldownArg !== undefined ? cooldownFromEnv(cooldownArg) : cooldownFromEnv(),
  paused: argv.includes("--paused"),
  ...(text !== undefined ? { text: { text, source: argVal("--source") ?? "cli" } } : {}),
});
drainBrakeQueue(queued.map((c) => c.label));
console.log(`\ntopic ${r.topicId} ${hashscanTopic(r.topicId)}`);
console.log(JSON.stringify({ bandSrc: r.bandSrc, band: r.band, paused: r.paused, brakes: r.brakes, action: r.decision.action, amountHbar: r.decision.amountHbar, swap: r.swap, reader: r.reader, record: { seq: r.record.seq, txId: r.record.txId, bytes: r.record.bytes, exact: r.record.readBackExact } }, null, 2));
agent.client.close();
process.exit(r.record.readBackExact && (!r.swap || r.swap.status === "SUCCESS") ? 0 : 1);
