import { AgentMode, HederaAgentAPI, type Context } from "@hashgraph/hedera-agent-kit";
import { coreAccountPlugin, coreTokenPlugin, coreEVMPlugin } from "@hashgraph/hedera-agent-kit/plugins";
import { RouterCapPolicy, buildRejectPolicy } from "@hearsay/guard";
import { CAP_HBAR, TESTNET, idNum, lz } from "./config.js";
import { accountState, makeClient } from "./hedera.js";
import { SaucerSwapSwapTool } from "./swapTool.js";

export type Agent = Awaited<ReturnType<typeof makeAgent>>;

export type RunResult = { raw: any; humanMessage: string };

/** Kit client on testnet: our swap tool plus the core transfer tools, all under the Hearsay policies. */
export async function makeAgent() {
  const { client, key, accountId } = makeClient();
  const selfEvm = (await accountState(accountId)).evmAlias;
  const routerCap = new RouterCapPolicy({
    routerId: TESTNET.router,
    capHbar: CAP_HBAR,
    selfEvm,
    allowedTokenOutEvm: lz(idNum(TESTNET.usdc)),
  });
  const reject = buildRejectPolicy();
  const context: Context = { accountId, mode: AgentMode.AUTONOMOUS, hooks: [reject, routerCap] };
  const swapTool = new SaucerSwapSwapTool();
  const tools = [
    swapTool,
    ...coreAccountPlugin.tools(context),
    ...coreTokenPlugin.tools(context),
    ...coreEVMPlugin.tools(context),
  ];
  const api = new HederaAgentAPI(client, context, tools);
  /** `api.run` returns a JSON string and never throws for tool failures: parse and check raw.status. */
  const run = async (method: string, args: unknown): Promise<RunResult> => JSON.parse(await api.run(method, args));
  return { api, run, client, key, accountId, selfEvm, swapTool, routerCap, reject };
}
