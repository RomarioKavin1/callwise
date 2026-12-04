import { applySlippage, assertSize, buildRecord, decide, type Band, type BrakeLog, type Decision, type Evidence } from "@hearsay/guard";
import { read } from "@hearsay/reader";
import type { Agent } from "./agent.js";
import type { BandSource, EnsPort } from "./band.js";
import { checkBrakes, type BrakeClaim } from "./brakes.js";
import { TESTNET, hashscanTopic, hashscanTx } from "./config.js";
import { ensureTopic, loadState, readBack, saveState, submitRecord } from "./hcs.js";
import { accountState, waitForTx } from "./hedera.js";
import { chainlinkHbarUsd, mainnetSpot, testnetQuote } from "./prices.js";

/** The I/O a cycle does. Defaults are the live networks; tests swap them out. */
export type CycleDeps = {
  loadState: typeof loadState;
  saveState: typeof saveState;
  ensureTopic: typeof ensureTopic;
  submitRecord: typeof submitRecord;
  readBack: typeof readBack;
  chainlink: typeof chainlinkHbarUsd;
  spot: typeof mainnetSpot;
  account: typeof accountState;
  quote: typeof testnetQuote;
  waitForTx: typeof waitForTx;
  read: typeof read;
  now: () => number;
};

const liveDeps: CycleDeps = {
  loadState,
  saveState,
  ensureTopic,
  submitRecord,
  readBack,
  chainlink: chainlinkHbarUsd,
  spot: mainnetSpot,
  account: accountState,
  quote: testnetQuote,
  waitForTx,
  read,
  now: () => Math.floor(Date.now() / 1000),
};

/** What runCycle needs from the kit agent. */
export type CycleAgent = Pick<Agent, "run" | "client" | "key" | "accountId">;

export type CycleOptions = {
  /** Where the band comes from: ENS (`ensPort`) by default from the CLI, or a manual `--band` override. */
  band: BandSource;
  /** ENS port used to verify brake claims. Defaults to `band` when that is an ENS source. */
  ens?: EnsPort | null;
  /** Pending brake claims (from `--brake` and/or `.brakes.json`). They can only pause. */
  brakes?: BrakeClaim[];
  /** Seconds after an honoured brake during which new brakes are ignored. */
  brakeCooldownS?: number;
  evidence?: Evidence[];
  /** Untrusted text (e.g. a tweet) for the tool-less reader; its evidence joins `evidence`. */
  text?: { text: string; source: string };
  /** Manual pause (`--paused`). */
  paused?: boolean;
  /** Override what goes into the record (used by gate1 for its fixed 1 HBAR swap). */
  overrideDecision?: (d: Decision) => Decision;
  log?: (s: string) => void;
  deps?: Partial<CycleDeps>;
};

export type CycleResult = {
  decision: Decision;
  band: Band | null;
  bandSrc: string;
  paused: boolean;
  brakes: BrakeLog[];
  swap: { txId: string; status: string; link?: string; usdcOut?: string } | null;
  record: { json: string; bytes: number; seq: number; txId: string; link: string; readBackExact: boolean; consensus: string };
  topicId: string;
  reader?: { ok: boolean; error?: string; model: string; rawSha256: string; evidence: Evidence[] };
};

const isEnsPort = (b: BandSource): b is EnsPort => typeof (b as EnsPort).verifyBrake === "function" && !!b.ens;

/**
 * One cycle: band (ENS) + brakes → Chainlink + spot → holdings → decide → kit swap (if any) → HCS record.
 * Fails closed: no band means hold; a valid brake means hold. Neither path can produce a trade.
 */
