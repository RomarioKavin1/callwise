// Swap policy for the house buyer, enforced by Hedera Agent Kit after params are normalised and before
// anything is built or signed: SaucerSwap router only, HBAR<->USDC only, size <= cap, to self, with a
// slippage guard and a short deadline. Plus a RejectToolPolicy on every transfer/approve/airdrop tool.
import { AbstractPolicy, type PostParamsNormalizationParams } from "@hashgraph/hedera-agent-kit";
import { RejectToolPolicy } from "@hashgraph/hedera-agent-kit/policies";

export const SWAP_TOOL = "callwise_saucerswap_swap_tool";

export type SwapSide = "sell_hbar" | "buy_hbar";

export type SwapNormalised = {
  side: SwapSide;
  routerId: string;
  /** Input amount in base units (tinybar when selling HBAR, USDC 6 dp when buying HBAR). */
  amountIn: bigint;
  /** The trade's size in HBAR (input HBAR, or quoted HBAR out). This is what the cap applies to. */
  amountHbar: number;
  path: string[];
  recipientEvm: string;
  minOut: bigint;
  deadline: number;
  gas: number;
};

export type SwapCapConfig = {
  routerId: string;
  capHbar: number;
  selfEvm: string;
  whbarEvm: string;
  usdcEvm: string;
  maxDeadlineS?: number;
  now?: () => number;
};

const eq = (a: unknown, b: string) => typeof a === "string" && a.trim().toLowerCase() === b.toLowerCase();

/** Pure check: null when allowed, else the reason to block. */
export function checkSwap(p: SwapNormalised, c: SwapCapConfig): string | null {
  if (!p || typeof p !== "object") return "missing params";
  if (!eq(p.routerId, c.routerId)) return `router ${p.routerId} is not ${c.routerId}`;
  const want = p.side === "sell_hbar" ? [c.whbarEvm, c.usdcEvm] : p.side === "buy_hbar" ? [c.usdcEvm, c.whbarEvm] : null;
  if (!want) return `unknown side ${String(p.side)}`;
  if (!Array.isArray(p.path) || p.path.length !== 2 || !eq(p.path[0], want[0]) || !eq(p.path[1], want[1])) return `path ${JSON.stringify(p.path)} not allowed for ${p.side}`;
  const amt = Number(p.amountHbar);
  if (!Number.isFinite(amt) || amt <= 0) return `bad size ${p.amountHbar}`;
  if (amt > c.capHbar) return `size ${amt} HBAR > cap ${c.capHbar}`;
  if (p.side === "sell_hbar" && BigInt(p.amountIn) > BigInt(Math.round(c.capHbar * 1e8))) return "tinybar input over cap";
  if (BigInt(p.amountIn) <= 0n) return "zero input";
  if (BigInt(p.minOut) <= 0n) return "no slippage guard (minOut = 0)";
  if (!eq(p.recipientEvm, c.selfEvm)) return `recipient ${p.recipientEvm} is not self`;
  const now = (c.now ?? (() => Math.floor(Date.now() / 1000)))();
  if (!(p.deadline > now) || p.deadline - now > (c.maxDeadlineS ?? 600)) return `deadline ${p.deadline} out of range`;
  return null;
}

export class SwapCapPolicy extends AbstractPolicy {
  name = "Callwise SwapCap";
  description = "SaucerSwap router only, HBAR<->USDC, size-capped, self-recipient, slippage-guarded";
  relevantTools = [SWAP_TOOL];
  lastReason: string | null = null;
  blocked = 0;

  constructor(private readonly config: SwapCapConfig) {
    super();
  }

  protected override shouldBlockPostParamsNormalization(params: PostParamsNormalizationParams, _method: string): boolean {
    const reason = checkSwap(params.normalisedParams as SwapNormalised, this.config);
    this.lastReason = reason;
    if (reason) this.blocked++;
    return reason !== null;
  }
}

/** Every core transfer, approve and airdrop tool. The buyer may only swap. */
export const BLOCKED_TOOLS = [
  "transfer_hbar_tool",
  "transfer_hbar_with_allowance_tool",
  "transfer_fungible_token_tool",
  "transfer_fungible_token_with_allowance_tool",
  "transfer_non_fungible_token_tool",
  "transfer_non_fungible_token_with_allowance_tool",
  "transfer_erc20_tool",
  "transfer_erc721_tool",
  "approve_hbar_allowance_tool",
  "approve_token_allowance_tool",
  "approve_nft_allowance_tool",
  "airdrop_fungible_token_tool",
];

export const rejectPolicy = () => new RejectToolPolicy(BLOCKED_TOOLS);
