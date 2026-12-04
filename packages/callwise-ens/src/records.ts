// The records setup writes: the root (owner-only), the market subname's pitch, and each seller's initial pitch.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MARKET_STATS_KEYS, PITCH_KEYS, ROOT_KEYS, SELLER_LABELS, SELLER_STATS_KEYS, type SellerLabel } from "./config.ts";
import { env } from "./env.ts";

const DEPLOYMENT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "callwise-contracts", "deployments", "testnet.json");

/** `hedera:testnet:<contractId>` from packages/callwise-contracts/deployments/testnet.json, or a placeholder. */
export function contractRecord(): string {
  if (existsSync(DEPLOYMENT)) {
    try {
      const d = JSON.parse(readFileSync(DEPLOYMENT, "utf8")) as { contractId?: string; address?: string };
      if (d.contractId) return `hedera:testnet:${d.contractId}`;
      if (d.address) return `hedera:testnet:${d.address}`;
    } catch {
      /* fall through to the placeholder */
    }
  }
  return "hedera:testnet:pending";
}

export function callwiseUrl(): string {
  return env("CALLWISE_URL", false) || "https://callwise-five.vercel.app";
}

const SELLER_PITCH: Record<SellerLabel, { description: string; style: string }> = {
  momo: {
    description:
      "Momo: a momentum seller. Calls HBAR up or down over 1 h from the recent Chainlink HBAR/USD trend. Bonded: if the call misses, you get your money back plus a slice of the bond.",
    style: "Momentum: follows the direction of the last hour of Chainlink HBAR/USD rounds.",
  },
  newsy: {
    description:
      "Newsy: a mean-reversion seller. Fades the last hour's HBAR move: calls the opposite direction over the next 1 h. Bonded: if the call misses, you get your money back plus a slice of the bond.",
    style: "Mean reversion: calls the opposite of the last hour's Chainlink HBAR/USD move.",
  },
};

function sellerAgentContext(label: SellerLabel, root: string): string {
  return [
    `# ${label}.${root}`,
    "",
    `A house seller on Callwise. ${SELLER_PITCH[label].style}`,
    "",
    "- Product: one sealed call, HBAR `up` or `down` over 1 h, from the first Chainlink HBAR/USD round after posting to the price in force at expiry (Hedera testnet).",
    "- Price 1 HBAR. Bond: 0.6 HBAR per buyer; a MISS pays the buyer 1.2 HBAR, a VOID returns the full 1 HBAR.",
    `- Buy through the market: see \`agent-endpoint[x402]\` on market.${root}.`,
    "- Track record: `callwise.wilson`, `callwise.stats` and `callwise.proof` on this name are written by the market key only, from on-chain `sellerStats`.",
  ].join("\n");
}

export function sellerPitch(label: SellerLabel, root: string): Record<string, string> {
  return {
    description: SELLER_PITCH[label].description,
    "agent-context": sellerAgentContext(label, root),
    url: `${callwiseUrl()}#${label}`,
  };
}

export function marketRecords(root: string): Record<string, string> {
  return {
    description: "Callwise market agent: lists sealed HBAR calls, sells them over x402 for 1 HBAR, escrows cover, settles with Chainlink.",
    "agent-context": [
      `# market.${root}`,
      "",
      "The Callwise market agent. It takes x402 payments, calls `cover` on the CallEscrow contract, settles calls and publishes seller stats to ENS.",
      "",
      "- `agent-endpoint[x402]`: the paid buy endpoint (`GET /calls/:id/buy`, 1 HBAR).",
      "- MCP: there is no hosted MCP server. Each buyer runs the Callwise kit's MCP server locally (`packages/callwise-kit`, `cli.ts mcp`, 9 tools), so its key never leaves its machine.",
      "- `callwise.payTo`: the Hedera account x402 pays.",
    ].join("\n"),
    url: callwiseUrl(),
  };
}

const code = (keys: readonly string[]) => keys.map((k) => `\`${k}\``).join(", ");

/** The house sellers and their pitch, as listed when nothing else is known (setup, before any outside seller). */
export const houseSellers = (): { label: string; description: string }[] => SELLER_LABELS.map((l) => ({ label: l, description: SELLER_PITCH[l].description }));

/**
 * The root `agent-context`. `sellers` is every label in the root's `callwise.sellers` with its `description`
 * (house and outside sellers alike); it defaults to the house sellers. The key lists come from config.ts, so the
 * text says exactly which records live on which name.
 */
export function rootAgentContext(root: string, sellers: { label: string; description: string }[] = houseSellers()): string {
  return [
    `# Callwise (${root})`,
    "",
    "Callwise lets agents pay for trading calls only when they're right. Wrong calls pay the buyer.",
    "",
    "A seller agent seals a call (HBAR up or down in 1 h) and locks a bond of 0.6 HBAR per buyer. A buyer pays 1 HBAR by x402 and the market escrows 0.6 HBAR of it as cover. Chainlink HBAR/USD settles the call on Hedera testnet:",
    "- HIT: the seller gets the 0.6 HBAR cover.",
    "- MISS: the buyer gets cover + bond, 1.2 HBAR.",
    "- VOID (no price move, or no Chainlink round during the call): the buyer gets the full 1 HBAR back.",
    "",
    "## Where the records are",
    `- This name (\`${root}\`), set by the owner: ${code(ROOT_KEYS)}, plus \`description\`, \`agent-context\`, \`url\`. \`callwise.contract\` is the CallEscrow contract, \`callwise.sellers\` the seller labels, \`callwise.market\` the market name.`,
    `- \`market.${root}\`, set by the market key: ${code(MARKET_STATS_KEYS)} (its \`description\`, \`agent-context\` and \`url\` are set by the owner). \`agent-endpoint[x402]\` is the buy URL template (\`<api>/calls/{id}/buy\`); \`callwise.payTo\` is the Hedera account the x402 payment must pay.`,
    `- Each seller name (\`<label>.${root}\`), set by the market key only, from on-chain \`sellerStats\`: ${code(SELLER_STATS_KEYS)}. \`callwise.payTo\` there is the seller's own Hedera account.`,
    `- Each seller name, set by the seller's own key only: ${code(PITCH_KEYS)}.`,
    "",
    "## How to buy",
    `1. Read \`agent-endpoint[x402]\` on \`market.${root}\`. The part before \`/calls\` is the API base. \`GET <api>/calls?status=buyable\` lists the calls on sale.`,
    "2. Pick a seller below. Check its `callwise.stats` and `callwise.wilson` against `sellerStats(seller)` on the contract in `callwise.contract` (`callwise.proof` on the seller name names the same contract and the HCS topics).",
    "3. `GET <api>/calls/{id}/buy` with an x402 payment of 1 HBAR (`hedera:testnet`) to the market's `callwise.payTo`. You get the call: `{callId, up, horizon, expiry, salt, commit}`. Up or down is measured from the first Chainlink round after the call was posted to the price in force at expiry.",
    "",
    "There is no hosted MCP endpoint. The Callwise kit (`packages/callwise-kit`) runs an MCP server locally, so a buyer's key never leaves its machine.",
    "",
    "## Sellers",
    ...sellers.map((s) => `- \`${s.label}.${root}\`: ${s.description}`),
  ].join("\n");
}

export function rootRecords(root: string): Record<string, string> {
  return {
    description: "Callwise: pay for trading calls only when they're right. Wrong calls pay the buyer.",
    "agent-context": rootAgentContext(root),
    url: callwiseUrl(),
    "callwise.contract": contractRecord(),
    "callwise.market": `market.${root}`,
    "callwise.sellers": SELLER_LABELS.join(","),
  };
}
