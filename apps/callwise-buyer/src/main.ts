// House buyer loop. `--once` runs one cycle; `--dry-run` decides without paying, swapping or posting to HCS;
// `--no-trade` buys without swapping.
import { CFG, log } from "./config.ts";
import { runCycle } from "./cycle.ts";

const dryRun = process.argv.includes("--dry-run") || process.env.CALLWISE_BUYER_DRY_RUN === "1";
const once = process.argv.includes("--once");
const trade = !process.argv.includes("--no-trade");

async function tick() {
  try {
    await runCycle({ dryRun, trade });
  } catch (e) {
    log(`cycle failed: ${(e as Error).message.slice(0, 300)}`);
    if (once) process.exitCode = 1;
  }
}

log(`callwise-buyer ${dryRun ? "(dry run) " : ""}every ${CFG.everyMin} min; tradeEdge ${CFG.tradeEdge} HBAR; swap ${CFG.swapHbar} HBAR (cap ${CFG.swapCapHbar}); budget ${CFG.budgetHbar} HBAR`);
await tick();
if (!once) setInterval(tick, CFG.everyMin * 60_000);
