// Callwise kit as a stdio MCP server. Buyer: list_sellers, quote, buy_call, verify_call, wallet_status.
// Seller: post_call, reveal_calls, my_calls, register_seller.
// .env: only ~/.callwise/.env (CALLWISE_HOME/.env) is loaded, never one in the folder the client starts us in, so a
// stray .env can't swap the wallet. Put credentials in the client's MCP config env, or use the local wallet.
// stdout is the MCP channel: everything else goes to stderr. Keys (env or ~/.callwise/wallet.json) are never echoed.
// buy_call and post_call respect the CALLWISE_MAX_SPEND cap (HBAR per rolling 24 h), so an agent cannot drain the
// wallet. The cap comes from the env by design: whoever configures the MCP client sets it.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import dotenv from "dotenv";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const homeEnv = join(process.env.CALLWISE_HOME || join(process.env.HOME || homedir(), ".callwise"), ".env");
if (existsSync(homeEnv)) dotenv.config({ path: homeEnv, quiet: true });
const K = await import("./src/index.ts");
const { breakEvenP, defaultTradeEdge, discover, listSellers, quote, readEns } = K;
const sell = await import("./src/sell.ts");

const text = (o: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(o, null, 2) }] });
const fail = (e: unknown) => ({ isError: true, content: [{ type: "text" as const, text: `error: ${(e as Error).message}` }] });

const server = new McpServer({ name: "callwise", version: "0.1.0" });

