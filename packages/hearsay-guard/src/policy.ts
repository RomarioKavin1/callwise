import { AbstractPolicy, type PostParamsNormalizationParams } from "@hashgraph/hedera-agent-kit";
import { RejectToolPolicy } from "@hashgraph/hedera-agent-kit/policies";

export const SWAP_TOOL = "saucerswap_swap_hbar_for_token_tool";

/** Normalised params of the swap tool. Shared by the tool (apps/worker) and the policy. */
export type SwapParamsNormalised = {
  routerId: string; // Hedera contract id, e.g. 0.0.19264
  amountHbar: number;
  amountTinybar: bigint;
  recipientEvm: string; // 0x… EVM alias of the receiving account
  path: string[]; // 0x… token addresses, [WHBAR, tokenOut]
  minOut: bigint; // base units of tokenOut
  deadline: number; // unix seconds
  gas: number;
};

export type RouterCapConfig = {
  routerId: string;
  capHbar: number;
  selfEvm: string;
  allowedTokenOutEvm: string;
  tools?: string[];
};

const eq = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Pure check. Returns null when allowed, or the reason to block. */
export function checkSwap(p: SwapParamsNormalised, c: RouterCapConfig): string | null {
  if (!p || typeof p !== "object") return "missing params";
  if (!eq(String(p.routerId), c.routerId)) return `router ${p.routerId} != ${c.routerId}`;
  const amt = Number(p.amountHbar);
  if (!Number.isFinite(amt) || amt <= 0) return `bad amount ${p.amountHbar}`;
  if (amt > c.capHbar) return `amount ${amt} HBAR > cap ${c.capHbar}`;
  if (BigInt(p.amountTinybar) > BigInt(Math.round(c.capHbar * 1e8))) return "tinybar amount over cap";
  if (!eq(String(p.recipientEvm), c.selfEvm)) return `recipient ${p.recipientEvm} is not self`;
  const out = Array.isArray(p.path) ? p.path[p.path.length - 1] : undefined;
  if (!out || p.path.length < 2 || !eq(out, c.allowedTokenOutEvm)) return `path out ${out} not allowed`;
  return null;
}

/**
 * Router-only, size-capped, self-recipient, single-token policy. Runs after params are
 * normalised and before the transaction is built, so a block means nothing is signed.
 */
export class RouterCapPolicy extends AbstractPolicy {
  name = "Hearsay RouterCap";
  description = "router-only, size-capped, self-recipient, allowed token out";
  relevantTools: string[];
  lastReason: string | null = null;

  constructor(private readonly config: RouterCapConfig) {
    super();
    this.relevantTools = config.tools ?? [SWAP_TOOL];
  }

  protected override shouldBlockPostParamsNormalization(params: PostParamsNormalizationParams, _method: string): boolean {
    const reason = checkSwap(params.normalisedParams as SwapParamsNormalised, this.config);
    this.lastReason = reason;
    if (reason) this.description = `blocked: ${reason}`;
    return reason !== null;
  }
}

/** Every core transfer, approve and airdrop tool. None of them may run from this agent. */
export const BLOCKED_CORE_TOOLS = [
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
] as const;

export function buildRejectPolicy(extra: string[] = []): RejectToolPolicy {
  return new RejectToolPolicy([...BLOCKED_CORE_TOOLS, ...extra]);
}
