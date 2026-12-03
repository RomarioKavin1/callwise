import { BaseTransactionTool, handleTransaction, type Context, type RawTransactionResponse } from "@hashgraph/hedera-agent-kit";
import { Client, ContractExecuteTransaction, ContractId, Hbar, HbarUnit } from "@hiero-ledger/sdk";
import { SWAP_TOOL, type SwapParamsNormalised } from "@hearsay/guard";
import { ethers } from "ethers";
import { z } from "zod";
import { TESTNET, idNum, lz } from "./config.js";
import { accountState } from "./hedera.js";
import { testnet } from "./prices.js";

const ROUTER = new ethers.Interface([
  "function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[] amounts)",
]);

const params = z.object({
  amountHbar: z.number().positive().describe("HBAR to sell"),
  minOut: z.string().regex(/^\d+$/).describe("Minimum token-out in base units (slippage guard)"),
  tokenOut: z.string().optional().describe("Hedera token id to receive (default: USDC 0.0.5449)"),
  recipient: z.string().optional().describe("EVM address to receive; default is the agent's own alias"),
  routerId: z.string().optional().describe("Router contract id; default is SaucerSwap V1 0.0.19264"),
  deadlineSeconds: z.number().int().positive().optional(),
});
type Params = z.infer<typeof params>;

/**
 * Sells HBAR for a token on SaucerSwap V1 (testnet). Policies see the normalised params
 * (router, amount, recipient, path) before anything is built or signed.
 */
export class SaucerSwapSwapTool extends BaseTransactionTool {
  method = SWAP_TOOL;
  name = "SaucerSwap: swap HBAR for token";
  description = "Swap an exact amount of HBAR for a token through the SaucerSwap V1 router, receiving to the agent's own account.";
  parameters = params;

  /** Counters that prove whether a blocked call ever reached the build or the network. */
  built = 0;
  submitted = 0;
  lastPreflight: { ok: boolean; detail: string } | null = null;

  async normalizeParams(p: Params, context: Context, _client: Client): Promise<SwapParamsNormalised> {
    const parsed = params.parse(p);
    const tokenOut = parsed.tokenOut ?? TESTNET.usdc;
    let recipient = parsed.recipient;
    if (!recipient) {
      if (!context.accountId) throw new Error("context.accountId is required to resolve the recipient alias");
      recipient = (await accountState(context.accountId)).evmAlias;
    }
    const tinybar = BigInt(Math.round(parsed.amountHbar * 1e8));
    return {
      routerId: parsed.routerId ?? TESTNET.router,
      amountHbar: parsed.amountHbar,
      amountTinybar: tinybar,
      recipientEvm: recipient.toLowerCase(),
      path: [lz(idNum(TESTNET.whbarToken)), lz(idNum(tokenOut))],
      minOut: BigInt(parsed.minOut),
      deadline: Math.floor(Date.now() / 1000) + (parsed.deadlineSeconds ?? 300),
      gas: TESTNET.gas,
    };
  }

  async coreAction(n: SwapParamsNormalised, _context: Context, _client: Client) {
    const data = ROUTER.encodeFunctionData("swapExactETHForTokens", [n.minOut, n.path, n.recipientEvm, n.deadline]);
    // Free pre-flight: eth_call with value in weibars (tinybar * 1e10). A revert stops here.
    try {
      await testnet.call({ from: n.recipientEvm, to: lz(idNum(n.routerId)), data, value: n.amountTinybar * 10_000_000_000n });
      this.lastPreflight = { ok: true, detail: "eth_call ok" };
    } catch (e) {
      const detail = (e as { shortMessage?: string }).shortMessage ?? String(e);
      this.lastPreflight = { ok: false, detail };
      throw new Error(`pre-flight eth_call reverted, not submitting: ${detail}`);
    }
    this.built++;
    return new ContractExecuteTransaction()
      .setContractId(ContractId.fromString(n.routerId))
      .setGas(n.gas)
      .setPayableAmount(Hbar.from(n.amountTinybar.toString(), HbarUnit.Tinybar))
      .setFunctionParameters(ethers.getBytes(data));
  }

  override async secondaryAction(tx: ContractExecuteTransaction, client: Client, context: Context) {
    this.submitted++;
    return handleTransaction(tx, client, context, (r: RawTransactionResponse) => `Swap ${r.status}: ${r.transactionId}`);
  }
}
