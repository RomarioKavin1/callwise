// Child process for the spend-lock race test: reserve 1 HBAR under the cap and report the outcome.
import { reserveSpend } from "../../src/store.ts";
try {
  reserveSpend(1, `p${process.pid}`, { cap: Number(process.argv[2] ?? 3) });
  console.log("ok");
} catch (e) {
  console.log(/spend cap reached/.test((e as Error).message) ? "capped" : `error ${(e as Error).message}`);
}
