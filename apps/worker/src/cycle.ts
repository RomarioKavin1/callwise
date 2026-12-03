import { makeAgent } from "./agent.js";
import { bandSourceFromArgs } from "./band.js";
import { hashscanTopic } from "./config.js";
import { runCycle } from "./runCycle.js";

// Usage: pnpm --filter worker cycle -- --band 20-40 [--paused] [--text "<tweet>" --source <handle>]
const argv = process.argv.slice(2).filter((a) => a !== "--");
const argVal = (k: string) => (argv.indexOf(k) >= 0 ? argv[argv.indexOf(k) + 1] : undefined);
const text = argVal("--text");
const agent = await makeAgent();
const r = await runCycle(agent, {
  band: bandSourceFromArgs(argv),
  paused: argv.includes("--paused"),
  ...(text !== undefined ? { text: { text, source: argVal("--source") ?? "cli" } } : {}),
});
console.log(`\ntopic ${r.topicId} ${hashscanTopic(r.topicId)}`);
console.log(JSON.stringify({ action: r.decision.action, amountHbar: r.decision.amountHbar, swap: r.swap, reader: r.reader, record: { seq: r.record.seq, txId: r.record.txId, bytes: r.record.bytes, exact: r.record.readBackExact } }, null, 2));
agent.client.close();
process.exit(r.record.readBackExact && (!r.swap || r.swap.status === "SUCCESS") ? 0 : 1);
