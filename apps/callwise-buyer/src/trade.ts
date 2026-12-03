// Act on a bought call through Hedera Agent Kit: one SaucerSwap swap in the called direction, sized by implied
// confidence and capped, with the SwapCap and RejectTool policies as hooks.
import { AgentMode, HederaAgentAPI, type Context } from "@hashgraph/hedera-agent-kit";
import { Client, PrivateKey } from "@hiero-ledger/sdk";
import { CFG, TESTNET, lz, type Account } from "./config.ts";
import { SWAP_TOOL, SwapCapPolicy, rejectPolicy, type SwapNormalised, type SwapSide } from "./policy.ts";
import { CallwiseSwapTool } from "./swapTool.ts";

/** Size of the trade: cap * implied confidence, rounded down to 0.01 HBAR, never above the cap. */
export function swapSize(confidence: number, capHbar = CFG.swapCapHbar): number {
  const c = Math.min(1, Math.max(0, Number.isFinite(confidence) ? confidence : 0));
  return Math.min(capHbar, Math.floor(capHbar * c * 100) / 100);
}

export const sideFor = (up: boolean): SwapSide => (up ? "buy_hbar" : "sell_hbar");

export function makeTrader(acct: Account) {
  const client = Client.forTestnet().setOperator(acct.id, PrivateKey.fromStringECDSA(acct.key));
  const policy = new SwapCapPolicy({ routerId: TESTNET.router, capHbar: CFG.swapCapHbar, selfEvm: acct.evm, whbarEvm: lz(TESTNET.whbar), usdcEvm: lz(TESTNET.usdc) });
  const reject = rejectPolicy();
  const context: Context = { accountId: acct.id, mode: AgentMode.AUTONOMOUS, hooks: [reject, policy] };
  const tool = new CallwiseSwapTool(acct.evm);
  const api = new HederaAgentAPI(client, context, [tool]);
  async function run(method: string, args: unknown): Promise<{ raw: any; humanMessage: string }> {
    return JSON.parse(await api.run(method, args));
  }
  async function swap(up: boolean, confidence: number) {
    const amountHbar = swapSize(confidence);
    const side = sideFor(up);
    if (amountHbar <= 0) return { side, amountHbar, status: "SKIPPED", reason: "zero size" };
    tool.last = null;
    const r = await run(SWAP_TOOL, { side, amountHbar, slippageBps: CFG.slippageBps });
    const raw = r.raw ?? {};
    const ok = raw.status === "SUCCESS";
    return {
      side,
      amountHbar: (tool.last as SwapNormalised | null)?.amountHbar !== undefined ? Math.round((tool.last as unknown as SwapNormalised).amountHbar * 1e4) / 1e4 : amountHbar,
      status: ok ? "SUCCESS" : "FAILED",
      tx: raw.transactionId ?? null,
      approveTx: tool.approveTx,
      reason: ok ? undefined : policy.lastReason ?? raw.error ?? r.humanMessage,
    };
  }
  return { api, run, swap, policy, reject, tool, close: () => client.close() };
}