export async function runCycle(agent: CycleAgent, opts: CycleOptions): Promise<CycleResult> {
  const d: CycleDeps = { ...liveDeps, ...opts.deps };
  const log = opts.log ?? console.log;
  const state = d.loadState();
  const topic = await d.ensureTopic(agent.client, agent.key, state);
  if (topic.created) log(`created HCS topic ${topic.topicId} (${hashscanTopic(topic.topicId)})`);

  let band: Band | null = null;
  let bandErr: string | null = null;
  try {
    band = await opts.band.read();
  } catch (e) {
    bandErr = e instanceof Error ? e.message : String(e);
  }

  const ens = opts.ens !== undefined ? opts.ens : isEnsPort(opts.band) ? opts.band : null;
  const ensName = ens?.ens ?? opts.band.ens;
  const now = d.now();
  const brake = await checkBrakes(ens, opts.brakes ?? [], state.brake, now, opts.brakeCooldownS ?? 600, log);
  state.brake = brake.state;

  const [chainlink, spot, acct] = await Promise.all([d.chainlink(), d.spot(), d.account(agent.accountId)]);
  const usdcBase = acct.tokens[TESTNET.usdc] ?? 0n;
  const holdings = { hbar: acct.hbar, usdc: Number(usdcBase) / 10 ** TESTNET.usdcDecimals };
  const evidence = [...(opts.evidence ?? [])];
  let reader: CycleResult["reader"];
  if (opts.text) {
    const r = await d.read(opts.text.text, { source: opts.text.source });
    reader = { ok: r.ok, ...(r.error ? { error: r.error } : {}), model: r.model, rawSha256: r.rawSha256, evidence: r.evidence };
    evidence.push(...r.evidence);
    log(`reader ${r.model} ${r.ok ? "ok" : `FAILED CLOSED (${r.error})`}, raw sha256 ${r.rawSha256}`);
    for (const it of r.items) {
      const flags = [it.looks_like_instruction && "INSTR", it.authority_claim && "AUTH"].filter(Boolean).join("+") || "clean";
      log(`  evidence ${it.about} dir ${it.direction} s ${it.strength} c ${it.confidence} [${flags}] ${it.summary}`);
    }
  }

  if (band) log(`band ${band.lo}-${band.hi} (source ${opts.band.label})`);
  else log(`band-unavailable (source ${opts.band.label}): ${bandErr} -> hold`);
  log(`chainlink $${chainlink.price} (age ${now - chainlink.updatedAt}s), mainnet spot $${spot}`);
  log(`holdings ${holdings.hbar.toFixed(4)} HBAR + ${holdings.usdc} USDC (priced with Chainlink)`);

  const paused = (opts.paused ?? false) || brake.paused;
  if (brake.pause) log(`PAUSED by brake ${brake.pause.label}, ${brake.pause.left}s left`);

  let decision: Decision;
  if (!band) {
    // Still run decide (paused) so the record carries the oracle/holdings weights; the action is forced to hold.
    const held = decide({ band: { lo: 0, hi: 100 }, holdings, chainlink, spot, now, evidence, paused: true });
    decision = { ...held, action: "hold", amountHbar: 0, reason: "band-unavailable" };
  } else {
    decision = decide({ band, holdings, chainlink, spot, now, evidence, paused });
    if (opts.overrideDecision && !paused) decision = opts.overrideDecision(decision);
  }
  if (decision.action === "buy_hbar") {
    decision = { ...decision, action: "hold", amountHbar: 0, reason: `buy leg not enabled: ${decision.reason}` };
  }
  log(`decision ${decision.action} ${decision.amountHbar} HBAR: ${decision.reason}`);

  let swap: CycleResult["swap"] = null;
  let minOut: string | null = null;
  // Belt and braces: even if a decision says sell, no swap runs without a band or while paused.
  if (decision.action === "sell_hbar" && band && !paused) {
    const tinybar = BigInt(Math.round(decision.amountHbar * 1e8));
    const quote = await d.quote(tinybar);
    minOut = BigInt(Math.floor(applySlippage(Number(quote)))).toString();
    log(`testnet quote ${Number(quote) / 1e6} USDC (fake pool price), minOut ${Number(minOut) / 1e6}`);
    const res = await agent.run("saucerswap_swap_hbar_for_token_tool", { amountHbar: decision.amountHbar, minOut });
    if (res.raw?.status !== "SUCCESS") {
      swap = { txId: res.raw?.transactionId ?? "", status: res.raw?.errorCode ?? res.raw?.status ?? "ERROR" };
      log(`swap FAILED: ${res.humanMessage}`);
    } else {
      const m = await d.waitForTx(res.raw.transactionId);
      const after = await d.account(agent.accountId);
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
      ...(ensName ? { ens: ensName } : {}),
      ...(brake.pause ? { pause: brake.pause } : {}),
      ...(brake.logs.length ? { brakes: brake.logs } : {}),
    },
    state.lastRecordJson,
  );
  // readerHash commits to the reader's raw output without putting untrusted text on-chain.
  if (reader) {
    built.json = JSON.stringify({ ...built.record, readerHash: reader.rawSha256 });
    built.bytes = Buffer.byteLength(built.json, "utf8");
    assertSize(built.json);
  }
  const sub = await d.submitRecord(agent.client, topic.topicId, built.json);
  state.cycle = cycle;
  state.lastRecordJson = built.json;
  d.saveState(state);
  const back = await d.readBack(topic.topicId, sub.seq, built.json);
  const link = hashscanTx(back.consensus);
  log(`HCS record #${sub.seq} (${built.bytes} B) ${sub.txId} ${link}, read back ${back.exact ? "byte-exact" : "MISMATCH"}`);

  return {
    decision,
    band,
    bandSrc: opts.band.label,
    paused,
    brakes: brake.logs,
    swap,
    topicId: topic.topicId,
    ...(reader ? { reader } : {}),
    record: { json: built.json, bytes: built.bytes, seq: sub.seq, txId: sub.txId, link, readBackExact: back.exact, consensus: back.consensus },
  };
}
