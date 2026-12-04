// Callwise kit as a stdio MCP server. Buyer: list_sellers, quote, buy_call. Seller: post_call, reveal_calls,
// my_calls, register_seller.
// stdout is the MCP channel: everything else goes to stderr. Keys come from env and are never echoed.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

dotenv.config({ path: [join(process.cwd(), ".env"), join(dirname(fileURLToPath(import.meta.url)), ".env")], quiet: true });
const { buyCall, breakEvenP, credsFromEnv, defaultTradeEdge, discover, listSellers, quote, readEns } = await import("./src/index.ts");
const sell = await import("./src/sell.ts");

const text = (o: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(o, null, 2) }] });
const fail = (e: unknown) => ({ isError: true, content: [{ type: "text" as const, text: `error: ${(e as Error).message}` }] });

const server = new McpServer({ name: "callwise", version: "0.1.0" });

server.registerTool(
  "list_sellers",
  {
    description:
      "List Callwise sellers (discovered via ENS) with their on-chain record (hits/misses), Wilson lower bound, Beta(1,1) posterior hit probability and implied confidence (bond / (bond + cover)).",
    inputSchema: {},
  },
  async () => {
    try {
      const m = await discover().catch(async () => ({ api: "", source: "ens" as const, ens: await readEns() }));
      return text({ market: m.api || null, discoveredVia: m.source, ensRoot: m.ens?.root ?? null, sellers: await listSellers(m) });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "quote",
  {
    description:
      "Quote an open Callwise call without paying: EV in HBAR = (1-p)*(cover+bond-price) - p*price + p*tradeEdge, p from the seller's on-chain record. A call is 1 HBAR; a miss pays back 1.6 HBAR. Pass callId or 'best'.",
    inputSchema: {
      callId: z.string().default("best").describe("A call id, or 'best' for the highest-EV open call"),
      tradeEdge: z.number().min(0).max(10).optional().describe("HBAR value to you of acting on a correct call (default 0.5)"),
    },
  },
  async ({ callId, tradeEdge }) => {
    try {
      const te = tradeEdge ?? defaultTradeEdge();
      const m = await discover();
      const r = await quote(m, callId, te);
      return text({ market: m.api, tradeEdge: te, breakEvenP: breakEvenP(te), chosen: r.quote, open: r.ranked });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "buy_call",
  {
    description:
      "Buy one Callwise call: pays 1 HBAR over x402 on Hedera testnet from HEDERA_ACCOUNT_ID, then returns the sealed direction (up/down), expiry, cover tx and HashScan links. Spends real testnet HBAR.",
    inputSchema: { callId: z.string().default("best").describe("A call id, or 'best'") },
  },
  async ({ callId }) => {
    try {
      const m = await discover();
      const { quote: q } = await quote(m, callId);
      if (!q) throw new Error(callId === "best" ? "no open call with a free slot right now" : `call ${callId} is not open`);
      const r = await buyCall(m, q.callId, credsFromEnv(), (s) => console.error(s));
      return text({ ...r, quote: q });
    } catch (e) {
      return fail(e);
    }
  },
);

// ---------------------------------------------------------------- seller tools

server.registerTool(
  "post_call",
  {
    description:
      "Sell a Callwise call: post a sealed HBAR/USD up-or-down call on the CallEscrow contract from HEDERA_ACCOUNT_ID, locking bond x 3 buyer slots + a 0.1 HBAR listing fee (about 1.9 HBAR at the default bond), then hand the market the secret so buyers can buy it. HIT: you earn each buyer's 0.6 HBAR cover. MISS: each buyer gets cover + your bond per buyer. The secret is saved to ~/.callwise/seller-calls.json first. Spends real testnet HBAR.",
    inputSchema: {
      direction: z.enum(["up", "down"]).describe("Your call: HBAR/USD higher (up) or lower (down) than now at expiry (1 h)"),
      bond: z.number().min(0.6).max(10).optional().describe("Bond per buyer in HBAR (default 0.6, the minimum); higher = more confidence"),
    },
  },
  async ({ direction, bond }) => {
    try {
      const ctx = await sell.sellContext((s) => console.error(s));
      return text(await sell.postCall(ctx, direction === "up", bond ?? "0.6"));
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "reveal_calls",
  {
    description:
      "Reveal your expired, unrevealed Callwise calls on-chain (from the local secrets file), then settle the ones that can be settled. Do this after expiry: an unrevealed call becomes a MISS at expiry + 30 min. Also retries sealing calls the market has not received yet.",
    inputSchema: { callId: z.string().default("all").describe("A call id, or 'all'") },
  },
  async ({ callId }) => {
    try {
      const ctx = await sell.sellContext((s) => console.error(s));
      const sealed = [];
      for (const c of sell.loadCalls(ctx.file)) if (c.callId && !c.sealed && !c.outcome && (callId === "all" || c.callId === callId)) sealed.push(await sell.sealCall(ctx, c.callId));
      const revealed = await sell.revealCalls(ctx, callId);
      const settled = await sell.settleCalls(ctx, callId);
      return text({ sealed, revealed, settled });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "my_calls",
  {
    description: "Your Callwise seller record (on-chain sellerStats: hits, misses, earned, slashed) and the live state of each call you posted, with the next step for each.",
    inputSchema: {},
  },
  async () => {
    try {
      return text(await sell.status(await sell.sellContext((s) => console.error(s))));
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "register_seller",
  {
    description:
      "Get your own ENS name <label>.<callwise root> so buyers discover you (needs at least one posted call). The market creates it; your EVM address can then edit its description, agent-context and url, and the market writes your stats.",
    inputSchema: {
      label: z.string().regex(/^[a-z0-9][a-z0-9-]{1,18}[a-z0-9]$/).describe("3-20 chars of a-z, 0-9 and '-'"),
      description: z.string().min(1).max(280).describe("Your one-line pitch (ENS `description`)"),
    },
  },
  async ({ label, description }) => {
    try {
      return text(await sell.registerSeller(await sell.sellContext((s) => console.error(s)), label, description));
    } catch (e) {
      return fail(e);
    }
  },
);

await server.connect(new StdioServerTransport());
console.error("callwise MCP server ready on stdio");