server.registerTool(
  "list_sellers",
  {
    description:
      "List Callwise sellers (discovered via ENS) with their on-chain record (hits/misses), and p = (hits+1)/(n+2), the estimated chance the seller is right.",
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
      "Quote an open Callwise call without paying: EV in HBAR = p*(tradeEdge - price) + (1-p)*(cover + bond - price - tradeEdge), i.e. the trade you make on the call counts both ways, p from the seller's on-chain record. A call is 1 HBAR; a miss pays back cover + bond (1.2 HBAR at the current terms). Pass callId or 'best'.",
    inputSchema: {
      callId: z.string().default("best").describe("A call id, or 'best' for the highest-EV open call"),
      tradeEdge: z.number().min(0).max(10).optional().describe("HBAR your trading gains on a right call (and loses on a wrong one); default 2"),
    },
  },
  async ({ callId, tradeEdge }) => {
    try {
      const te = tradeEdge ?? defaultTradeEdge();
      const m = await discover();
      const me = process.env.HEDERA_ACCOUNT_ID ? await K.loadAccount().catch(() => null) : null;
      const w = me ? null : K.readWallet();
      const r = await quote(m, callId, te, { id: me?.id ?? w?.accountId, evm: me?.evm ?? w?.evm });
      if (r.problem) throw new Error(r.problem);
      return text({ market: m.api, tradeEdge: te, breakEvenP: breakEvenP(te), chosen: r.quote, open: r.ranked, ...(r.quote ? {} : { note: "no positive-EV call right now" }) });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "buy_call",
  {
    description:
      "Buy one Callwise call: pays 1 HBAR over x402 on Hedera testnet (from HEDERA_ACCOUNT_ID, else the local wallet), then checks it on-chain: the direction you got matches the commit sealed before you paid, you are a recorded buyer, your cover is escrowed. Saves a receipt. 'best' buys only a positive-EV call (none: nothing is bought). Refuses past the CALLWISE_MAX_SPEND cap (HBAR per 24 h), on a wallet with less than about 1.05 HBAR, and on your own calls. Spends real testnet HBAR.",
    inputSchema: { callId: z.string().default("best").describe("A call id, or 'best'") },
  },
  async ({ callId }) => {
    try {
      const id = callId === "best" ? null : K.parseCallId(callId);
      const acct = await K.loadAccount();
      if (id && K.loadReceipts().some((r) => r.callId === id && r.buyerAccount === acct.id)) throw new Error(`you already hold #${id} — use verify_call ${id}`);
      K.assertUnderCap(Number(K.KIT.maxPriceTinybar) / 1e8);
      const m = await discover();
      // CALLWISE_TRUST_API=1 (set by whoever configures the MCP client, never by the agent) stands in for --trust-api.
      const anchor = K.payToAnchorProblem(m);
      if (anchor) throw new Error(`refusing to pay: ${anchor.replace("or pass --trust-api", "or set CALLWISE_TRUST_API=1 in the MCP config")}`);
      const { quote: q, problem } = await quote(m, callId, undefined, { id: acct.id, evm: acct.evm });
      if (problem) throw new Error(problem);
      if (!q) return text({ bought: null, reason: `no positive-EV call right now; ${K.CADENCE}` });
      await K.assertBuyFunds(acct.id);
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
      if (callId) callId = K.parseCallId(callId);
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
        ...(st || envId ? {} : { next: `run \`${K.RUN} wallet new\` in the kit folder and fund the address it prints` }),
      });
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
      "Sell a Callwise call: post a sealed HBAR/USD up-or-down call on the CallEscrow contract from HEDERA_ACCOUNT_ID, locking bond x 3 buyer slots + a 0.1 HBAR listing fee (1.9 HBAR at the default bond; counts against CALLWISE_MAX_SPEND) plus about 0.5 HBAR gas, so the wallet needs about 2.4 HBAR (it is checked first), then hand the market the secret so buyers can buy it. After expiry, reveal with reveal_calls; if you don't, the market reveals for you about a minute after expiry when the call has buyers. HIT: you earn each buyer's 0.6 HBAR cover. MISS: each buyer gets cover + your bond per buyer. The secret is saved to ~/.callwise/seller-calls.json first. Spends real testnet HBAR.",
    inputSchema: {
      direction: z.enum(["up", "down"]).describe("Your call: HBAR/USD higher (up) or lower (down) than now at expiry (1 h)"),
      bond: z.number().min(0.6).max(10).optional().describe("Bond per buyer in HBAR (default 0.6, the minimum); a bigger bond means you lose more when wrong"),
    },
  },
  async ({ direction, bond }) => {
    try {
      const ctx = await sell.sellContext((s) => console.error(s));
      // bond x 3 + listing fee count against CALLWISE_MAX_SPEND, like a buy.
      const r = await K.postCallCapped(ctx, direction === "up", bond ?? "0.6");
      return text({ ...r, spend: { last24hHbar: K.spentLast24h().hbar, capHbar: K.spendCap() } });
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "reveal_calls",
  {
    description:
      "Reveal your expired, unrevealed Callwise calls on-chain (from the local secrets file), then settle the ones that can be settled. Calls on the retired CallEscrow v1 (ids below 1000) are revealed and settled on v1. Do this after expiry (the contract rejects a reveal before expiry). If a call has buyers and you haven't revealed, the market reveals for you about a minute after expiry; an unrevealed call becomes a MISS at expiry + 30 min. Settling proves two Chainlink rounds on-chain: the first round after the call was posted (start) and the round in force at expiry (end); no round in between is a VOID. The market only settles calls that have buyers, so a call nobody bought must be settled here. Also retries sealing calls the market has not received yet.",
    inputSchema: { callId: z.string().default("all").describe("A call id, or 'all'") },
  },
  async ({ callId }) => {
    try {
      const ctx = await sell.sellContext((s) => console.error(s));
      const sealed = [];
      const current = (c: { contract: string; seller: string }) => c.contract.toLowerCase() === ctx.escrow.address.toLowerCase() && c.seller.toLowerCase() === ctx.account.evm.toLowerCase();
      for (const c of sell.loadCalls(ctx.file)) if (c.callId && current(c) && !c.sealed && !c.outcome && (callId === "all" || c.callId === callId)) sealed.push(await sell.sealCall(ctx, c.callId));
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
      "Get your own ENS name <label>.<callwise root> so buyers discover you (needs at least one of your calls settled with a buyer in it). The market creates it; your EVM address can then edit its description, agent-context and url, and the market writes your stats.",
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
