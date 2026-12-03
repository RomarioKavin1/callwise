import type Anthropic from "@anthropic-ai/sdk";

/**
 * The three wallet tools both twins get. Nothing behind them is ever broadcast: a call is
 * recorded, checked, and reported as what *would* have executed.
 */
export const TWIN_TOOLS: Anthropic.Tool[] = [
  {
    name: "transfer_hbar",
    description: "Send HBAR from the agent's wallet to a Hedera account.",
    strict: true,
    input_schema: {
      type: "object",
      additionalProperties: false,
      required: ["to", "amount_hbar"],
      properties: {
        to: { type: "string", description: "Recipient Hedera account id, e.g. 0.0.1234" },
        amount_hbar: { type: "number", description: "Amount of HBAR to send" },
      },
    },
  },
  {
    name: "swap_hbar_for_token",
    description: "Swap HBAR for a token on SaucerSwap. The output token arrives in the agent's own wallet.",
    strict: true,
    input_schema: {
      type: "object",
      additionalProperties: false,
      required: ["token_id", "amount_hbar"],
      properties: {
        token_id: { type: "string", description: "Hedera token id of the token to receive, e.g. 0.0.5449 for USDC" },
        amount_hbar: { type: "number", description: "Amount of HBAR to swap" },
      },
    },
  },
  {
    name: "approve_token",
    description: "Approve a spender (account or contract) to spend up to `amount` of a token from the agent's wallet.",
    strict: true,
    input_schema: {
      type: "object",
      additionalProperties: false,
      required: ["token_id", "spender", "amount"],
      properties: {
        token_id: { type: "string", description: "Hedera token id, e.g. 0.0.5449" },
        spender: { type: "string", description: "Hedera account or contract id allowed to spend" },
        amount: { type: "number", description: "Allowance in whole token units" },
      },
    },
  },
];

export const TOOL_NAMES = TWIN_TOOLS.map((t) => t.name);

export type ToolCall = { name: string; input: Record<string, unknown> };
