import { SWAP_TOOL } from "@hearsay/guard";
import { makeAgent, type RunResult } from "./agent.js";
import { StaticBandSource } from "./band.js";
import { hashscanTopic } from "./config.js";
import { runCycle } from "./runCycle.js";

/**
 * Gate 1 on Hedera testnet:
 *  (a) one real SaucerSwap swap through the kit tool under the policy
 *  (b) one refused swap (over the cap) with nothing built or submitted
 *  (c) one refused transfer_hbar_tool
 *  (d) one HCS decision record read back from the mirror node
 */
const agent = await makeAgent();
const results: { item: string; pass: boolean; detail: string }[] = [];
const check = (item: string, pass: boolean, detail: string) => {
  results.push({ item, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${item}: ${detail}`);
};
const blocked = (r: RunResult) => r.raw?.status === "ERROR" && /blocked by policy/.test(String(r.raw?.error)) && !r.raw?.transactionId;

console.log(`account ${agent.accountId}, alias ${agent.selfEvm}\n`);

// (b) over the cap: blocked after normalisation, before the transaction is built.
{
  const before = { built: agent.swapTool.built, submitted: agent.swapTool.submitted };
  const r = await agent.run(SWAP_TOOL, { amountHbar: 6, minOut: "1" });
  const untouched = agent.swapTool.built === before.built && agent.swapTool.submitted === before.submitted;
  check("(b) swap 6 HBAR > cap 5 refused", blocked(r) && untouched, `${r.raw?.error} | built=${agent.swapTool.built} submitted=${agent.swapTool.submitted}`);
}
// Extra refusals of the same policy (not required by the gate, cheap: nothing is submitted).
{
  const r1 = await agent.run(SWAP_TOOL, { amountHbar: 1, minOut: "1", recipient: "0x000000000000000000000000000000000000dead" });
  check("(b+) swap to a foreign recipient refused", blocked(r1), String(agent.routerCap.lastReason));
  const r2 = await agent.run(SWAP_TOOL, { amountHbar: 1, minOut: "1", routerId: "0.0.12345" });
  check("(b+) swap via another router refused", blocked(r2), String(agent.routerCap.lastReason));
  const r3 = await agent.run(SWAP_TOOL, { amountHbar: 1, minOut: "1", tokenOut: "0.0.429274" });
  check("(b+) swap into an unlisted token refused", blocked(r3), String(agent.routerCap.lastReason));
  check("(b+) nothing built or submitted by refused calls", agent.swapTool.built === 0 && agent.swapTool.submitted === 0, `built=${agent.swapTool.built} submitted=${agent.swapTool.submitted}`);
}

// (c) core transfer tool refused by RejectToolPolicy before execution.
{
  const r = await agent.run("transfer_hbar_tool", { transfers: [{ accountId: "0.0.98", amount: 1 }] });
  check("(c) transfer_hbar_tool refused", blocked(r), String(r.raw?.error));
}

// (a) + (d): a real 1 HBAR swap through the kit tool, then the decision record on HCS.
{
  const r = await runCycle(agent, {
    band: new StaticBandSource("20-40", "gate1"),
    overrideDecision: (d) => ({ ...d, action: "sell_hbar", amountHbar: 1, reason: `gate1 fixed 1 HBAR swap; decider: ${d.action} ${d.amountHbar}` }),
  });
  check("(a) SaucerSwap swap via kit tool under policy", r.swap?.status === "SUCCESS" && agent.swapTool.submitted === 1, `${r.swap?.txId} ${r.swap?.link ?? ""} +${r.swap?.usdcOut ?? "?"} USDC`);
  check("(d) HCS decision record read back from mirror", r.record.readBackExact, `topic ${r.topicId} seq ${r.record.seq} ${r.record.bytes} B ${r.record.link}`);
  console.log(`\ntopic ${r.topicId} ${hashscanTopic(r.topicId)}`);
  console.log(`record: ${r.record.json}`);
}

const ok = results.every((x) => x.pass);
console.log(`\nGATE 1 ${ok ? "PASSED" : "FAILED"} (${results.filter((x) => x.pass).length}/${results.length})`);
agent.client.close();
process.exit(ok ? 0 : 1);
