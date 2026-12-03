// Live check of the trade leg on testnet without the market: a blocked oversize swap (nothing signed),
// then sell_hbar (DOWN) and buy_hbar (UP) through Agent Kit with the SwapCap + RejectTool policies.
//   tsx scripts/swap-smoke.ts [hbar=0.5]
import { buyerAccount, lz, TESTNET } from "../src/config.ts";
import { SWAP_TOOL } from "../src/policy.ts";
import { makeTrader } from "../src/trade.ts";
import { usdcBalance } from "../src/swapTool.ts";

const amt = Number(process.argv[2] ?? 0.5);
const acct = buyerAccount();
const t = makeTrader(acct);
const show = (label: string, r: { raw: any; humanMessage: string }) =>
  console.log(label, JSON.stringify({ status: r.raw?.status, tx: r.raw?.transactionId, msg: r.humanMessage?.slice(0, 160), policy: t.policy.lastReason }));

try {
  show("oversize (3 HBAR):", await t.run(SWAP_TOOL, { side: "sell_hbar", amountHbar: 3 }));
  console.log("  built:", t.tool.built, "submitted:", t.tool.submitted);
  show("transfer_hbar_tool:", await t.run("transfer_hbar_tool", { transfers: [{ accountId: "0.0.2", amount: 1 }] }).catch((e) => ({ raw: { status: "THROWN" }, humanMessage: String(e.message) })));
  console.log("USDC before:", String(await usdcBalance(acct.evm)));
  show(`sell_hbar ${amt}:`, await t.run(SWAP_TOOL, { side: "sell_hbar", amountHbar: amt }));
  console.log("  associate tx:", t.tool.associateTx);
  await new Promise((r) => setTimeout(r, 6000));
  console.log("USDC after sell:", String(await usdcBalance(acct.evm)));
  show(`buy_hbar ${amt}:`, await t.run(SWAP_TOOL, { side: "buy_hbar", amountHbar: amt }));
  console.log("  approve tx:", t.tool.approveTx);
  await new Promise((r) => setTimeout(r, 6000));
  console.log("USDC after buy:", String(await usdcBalance(acct.evm)), "router", lz(TESTNET.router));
} finally {
  t.close();
}
