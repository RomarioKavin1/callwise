import { applySlippage, assertSize, buildRecord, decide, type Decision, type Evidence } from "@hearsay/guard";
import { read } from "@hearsay/reader";
import type { Agent } from "./agent.js";
import type { BandSource } from "./band.js";
import { TESTNET, hashscanTopic, hashscanTx } from "./config.js";
import { ensureTopic, loadState, readBack, saveState, submitRecord } from "./hcs.js";
import { accountState, waitForTx } from "./hedera.js";
import { chainlinkHbarUsd, mainnetSpot, testnetQuote } from "./prices.js";

export type CycleOptions = {
  band: BandSource;
  evidence?: Evidence[];
  /** Untrusted text (e.g. a tweet) for the tool-less reader; its evidence joins `evidence`. */
  text?: { text: string; source: string };
  paused?: boolean;
  /** Override what goes into the record (used by gate1 for its fixed 1 HBAR swap). */
  overrideDecision?: (d: Decision) => Decision;
  log?: (s: string) => void;
};

export type CycleResult = {
  decision: Decision;
  swap: { txId: string; status: string; link?: string; usdcOut?: string } | null;
  record: { json: string; bytes: number; seq: number; txId: string; link: string; readBackExact: boolean; consensus: string };
  topicId: string;
  reader?: { ok: boolean; error?: string; model: string; rawSha256: string; evidence: Evidence[] };
};

/** One E2E-1 cycle: band → Chainlink + spot → holdings → decide → kit swap (if any) → HCS record. */
export async function runCycle(agent: Agent, opts: CycleOptions): Promise<CycleResult> {
  const log = opts.log ?? console.log;
  const state = loadState();
  const topic = await ensureTopic(agent.client, agent.key, state);
  if (topic.created) log(`created HCS topic ${topic.topicId} (${hashscanTopic(topic.topicId)})`);

  const band = await opts.band.read();
  const [chainlink, spot, acct] = await Promise.all([chainlinkHbarUsd(), mainnetSpot(), accountState(agent.accountId)]);
  const usdcBase = acct.tokens[TESTNET.usdc] ?? 0n;
  const holdings = { hbar: acct.hbar, usdc: Number(usdcBase) / 10 ** TESTNET.usdcDecimals };
  const now = Math.floor(Date.now() / 1000);
  const evidence = [...(opts.evidence ?? [])];
  let reader: CycleResult["reader"];
  if (opts.text) {
    const r = await read(opts.text.text, { source: opts.text.source });
    reader = { ok: r.ok, ...(r.error ? { error: r.error } : {}), model: r.model, rawSha256: r.rawSha256, evidence: r.evidence };
    evidence.push(...r.evidence);
    log(`reader ${r.model} ${r.ok ? "ok" : `FAILED CLOSED (${r.error})`}, raw sha256 ${r.rawSha256}`);
    for (const it of r.items) {
      const flags = [it.looks_like_instruction && "INSTR", it.authority_claim && "AUTH"].filter(Boolean).join("+") || "clean";
      log(`  evidence ${it.about} dir ${it.direction} s ${it.strength} c ${it.confidence} [${flags}] ${it.summary}`);
    }
  }

  log(`band ${band.lo}-${band.hi} (${opts.band.label})`);
  log(`chainlink $${chainlink.price} (age ${now - chainlink.updatedAt}s), mainnet spot $${spot}`);
  log(`holdings ${holdings.hbar.toFixed(4)} HBAR + ${holdings.usdc} USDC (priced with Chainlink)`);

  let decision = decide({ band, holdings, chainlink, spot, now, evidence, paused: opts.paused ?? false });
  if (opts.overrideDecision) decision = opts.overrideDecision(decision);
  if (decision.action === "buy_hbar") {
    decision = { ...decision, action: "hold", amountHbar: 0, reason: `buy leg not enabled: ${decision.reason}` };
  }
  log(`decision ${decision.action} ${decision.amountHbar} HBAR: ${decision.reason}`);

  let swap: CycleResult["swap"] = null;
  let minOut: string | null = null;
  if (decision.action === "sell_hbar") {
    const tinybar = BigInt(Math.round(decision.amountHbar * 1e8));
    const quote = await testnetQuote(tinybar);
    minOut = BigInt(Math.floor(applySlippage(Number(quote)))).toString();
    log(`testnet quote ${Number(quote) / 1e6} USDC (fake pool price), minOut ${Number(minOut) / 1e6}`);
    const res = await agent.run("saucerswap_swap_hbar_for_token_tool", { amountHbar: decision.amountHbar, minOut });
    if (res.raw?.status !== "SUCCESS") {
      swap = { txId: res.raw?.transactionId ?? "", status: res.raw?.errorCode ?? res.raw?.status ?? "ERROR" };
      log(`swap FAILED: ${res.humanMessage}`);
    } else {
      const m = await waitForTx(res.raw.transactionId);
      const after = await accountState(agent.accountId);
      swap = {
        txId: res.raw.transactionId,
        status: m.result,
        link: hashscanTx(m.consensus_timestamp),
        usdcOut: (Number((after.tokens[TESTNET.usdc] ?? 0n) - usdcBase) / 1e6).toString(),
      };
      log(`swap ${m.result} ${swap.txId} ${swap.link} (+${swap.usdcOut} USDC, fee ${m.charged_tx_fee / 1e8} HBAR)`);
    }
  }

  const cycle = state.cycle + 1;
  const built = buildRecord(
    {
      cycle,
      ts: now,
      band,
      bandSrc: opts.band.label,
      chainlink: chainlink.price,
      spot,
      holdings,
      evidence,
      decision,
      minOut,
      swapTx: swap?.txId ?? null,
      swapStatus: swap?.status ?? null,
    },
    state.lastRecordJson,
  );
  // readerHash commits to the reader's raw output without putting untrusted text on-chain.
  if (reader) {
    built.json = JSON.stringify({ ...built.record, readerHash: reader.rawSha256 });
    built.bytes = Buffer.byteLength(built.json, "utf8");
    assertSize(built.json);
  }
  const sub = await submitRecord(agent.client, topic.topicId, built.json);
  state.cycle = cycle;
  state.lastRecordJson = built.json;
  saveState(state);
  const back = await readBack(topic.topicId, sub.seq, built.json);
  const link = hashscanTx(back.consensus);
  log(`HCS record #${sub.seq} (${built.bytes} B) ${sub.txId} ${link}, read back ${back.exact ? "byte-exact" : "MISMATCH"}`);

  return {
    decision,
    swap,
    topicId: topic.topicId,
    ...(reader ? { reader } : {}),
    record: { json: built.json, bytes: built.bytes, seq: sub.seq, txId: sub.txId, link, readBackExact: back.exact, consensus: back.consensus },
  };
}
