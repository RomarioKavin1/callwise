// Callwise buyer kit as a stdio MCP server: list_sellers, quote, buy_call, verify_call, wallet_status.
// stdout is the MCP channel: everything else goes to stderr. Keys (env or ~/.callwise/wallet.json) are never echoed.
// buy_call respects the CALLWISE_MAX_SPEND cap (HBAR per rolling 24 h), so an agent cannot drain the wallet.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

dotenv.config({ path: [join(process.cwd(), ".env"), join(dirname(fileURLToPath(import.meta.url)), ".env")], quiet: true });
const K = await import("./src/index.ts");
const { breakEvenP, defaultTradeEdge, discover, listSellers, quote, readEns } = K;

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
      "Quote an open Callwise call without paying: EV in HBAR = (1-p)*(cover+bond-price) - p*price + p*tradeEdge, p from the seller's on-chain record. A call is 1 HBAR; a miss pays back cover + bond (1.2 HBAR at the current terms). Pass callId or 'best'.",
    inputSchema: {
      callId: z.string().default("best").describe("A call id, or 'best' for the highest-EV open call"),
      tradeEdge: z.number().min(0).max(10).optional().describe("HBAR value to you of acting on a correct call (default 0.5)"),
    },
  },
  async ({ callId, tradeEdge }) => {
    try {
      const te = tradeEdge ?? defaultTradeEdge();
      const m = await discover();
      const r = await quote(m, callId, te, process.env.HEDERA_ACCOUNT_ID || K.readWallet()?.accountId);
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
      "Buy one Callwise call: pays 1 HBAR over x402 on Hedera testnet (from HEDERA_ACCOUNT_ID, else the local wallet), then checks it on-chain: the direction you got matches the commit sealed before you paid, you are a recorded buyer, your cover is escrowed. Saves a receipt. Refuses past the CALLWISE_MAX_SPEND cap (HBAR per 24 h). Spends real testnet HBAR.",
    inputSchema: { callId: z.string().default("best").describe("A call id, or 'best'") },
  },
  async ({ callId }) => {
    try {
      const acct = await K.loadAccount();
      K.assertUnderCap(Number(K.KIT.maxPriceTinybar) / 1e8);
      const m = await discover();
      const { quote: q } = await quote(m, callId, undefined, acct.id);
      if (!q) throw new Error(callId === "best" ? "no open call with a free slot right now" : `call ${callId} is not open, full, or already yours`);
      const p = await K.purchase(m, q.callId, { account: acct, log: (s) => console.error(s) });
      return text({ ...p.result, quote: q, checks: p.report.checks, allChecksPassed: K.allPassed(p.report), receiptSaved: K.kitPath("receipts.json"), spend: { last24hHbar: K.spentLast24h().hbar, capHbar: K.spendCap() } });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "verify_call",
  {
    description:
      "Verify a Callwise call against Hedera testnet, read-only (no key): commit check, whether you are a buyer, cover escrow, reveal state, and after settlement the outcome, Chainlink start/end rounds and prices, and the payout the contract sent you. Omit callId to verify every saved receipt.",
    inputSchema: { callId: z.string().optional().describe("A call id; omit for all saved receipts") },
  },
  async ({ callId }) => {
    try {
      const rcs = callId ? [K.findReceipt(callId)] : K.loadReceipts();
      const reports = [];
      for (const rc of rcs) {
        if (rc) reports.push(await K.verifyCall(rc.callId, { receipt: rc }));
        else if (callId) {
          const you = process.env.HEDERA_ACCOUNT_ID ? (await K.loadAccount().catch(() => null))?.evm : K.readWallet()?.evm;
          const { contract } = await K.trustedContract(await discover().catch(() => null));
          reports.push({ ...(await K.verifyCall(callId, { contract, you: you ?? null })), note: "no receipt: public facts only" });
        }
      }
      return text(callId || reports.length ? reports : { note: "no saved receipts yet" });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "wallet_status",
  {
    description: "The local Callwise buyer wallet: EVM address, Hedera account id, balance, whether it is hollow, which credentials are active, and the 24 h spend against CALLWISE_MAX_SPEND. Never returns the key.",
    inputSchema: {},
  },
  async () => {
    try {
      const st = await K.walletStatus();
      const envId = process.env.HEDERA_ACCOUNT_ID?.trim() || null;
      return text({
        wallet: st,
        activeCredentials: envId ? { source: "env", accountId: envId } : st ? { source: "wallet", accountId: st.accountId } : null,
        spend: { last24hHbar: K.spentLast24h().hbar, capHbar: K.spendCap() },
        ...(st || envId ? {} : { next: "run `npx tsx cli.ts wallet new` and fund the address it prints" }),
      });
    } catch (e) {
      return fail(e);
    }
  },
);

await server.connect(new StdioServerTransport());
console.error("callwise MCP server ready on stdio");
