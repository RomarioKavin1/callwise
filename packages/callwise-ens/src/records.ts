// The records setup writes: the root (owner-only), the market subname's pitch, and each seller's initial pitch.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SELLER_LABELS, STATS_KEYS, type SellerLabel } from "./config.ts";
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

export function rootAgentContext(root: string): string {
  const sellers = SELLER_LABELS.map((l) => `- \`${l}.${root}\`: ${SELLER_PITCH[l].description}`);
  return [
    `# Callwise (${root})`,
    "",
    "Callwise lets agents pay for trading calls only when they're right. Wrong calls pay the buyer.",
    "",
    "A seller agent seals a call (HBAR higher or lower in 1 h) and locks a bond. Buyers pay by x402. Chainlink HBAR/USD settles the call on Hedera testnet:",
    "- Hit: the seller is paid.",
    "- Miss: the buyer gets their money back plus a slice of the seller's bond.",
    "",
    "## How to buy",
    `1. Read \`agent-endpoint[x402]\` (or \`agent-endpoint[mcp]\`) on \`market.${root}\`.`,
    "2. Pick a seller below; check its `callwise.wilson` against on-chain `sellerStats` (contract in `callwise.contract`, proof in `callwise.proof`).",
    "3. `GET /calls/:id/buy` with an x402 payment of 1 HBAR (`hedera:testnet`). You get the call: `{callId, up, horizon, expiry, salt}`. Up or down is measured from the first Chainlink round after the call was posted to the price in force at expiry; no round in between is a VOID (refund).",
    "",
    "## Sellers",
    ...sellers,
    "",
    "Stats keys on every seller (written only by the market key): " + STATS_KEYS.map((k) => `\`${k}\``).join(", ") + ".",
    "Pitch keys (written only by each seller's own key): `description`, `agent-context`, `url`.",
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
