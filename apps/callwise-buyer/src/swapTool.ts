// SaucerSwap V1 swap tool for Hedera Agent Kit, both directions:
//   sell_hbar  (call says DOWN): swapExactETHForTokens  HBAR -> USDC
//   buy_hbar   (call says UP):   swapExactTokensForETH  USDC -> HBAR (needs USDC inventory; approves the router for exactly amountIn)
// Policies see the normalised params (router, side, size in HBAR, path, recipient, minOut) before anything is built.
import { BaseTransactionTool, handleTransaction, type Context, type RawTransactionResponse } from "@hashgraph/hedera-agent-kit";
import { AccountAllowanceApproveTransaction, AccountId, Client, ContractExecuteTransaction, ContractId, Hbar, HbarUnit, TokenAssociateTransaction, TokenId } from "@hiero-ledger/sdk";
import { Contract, Interface, JsonRpcProvider, getBytes } from "ethers";
import { z } from "zod";
import { TESTNET, lz } from "./config.ts";
import { SWAP_TOOL, type SwapNormalised } from "./policy.ts";

const ROUTER = new Interface([
  "function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[] amounts)",
  "function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)",
  "function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)",
]);
const ERC20 = ["function balanceOf(address) view returns (uint256)", "function allowance(address owner, address spender) view returns (uint256)"];

export const provider = new JsonRpcProvider(TESTNET.rpc, 296, { staticNetwork: true });
const router = () => new Contract(lz(TESTNET.router), ROUTER, provider);
const usdcToken = () => new Contract(lz(TESTNET.usdc), ERC20, provider);

export async function amountsOut(amountIn: bigint, path: string[]): Promise<bigint> {
  const a = (await router().getAmountsOut(amountIn, path)) as bigint[];
  return a[a.length - 1];
}
/** Whether the account is associated with testnet USDC (mirror node). */
export async function isAssociated(accountId: string): Promise<boolean> {
  const r = await fetch(`${TESTNET.mirror}/accounts/${accountId}/tokens?token.id=${TESTNET.usdc}`);
  if (!r.ok) return false;
  const j = (await r.json()) as { tokens?: unknown[] };
  return (j.tokens?.length ?? 0) > 0;
}
export const usdcBalance = (evm: string): Promise<bigint> => usdcToken().balanceOf(evm) as Promise<bigint>;

const params = z.object({
  side: z.enum(["sell_hbar", "buy_hbar"]).describe("sell_hbar when the call is DOWN, buy_hbar when it is UP"),
  amountHbar: z.number().positive().describe("Trade size in HBAR"),
  slippageBps: z.number().int().min(1).max(3000).optional(),
});
type Params = z.infer<typeof params>;

export class CallwiseSwapTool extends BaseTransactionTool {
  method = SWAP_TOOL;
  name = "Callwise: SaucerSwap HBAR<->USDC";
  description = "Trade a bought Callwise call: sell HBAR for USDC on a DOWN call, buy HBAR with USDC on an UP call, through SaucerSwap V1, to the agent's own account.";
  parameters = params;
  built = 0;
  submitted = 0;
  approveTx: string | null = null;
  associateTx: string | null = null;
  /** The last normalised trade (actual size, after inventory limits). */
  last: SwapNormalised | null = null;

  constructor(private readonly selfEvm: string) {
    super();
  }

  async normalizeParams(p: Params, _context: Context, _client: Client): Promise<SwapNormalised> {
    const x = params.parse(p);
    const slip = BigInt(x.slippageBps ?? 500);
    const W = lz(TESTNET.whbar), U = lz(TESTNET.usdc);
    const deadline = Math.floor(Date.now() / 1000) + 300;
    const base = { routerId: TESTNET.router, recipientEvm: this.selfEvm.toLowerCase(), deadline, gas: x.side === "buy_hbar" ? TESTNET.gasBuyHbar : TESTNET.gas };
    if (x.side === "sell_hbar") {
      const amountIn = BigInt(Math.round(x.amountHbar * 1e8));
      const out = await amountsOut(amountIn, [W, U]);
      return { ...base, side: "sell_hbar", amountIn, amountHbar: x.amountHbar, path: [W, U], minOut: (out * (10_000n - slip)) / 10_000n };
    }
    // buy_hbar: spend the USDC worth `amountHbar` (or what we hold, if less).
    const want = await amountsOut(BigInt(Math.round(x.amountHbar * 1e8)), [W, U]);
    const bal = await usdcBalance(this.selfEvm);
    const amountIn = want < bal ? want : bal;
    if (amountIn <= 0n || amountIn * 10n < want) throw new Error(`USDC inventory too small to buy HBAR (${bal} of ${want} base units)`);
    const hbarOut = await amountsOut(amountIn, [U, W]);
    return { ...base, side: "buy_hbar", amountIn, amountHbar: Number(hbarOut) / 1e8, path: [U, W], minOut: (hbarOut * (10_000n - slip)) / 10_000n };
  }

  async coreAction(n: SwapNormalised, _context: Context, _client: Client) {
    this.last = n;
    const data =
      n.side === "sell_hbar"
        ? ROUTER.encodeFunctionData("swapExactETHForTokens", [n.minOut, n.path, n.recipientEvm, n.deadline])
        : ROUTER.encodeFunctionData("swapExactTokensForETH", [n.amountIn, n.minOut, n.path, n.recipientEvm, n.deadline]);
    this.built++;
    const tx = new ContractExecuteTransaction().setContractId(ContractId.fromString(n.routerId)).setGas(n.gas).setFunctionParameters(getBytes(data));
    if (n.side === "sell_hbar") tx.setPayableAmount(Hbar.from(n.amountIn.toString(), HbarUnit.Tinybar));
    return Object.assign(tx, { _cw: { n, data } });
  }

  override async secondaryAction(tx: ContractExecuteTransaction & { _cw?: { n: SwapNormalised; data: string } }, client: Client, context: Context) {
    const { n, data } = tx._cw!;
    if (n.side === "sell_hbar" && !(await isAssociated(context.accountId!))) {
      // A contract-sent HTS transfer does not use auto-association slots: associate USDC once (not a transfer).
      const r = await new TokenAssociateTransaction().setAccountId(context.accountId!).setTokenIds([TokenId.fromString(TESTNET.usdc)]).execute(client);
      await r.getReceipt(client);
      this.associateTx = r.transactionId.toString();
    }
    if (n.side === "buy_hbar") {
      // The router pulls USDC with an HTS allowance: approve exactly amountIn to the router (already policy-checked).
      const have = (await usdcToken().allowance(n.recipientEvm, lz(n.routerId))) as bigint;
      if (have < n.amountIn) {
        const owner = AccountId.fromString(context.accountId!);
        const r = await new AccountAllowanceApproveTransaction()
          .approveTokenAllowance(TokenId.fromString(TESTNET.usdc), owner, AccountId.fromString(n.routerId), Number(n.amountIn))
          .execute(client);
        await r.getReceipt(client);
        this.approveTx = r.transactionId.toString();
      }
    }
    // Free pre-flight: eth_call (value in weibar). A revert stops here, before anything is paid for.
    try {
      await provider.call({ from: n.recipientEvm, to: lz(n.routerId), data, value: n.side === "sell_hbar" ? n.amountIn * 10_000_000_000n : 0n });
    } catch (e) {
      throw new Error(`pre-flight eth_call reverted, not submitting: ${(e as { shortMessage?: string }).shortMessage ?? String(e)}`);
    }
    this.submitted++;
    return handleTransaction(tx, client, context, (r: RawTransactionResponse) => `Swap ${r.status}: ${r.transactionId}`);
  }
}
