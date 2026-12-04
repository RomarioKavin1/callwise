// One decision cycle of the house buyer:
//   ENS discovery -> verify ENS stats against the chain (via callwise.proof) -> EV -> buy the best positive-EV
//   open call through callwise-kit -> trade it on SaucerSwap via Agent Kit -> log the decision.
// Before deciding, it closes the positions whose calls have settled (src/positions.ts): measuring only.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { JsonRpcProvider } from "ethers";
import { callEscrow, getSellerStats, loadDeployment } from "callwise-contracts";
import { resolveCallwise } from "callwise-ens";
import { apiBaseFrom, buyCall, buyerEV, getCalls, posteriorP, rankCalls, round4, type Market, type Quote } from "callwise-kit";
import { CFG, TESTNET, buyerAccount, log, type Account } from "./config.ts";
import { decisionBase, logDecision } from "./ledger.ts";
import { chainlinkNow, closeDue, fetchFillSoon, liveDeps, summaryOf, type Position } from "./positions.ts";
import { makeTrader, swapSize } from "./trade.ts";
import { parseProof, verifyStats, type Verified } from "./verify.ts";

type State = { spentHbar: number; bought: Record<string, Position> };
const statePath = () => join(CFG.stateDir, "state.json");
function loadState(): State {
  try {
    return existsSync(statePath()) ? (JSON.parse(readFileSync(statePath(), "utf8")) as State) : { spentHbar: 0, bought: {} };
  } catch {
    return { spentHbar: 0, bought: {} };
  }
}
function saveState(s: State) {
  mkdirSync(CFG.stateDir, { recursive: true });
  writeFileSync(statePath(), JSON.stringify(s, null, 1) + "\n", { mode: 0o600 });
}

const hashio = new JsonRpcProvider(TESTNET.rpc, 296, { staticNetwork: true });
const acctOf = (s: string) => /(0\.0\.\d+)$/.exec(s?.trim() ?? "")?.[1] ?? null;
async function mirrorEvm(kind: "accounts" | "contracts", id: string): Promise<string | null> {
  const r = await fetch(`${TESTNET.mirror}/${kind}/${id}`);
  if (!r.ok) return null;
  const j = (await r.json()) as { evm_address?: string };
  return j.evm_address?.toLowerCase() ?? null;
}

export type SellerCheck = Verified & { label: string; name: string; evm: string | null; contract: string | null; p: number; ev: number; proofSource: string };

export async function checkSellers(cw: Awaited<ReturnType<typeof resolveCallwise>>, tradeEdge: number): Promise<SellerCheck[]> {
  const dep = loadDeployment();
  const out: SellerCheck[] = [];
  for (const s of cw.sellers) {
    const proof = parseProof(s.proof);
    const fallback = parseProof(cw.contract);
    const contractId = proof?.contractId ?? fallback?.contractId ?? dep.contractId;
    const proofSource = proof ? "callwise.proof" : fallback ? "root callwise.contract" : "deployment file (no proof in ENS)";
    const contractEvm = (await mirrorEvm("contracts", contractId)) ?? (contractId === dep.contractId ? dep.address : null);
    const account = acctOf(s.payTo);
    const evm = account ? await mirrorEvm("accounts", account) : null;
    if (!contractEvm || !evm) {
      out.push({ label: s.label, name: s.name, evm, contract: contractId, ok: false, mismatches: [`cannot resolve ${!evm ? "seller account" : "contract"}`], hits: 0, misses: 0, n: 0, wilson: 0, ens: { hits: null, misses: null, wilson: s.wilson }, p: 0.5, ev: buyerEV(0.5, tradeEdge), proofSource });
      continue;
    }
    if (contractEvm.toLowerCase() !== dep.address.toLowerCase()) log(`note: ${s.name} proof points at ${contractId}, not the deployed CallEscrow ${dep.contractId}`);
    const chain = await getSellerStats(callEscrow(hashio, { ...dep, address: contractEvm }), evm);
    const v = verifyStats({ stats: s.stats, wilson: s.wilson }, chain);
    if (!v.ok) log(`ENS vs chain mismatch for ${s.name} (trusting the chain): ${v.mismatches.join("; ")}`);
    const p = posteriorP(v.hits, v.misses);
    out.push({ ...v, label: s.label, name: s.name, evm, contract: contractId, p: round4(p), ev: round4(buyerEV(p, tradeEdge)), proofSource });
  }
  return out;
}

export type CycleOpts = { dryRun: boolean; trade?: boolean };

