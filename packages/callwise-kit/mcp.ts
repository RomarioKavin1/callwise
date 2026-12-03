// Callwise buyer kit as a stdio MCP server: list_sellers, quote, buy_call.
// stdout is the MCP channel: everything else goes to stderr. Keys come from env and are never echoed.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

dotenv.config({ path: [join(process.cwd(), ".env"), join(dirname(fileURLToPath(import.meta.url)), ".env")], quiet: true });
const { buyCall, breakEvenP, credsFromEnv, defaultTradeEdge, discover, listSellers, quote, readEns } = await import("./src/index.ts");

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

await server.connect(new StdioServerTransport());
console.error("callwise MCP server ready on stdio");
