#!/usr/bin/env -S npx tsx
// Callwise kit: one CLI entry. `npx tsx cli.ts help` for the commands.
// Credentials: HEDERA_ACCOUNT_ID + HEDERA_PRIVATE_KEY if set, else the local wallet (~/.callwise/wallet.json).
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

dotenv.config({ path: [join(process.cwd(), ".env"), join(dirname(fileURLToPath(import.meta.url)), ".env")], quiet: true });
const K = await import("./src/index.ts");

export type Flags = { json: boolean };
export type Command = { usage: string; help: string; raw?: boolean; run(args: string[], flags: Flags): Promise<void> };

const out = (o: unknown) => console.log(JSON.stringify(o, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
const pct = (x: number | null) => (x === null ? "  -  " : `${(x * 100).toFixed(1)}%`.padStart(6));
const rel = (s: number) => (s >= 60 ? `${Math.round(s / 60)} min` : `${s} s`);
const tilde = (p: string) => (process.env.HOME && p.startsWith(process.env.HOME) ? "~" + p.slice(process.env.HOME.length) : p);
const spendLine = () => `spent ${K.spentLast24h().hbar} of ${K.spendCap()} HBAR in the last 24 h (cap: CALLWISE_MAX_SPEND)`;

async function market(cmd: string) {
  try {
    return await K.discover();
  } catch (e) {
    if (cmd !== "list") throw e;
    console.error(`note: ${(e as Error).message}`);
    return { api: "", source: "ens" as const, ens: await K.readEns() };
  }
}
const via = (m: Awaited<ReturnType<typeof market>>) =>
  m.source === "ens" ? `ENS ${m.ens!.name}` : `CALLWISE_API${"ensError" in m && m.ensError ? ` (ENS: ${m.ensError})` : ""}`;

/** Your account id if one is configured (for skipping calls you already hold); never throws. */
const selfId = () => process.env.HEDERA_ACCOUNT_ID?.trim() || (() => { try { return K.readWallet()?.accountId; } catch { return undefined; } })();

/** Your EVM address for `verify` without a receipt: env account or local wallet; no key is needed. */
async function myEvm(): Promise<string | null> {
  try {
    if (process.env.HEDERA_ACCOUNT_ID) return (await K.loadAccount()).evm;
    return K.readWallet()?.evm ?? null;
  } catch {
    return null;
  }
}

export const commands: Record<string, Command> = {
  wallet: {
    usage: "wallet [new]",
    help: "make a local buyer wallet (new), or show its account, balance and spend",
    async run([sub], { json }) {
      if (sub === "new") {
        const w = K.newWallet();
        if (json) return out({ evm: w.evm, path: w.path });
        console.log(`New buyer wallet\n  address  ${w.evm}\n  saved    ${tilde(w.path)} (mode 600; the key is never printed)\n\n${K.FUND_HELP}\n\nThen run: callwise wallet`);
        return;
      }
      if (sub) throw new Error(`unknown: wallet ${sub} (try: wallet, wallet new)`);
      let st = await K.walletStatus();
      const envId = process.env.HEDERA_ACCOUNT_ID?.trim();
      if (!st) {
        if (json) return out({ wallet: null, activeCredentials: envId ? `env ${envId}` : null });
        console.log(envId ? `no local wallet; using env HEDERA_ACCOUNT_ID ${envId}` : "no wallet yet: run `callwise wallet new`");
        return;
      }
      let completed: { txId: string; link: string } | null = null;
      if (st.hollow && (st.balanceHbar ?? 0) > 0) {
        completed = await K.completeWallet();
        if (completed) st = { ...st, hollow: false }; // the mirror node lags the receipt by a few seconds
      }
      if (json) return out({ ...st, completed, spend: { last24hHbar: K.spentLast24h().hbar, capHbar: K.spendCap() }, activeCredentials: envId ? `env ${envId}` : "wallet" });
      console.log(`wallet   ${st.evm}  (${tilde(st.path)}, mode ${st.mode})`);
      if (!st.accountId) {
        console.log(`account  none yet\n\n${K.FUND_HELP}`);
        return;
      }
      console.log(`account  ${st.accountId}  ${st.hollow ? "(hollow: send HBAR, then it completes itself)" : "(complete)"}  ${st.links.account}`);
      if (completed) console.log(`         completed just now (HIP-583, 1 tinybar self-paid): ${completed.link}`);
      console.log(`balance  ${st.balanceHbar} HBAR`);
      console.log(`spend    ${spendLine()}`);
      if (envId) console.log(`note     HEDERA_ACCOUNT_ID ${envId} is set, so buys use it, not this wallet`);
    },
  },

  list: {
    usage: "list",
    help: "sellers, with their on-chain record (hits and misses)",
    async run(_a, { json }) {
      const m = await market("list");
      const sellers = await K.listSellers(m);
      if (json) return out({ market: m.api, via: via(m), sellers });
      console.log(`market ${m.api || "(no endpoint yet)"}  (via ${via(m)})\n`);
      console.log("seller  ENS name                          record (hit/miss)  hit rate  p(right)  source");
      for (const s of sellers) {
        console.log(`${s.label.padEnd(7)} ${(s.ens ?? "-").padEnd(33)} ${`${s.hits}/${s.misses}`.padStart(10)}       ${pct(s.settled ? s.hitRate : null)}   ${pct(s.p)}    ${s.source}`);
      }
      console.log(`\np(right) = (hits+1)/(n+2), the seller's hit rate with a little caution for small records.`);
    },
  },

  quote: {
    usage: "quote [id|best]",
    help: "expected value of the open calls; pays nothing",
    async run([arg = "best"], { json }) {
      const m = await market("quote");
      const te = K.defaultTradeEdge();
      const { quote: q, ranked } = await K.quote(m, arg, te, selfId());
      if (json) return out({ market: m.api, via: via(m), tradeEdge: te, breakEvenP: K.breakEvenP(te), chosen: q, ranked });
      console.log(`market ${m.api} (via ${via(m)})\nworth buying only from sellers right more than ${pct(K.breakEvenP(te)).trim()} of the time (CALLWISE_TRADE_EDGE=${te}: what one right call is worth to your trading, in HBAR)\n`);
      if (!ranked.length) console.log("no open calls with a free slot right now (sellers post about every 30 min; the buy window is the first 15 min)");
      for (const r of ranked) console.log(`#${r.callId.padEnd(4)} ${r.seller.padEnd(7)} p ${r.p.toFixed(3)}  EV ${r.ev >= 0 ? "+" : ""}${r.ev.toFixed(3)} HBAR  ${r.ev > 0 ? "worth it " : "skip     "}  slots ${r.slotsLeft}  window ${rel(r.buyWindowS)}`);
    },
  },

  buy: {
    usage: "buy <id|best>",
    help: "pay 1 HBAR over x402, then check the call on-chain and save a receipt",
    async run([arg = "best"], { json }) {
      const acct = await K.loadAccount();
      K.assertUnderCap(Number(K.KIT.maxPriceTinybar) / 1e8); // fail fast; purchase() checks again
      const m = await market("buy");
      const te = K.defaultTradeEdge();
      const { quote: q } = await K.quote(m, arg, te, acct.id);
      if (!q) throw new Error(arg === "best" ? `no open call worth buying right now (needs a seller right more than ${pct(K.breakEvenP(te)).trim()} of the time; see: callwise quote). A new call comes about every 30 min` : `call ${arg} is not open, has no free slot, or you already hold it`);
      if (q.ev <= 0 && !json) console.log(`warning: call #${q.callId} has negative expected value for you (EV ${q.ev} HBAR); buying anyway because you asked for it by id`);
      const log = json ? () => {} : (s: string) => console.log(s);
      log(`buying call #${q.callId} from ${q.seller} (p ${q.p}, EV ${q.ev} HBAR at tradeEdge ${te}) as ${acct.id} (${acct.source === "env" ? "env key" : "local wallet"})...`);
      const p = await K.purchase(m, q.callId, { account: acct, log, waitPaymentLinkMs: 60_000 });
      if (json) return out({ ...p, quote: q, receiptPath: K.kitPath("receipts.json") });
      const r = p.result;
      console.log(`
CALL #${r.callId}  ${r.direction.toUpperCase()}  (HBAR/USD vs ${r.startPriceUsd != null ? `${r.startPriceUsd} USD` : "the first Chainlink round after posting"})${r.demo ? "  [demo horizon]" : ""}
  seller    ${r.seller}${r.sellerEvm ? ` ${r.sellerEvm}` : ""}
  expiry    ${r.expiryIso} (in ${rel(r.expiry - Math.floor(Date.now() / 1000))})
  ${r.terms ?? ""}

On-chain checks (Hedera testnet, read-only):
${K.formatReport(p.report)}

receipt saved to ${tilde(K.kitPath("receipts.json"))}; re-check any time, no key needed: callwise verify ${r.callId}
${spendLine()}`);
      if (!K.allPassed(p.report)) process.exitCode = 2;
    },
  },

  verify: {
    usage: "verify [id]",
    help: "check calls you bought against the chain (no key needed); no id = every saved receipt",
    async run([id], { json }) {
      const receipts = id ? [K.findReceipt(id)] : K.loadReceipts();
      if (!id && !receipts.length) {
        console.log(`no receipts in ${tilde(K.kitPath("receipts.json"))} yet; buy a call first, or pass a call id to check its public facts`);
        return;
      }
      const reports = [];
      for (const rc of receipts) {
        const callId = rc?.callId ?? id!;
        const r = rc ? await K.verifyCall(callId, { receipt: rc }) : await K.verifyCall(callId, { contract: (await K.trustedContract(await K.discover().catch(() => null))).contract, you: await myEvm() });
        reports.push(r);
        if (!json) console.log(`${K.formatReport(r)}${rc ? "" : "\n  (no receipt for this call: public facts only)"}\n`);
      }
      if (json) out(reports);
      if (!reports.every(K.allPassed)) process.exitCode = 2;
    },
  },

  mcp: {
    usage: "mcp",
    help: "run as an MCP server on stdio (for Claude, Cursor and other agents)",
    async run() {
      await import("./mcp.ts");
    },
  },

  help: {
    usage: "help",
    help: "this list",
    async run() {
      console.log("callwise: buy sealed HBAR up/down calls that pay you back when they're wrong (Hedera testnet)\n");
      for (const c of Object.values(commands)) console.log(`  callwise ${c.usage.padEnd(18)} ${c.help}`);
      console.log(`\nAdd --json for machine-readable output. Run from this folder as: npx tsx cli.ts <command>`);
      console.log(`Keys: HEDERA_ACCOUNT_ID + HEDERA_PRIVATE_KEY if set, else your local wallet (callwise wallet new).`);
    },
  },
};

// ---- Seller commands mount here (src/sell.ts, written separately), e.g.:
//   const { sellCommands } = await import("./src/sell.ts");   // Record<string, Command>, keys like "sell"
//   Object.assign(commands, sellCommands);
// Keep `help` last so it lists them: re-insert it after mounting.
export function mount(extra: Record<string, Command>) {
  const help = commands.help;
  delete commands.help;
  Object.assign(commands, extra, { help });
}

// Seller commands: `callwise sell post up`, `callwise sell status`, … (src/sell.ts).
const { sellCommands, SELL_USAGE } = await import("./src/sell.ts");
mount({
  sell: {
    usage: "sell <post|seal|reveal|settle|status|register> …",
    help: "sell your own sealed calls (try: callwise sell help)",
    raw: true,
    async run(args) {
      const [sub = "help", ...rest] = args;
      const run = sellCommands[sub];
      if (!run) {
        console.log(SELL_USAGE);
        return;
      }
      await run(rest);
    },
  },
});

export async function main(argv = process.argv.slice(2)) {
  const flags: Flags = { json: argv.includes("--json") };
  const [cmd = "help", ...args] = argv.filter((a) => !a.startsWith("--"));
  const c = commands[cmd === "-h" ? "help" : cmd];
  if (!c) throw new Error(`unknown command ${cmd}; try: callwise help`);
  // `sell` parses its own flags (e.g. --bond 1), so it gets the raw args after its name.
  await c.run(c.raw ? argv.slice(argv.indexOf(cmd) + 1) : args, flags);
}

const isEntry = process.argv[1] && /(?:^|[\\/])(cli|buy)\.ts$/.test(process.argv[1]);
if (isEntry) {
  main().catch((e) => {
    console.error(`error: ${(e as Error).message}`);
    process.exit(1);
  });
}