export async function runCycle(opts: CycleOpts) {
  const st = loadState();
  const tradeEdge = CFG.tradeEdge;
  let acct: Account | null = null;
  try {
    acct = buyerAccount();
  } catch (e) {
    if (!opts.dryRun) throw e;
  }

  // 0. Close settled positions: realised P&L per call, one HCS record each. Never blocks the cycle.
  if (!opts.dryRun && acct) {
    try {
      const closed = await closeDue(st.bought, liveDeps(async (r) => logDecision(r, acct, { dryRun: false })));
      if (closed.length) saveState(st);
      for (const r of closed) log(`closed #${r.id}: ${r.outcome.toUpperCase()}, call ${r.call.pnlHbar} + swap ${r.swap?.pnlHbar ?? 0} = ${r.pnlHbar} HBAR`);
    } catch (e) {
      saveState(st);
      log(`closing positions failed (will retry): ${(e as Error).message.slice(0, 160)}`);
    }
  }
  const sum = summaryOf(st.bought);
  log(`realised P&L over ${sum.positions} closed position(s): swap ${sum.swapPnlHbar}, call ${sum.callPnlHbar}, total ${sum.totalHbar} HBAR`);

  // 1. Discovery: ENS only.
  const cw = await resolveCallwise();
  const sellers = await checkSellers(cw, tradeEdge);
  const api = apiBaseFrom(cw.market.x402) ?? process.env.CALLWISE_API?.replace(/\/+$/, "") ?? null;
  const rec = decisionBase({
    ts: Math.floor(Date.now() / 1000),
    root: cw.root,
    tradeEdge,
    budgetHbar: CFG.budgetHbar,
    spentHbar: st.spentHbar,
    sellers: sellers.map((s) => ({ l: s.label, h: s.hits, m: s.misses, p: s.p, ev: s.ev, ok: s.ok, ...(s.ok ? {} : { mm: s.mismatches.slice(0, 2) }) })),
    dryRun: opts.dryRun,
  });
  const finish = async (why: string) => {
    rec.why = why;
    rec.spentHbar = st.spentHbar; // after this cycle's buy and swap, if any
    const l = await logDecision(rec, acct, { dryRun: opts.dryRun });
    log(`decision: ${why}; logged to ${l.topic ? `HCS ${l.topic} #${l.seq}` : l.file}${l.topicError ? ` (topic: ${l.topicError})` : ""}`);
    return { rec, log: l, sellers };
  };

  if (!api) return finish("no market endpoint in ENS (agent-endpoint[x402]) yet");
  rec.api = cw.market.x402 ? "ens" : "env";
  const market: Market = { api, source: cw.market.x402 ? "ens" : "env", ens: { payTo: acctOf(cw.market.payTo) } as never };

  // 2-3. Open calls from ENS-listed sellers only, ranked by EV from the chain-verified record.
  let calls;
  try {
    calls = await getCalls(market, "open");
  } catch (e) {
    return finish(`market API unreachable: ${(e as Error).message.slice(0, 80)}`);
  }
  const byEvm = new Map(sellers.filter((s) => s.evm).map((s) => [s.evm!, s]));
  const eligible = calls.filter((c) => byEvm.has(c.sellerEvm?.toLowerCase())).map((c) => ({ ...c, seller: byEvm.get(c.sellerEvm.toLowerCase())!.label }));
  const ranked = rankCalls(eligible, sellers, tradeEdge, undefined, acct?.id).filter((q) => !st.bought[q.callId]);
  rec.open = ranked.length;
  const best: Quote | undefined = ranked.find((q) => q.ev > CFG.minEv);
  if (!best) return finish(ranked.length ? `no positive-EV call (best EV ${ranked[0].ev} at p ${ranked[0].p})` : "no open call from an ENS-listed seller");
  rec.pick = { id: best.callId, l: best.seller, p: best.p, ev: best.ev };

  const swapHbar = swapSize();
  const cost = best.priceHbar + (opts.trade === false ? 0 : swapHbar);
  if (st.spentHbar + cost > CFG.budgetHbar) return finish(`budget: spent ${st.spentHbar} + ${cost} > ${CFG.budgetHbar} HBAR`);
  if (opts.dryRun) {
    rec.plan = { buy: best.callId, swapHbar };
    return finish(`dry run: would buy #${best.callId} (${best.seller}, EV ${best.ev}) and swap ${swapHbar} HBAR in the called direction`);
  }

  // 4. Buy through the kit (x402, 1 HBAR).
  const bought = await buyCall(market, best.callId, { accountId: acct!.id, privateKey: acct!.key }, (s) => log(s));
  st.spentHbar = round4(st.spentHbar + best.priceHbar);
  st.bought[best.callId] = { at: rec.ts, up: bought.up, paymentTx: bought.paymentTx, coverTx: bought.coverTx, exp: bought.expiry, priceHbar: best.priceHbar };
  saveState(st);
  rec.buy = { up: bought.up, pay: bought.paymentTx, cover: bought.coverTx, exp: bought.expiry };
  log(`bought #${bought.callId}: ${bought.direction.toUpperCase()} until ${bought.expiryIso}; cover ${bought.links.cover}`);

  // 5. Act on it.
  if (opts.trade !== false) {
    const trader = makeTrader(acct!);
    try {
      const sw = await trader.swap(bought.up);
      rec.swap = { side: sw.side, hbar: sw.amountHbar, st: sw.status, tx: sw.tx ?? null, ...(sw.reason ? { why: String(sw.reason).slice(0, 80) } : {}) };
      st.bought[best.callId].swapTx = sw.tx ?? null;
      if (sw.status === "SUCCESS" && sw.side === "sell_hbar") st.spentHbar = round4(st.spentHbar + sw.amountHbar);
      saveState(st);
      log(`swap ${sw.side} ${sw.amountHbar} HBAR: ${sw.status}${sw.tx ? ` ${sw.tx}` : ""}${sw.reason ? ` (${sw.reason})` : ""}`);
      if (sw.tx) {
        // Measure it: the oracle price now (the entry mark) and the amounts the router really moved.
        const pxIn = await chainlinkNow().catch(() => null);
        const fill = await fetchFillSoon(sw.tx, sw.side);
        st.bought[best.callId].swap = { side: sw.side, tx: sw.tx, pxIn, ...(fill ? { fill } : {}) };
        saveState(st);
        rec.swap.px = pxIn;
        if (fill) Object.assign(rec.swap, { st: fill.status, in: fill.in, inUnit: fill.inUnit, out: fill.out, outUnit: fill.outUnit, fee: fill.feeHbar });
        log(fill ? `swap filled: ${fill.in} ${fill.inUnit} in, ${fill.out} ${fill.outUnit} out, fee ${fill.feeHbar} HBAR` : "swap fill not on the mirror node yet (read again when the position closes)");
      }
    } finally {
      trader.close();
    }
  }
  return finish(`bought #${best.callId} from ${best.seller} (EV ${best.ev})`);
}
