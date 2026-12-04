// Live E2E on Hedera testnet (DEMO horizon, default 1800 s: the shortest CallEscrow v2 accepts, so a run takes ~35 min). Don't run while the deployed service shares this state.
//   1. momo posts a sealed call   2. CW_BUYER pays 1 HBAR over x402   3. the market covers it
//   4. reveal + settle             5. ledger: buyer revenue (house) and costs   6. ENS stats (if callwise-ens is ready)
// Writes apps/callwise-market/E2E.md with HashScan links.
process.env.CALLWISE_DEMO_HORIZON ||= "1800";
process.env.CALLWISE_AUTOPOST = "0";

const { writeFileSync } = await import("node:fs");
const { join } = await import("node:path");
const { PrivateKey, createClientHederaSigner } = await import("@x402/hedera");
const { ExactHederaScheme } = await import("@x402/hedera/exact/client");
const { wrapFetchWithPayment, x402Client } = await import("@x402/fetch");
const { decodePaymentResponseHeader } = await import("@x402/core/http");
const { APP_DIR, DATA_DIR, HORIZON_S, TESTNET, agent: agentEnv, hashscanTopic, hashscanContract, log } = await import("../src/config.ts");
const { CallwiseAgent } = await import("../src/agent.ts");
const { startApi } = await import("../src/api.ts");
const { Store } = await import("../src/store.ts");
const { evmTxFee, mirror, sdkTxFee, waitFor } = await import("../src/hedera.ts");
const { verifyChain } = await import("../src/ledger.ts");

const PORT = 8791;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const out: string[] = [];
const say = (s: string) => (out.push(s), log(s));
const link = async (id?: string | null) => {
  if (!id) return "n/a";
  const r = await waitFor(() => (id.startsWith("0x") ? evmTxFee(id) : sdkTxFee(id)), id, 120_000).catch(() => null);
  return r ? `[${r.consensus}](https://hashscan.io/testnet/transaction/${r.consensus}) (fee ${Number(r.fee) / 1e8} HBAR)` : id;
};
const balance = async (id: string) => Number((await mirror<any>(`/balances?account.id=${id}`))?.balances?.[0]?.balance ?? 0) / 1e8;

const store = new Store(DATA_DIR);
const agent = new CallwiseAgent(store);
const escrow = agent.escrow();
if (!escrow) throw new Error("contract not deployed");
const buyer = agentEnv("BUYER");
const server = startApi(agent, PORT);
const t0 = Date.now();
const startBal = { market: await balance(agent.market.id), buyer: await balance(buyer.id), momo: await balance(agent.sellers.momo.agent.id) };
const ledgerStart = store.state.ledger.length;

await agent.tick(); // topics, sync, flush
const topics = agent.topics()!;
say(`Market ${agent.market.id}, contract ${escrow.contractId}, topics calls ${topics.calls} / ledger ${topics.ledger}, DEMO horizon ${HORIZON_S}s`);

// 1. momo posts
const call = await agent.post("momo");
say(`1. momo posted call #${call.id}: commit ${call.commit.slice(0, 18)}..., expiry ${new Date(call.expiry * 1000).toISOString()}, start price: the first Chainlink round after posting`);
await agent.books.flush();

// 2. CW_BUYER pays over x402
const signer = createClientHederaSigner(buyer.id, PrivateKey.fromStringECDSA(buyer.key), { network: TESTNET.network });
const client = x402Client.fromConfig({
  schemes: [{ network: TESTNET.network, client: new ExactHederaScheme(signer) }],
  spendControls: { allowedAssets: [{ network: TESTNET.network, asset: "0.0.0", maxAmountPerPayment: "100000000" }] },
});
const paidFetch = wrapFetchWithPayment(fetch, client);
const url = `http://127.0.0.1:${PORT}/calls/${call.id}/buy`;
const unpaid = await fetch(url);
say(`2. unpaid GET -> ${unpaid.status} (x402 PAYMENT-REQUIRED)`);
const res = await paidFetch(url);
const body = (await res.json()) as any;
const pr = res.headers.get("PAYMENT-RESPONSE");
const settleResp = pr ? (decodePaymentResponseHeader(pr) as any) : null;
say(`   paid GET -> ${res.status}: ${JSON.stringify({ callId: body.callId, direction: body.direction, payer: body.payer, payerEvm: body.payerEvm, demo: body.demo, error: body.error })}`);
if (res.status !== 200) throw new Error(`buy failed: ${JSON.stringify(body)}`);

// 3. covered
say(`3. market covered 0.8 HBAR for ${body.payerEvm}: cover tx ${body.coverTx}`);

// 4. reveal + settle (tick until settled)
while (!store.state.calls[call.id].settled || !store.state.calls[call.id].hcs.settle) {
  await sleep(15_000);
  await agent.tick();
  if (Date.now() - t0 > 50 * 60_000) throw new Error("not settled in 50 min");
}
const c = store.state.calls[call.id];
say(`4. call #${c.id} revealed ${c.up ? "UP" : "DOWN"} and settled ${c.outcome!.toUpperCase()} via ${c.settlePath} (start ${c.startPrice ? Number(c.startPrice) / 1e8 : "none: no round during the call"} -> end ${Number(c.endPrice) / 1e8} USD)`);

// 5. let fees reach the mirror, book them, flush the ledger
await sleep(10_000);
await agent.books.bookFees((f) => (f.kind === "evm" ? evmTxFee(f.id) : sdkTxFee(f.id)), { minAgeS: 0, force: true });
await agent.books.flush();
const lines = store.state.ledger.slice(ledgerStart).map((r) => ({ ...JSON.parse(r.json), seq: r.seq }));
// verify the whole ledger chain from the mirror node
await sleep(8000);
const msgs: string[] = [];
let next: string | null = `/topics/${topics.ledger}/messages?limit=100&order=asc`;
while (next) {
  const page: any = await mirror(next.replace(/^\/api\/v1/, ""));
  for (const m of page?.messages ?? []) msgs.push(Buffer.from(m.message, "base64").toString("utf8"));
  next = page?.links?.next ?? null;
}
const chain = verifyChain(msgs);
say(`5. ledger: ${lines.length} new lines this run; mirror-node chain of ${msgs.length} messages verified: ${chain.ok}`);

// 6. ENS
say(c.statsWritten ? `6. ENS stats written for momo: https://sepolia.etherscan.io/tx/${c.ensTx}` : `6. ENS stats not written (callwise-ens not ready for momo yet; the settle loop retries every tick)`);

const stats = (await (await fetch(`http://127.0.0.1:${PORT}/stats`)).json()) as any;
const endBal = { market: await balance(agent.market.id), buyer: await balance(buyer.id), momo: await balance(agent.sellers.momo.agent.id) };
server.close();

const md = [
  "# Callwise market agent: live E2E (Hedera testnet)",
  "",
  `Run ${new Date(t0).toISOString()}, **DEMO horizon ${HORIZON_S} s** (flagged \`demo: true\` in the API and HCS). Generated by \`pnpm --filter callwise-market e2e\`.`,
  "",
  `- Market agent: [${agent.market.id}](https://hashscan.io/testnet/account/${agent.market.id}); contract [${escrow.contractId}](${hashscanContract(escrow.contractId)})`,
  `- HCS topics: calls [${topics.calls}](${hashscanTopic(topics.calls)}), ledger [${topics.ledger}](${hashscanTopic(topics.ledger)})`,
  "",
  "## Steps",
  ...out.map((s) => `- ${s}`),
  "",
  "## Transactions",
  `| Step | HashScan |`,
  `|---|---|`,
  `| momo postCall #${c.id} | ${await link(c.postTx)} |`,
  `| x402 payment, 1 HBAR buyer -> market (facilitator pays the fee) | ${await link(settleResp?.transaction ?? body.paymentTx)} |`,
  `| market cover 0.8 HBAR | ${await link(c.buyers[0]?.coverTx)} |`,
  `| momo reveal | ${await link(c.revealTx)} |`,
  `| market ${c.settlePath} | ${await link(c.settleTx)} |`,
  c.ensTx ? `| ENS stats (Sepolia) | [${c.ensTx.slice(0, 12)}...](https://sepolia.etherscan.io/tx/${c.ensTx}) |` : `| ENS stats | not written (ENS not ready) |`,
  "",
  `Outcome: **${c.outcome!.toUpperCase()}** (call ${c.up ? "up" : "down"}, start ${c.startPrice ? Number(c.startPrice) / 1e8 : "none"}, end ${Number(c.endPrice) / 1e8}).`,
  "",
  "## Ledger lines from this run (`callwise-ledger`, hash-chained)",
  "| n | kind | what | HBAR | counterparty | outside | seq |",
  "|---|---|---|---|---|---|---|",
  ...lines.map((l: any) => `| ${l.n} | ${l.kind} | ${l.what} | ${Number(BigInt(l.amountTinybar)) / 1e8} | ${l.counterparty} | ${l.outside} | ${l.seq ?? "-"} |`),
  "",
  `Mirror-node check: ${msgs.length} ledger messages, chain verified **${chain.ok}**.`,
  "",
  "## Market P&L after the run (`GET /stats`)",
  "```json",
  JSON.stringify({ revenueHbar: stats.revenueHbar, costHbar: stats.costHbar, netHbar: stats.netHbar, outsidePayers: stats.outsidePayers, housePayers: stats.housePayers, byWhat: stats.byWhat }, null, 2),
  "```",
  "",
  "## Balances (mirror node, HBAR)",
  `| account | before | after |`,
  `|---|---|---|`,
  ...(["market", "buyer", "momo"] as const).map((k) => `| ${k} | ${startBal[k]} | ${endBal[k]} |`),
  "",
  "The buyer is a house account (`CW_BUYER`), so its revenue line is `outside: false`. Outside payers are counted separately in `/stats`.",
].join("\n");
writeFileSync(join(APP_DIR, "E2E.md"), md + "\n");
log("wrote E2E.md");
agent.hedera.close();
process.exit(0);
