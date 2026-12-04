// Prove what can be proven about a call you bought, from the chain alone (no market, no key):
//   commit   keccak256(abi.encode(seller, up, salt)) == getCall(id).commit, sealed before you paid
//   buyer    your EVM address is in the call's buyers on-chain (and isBuyer(id, you))
//   cover    a Covered(id, you, coverPerBuyer) event: your cover is escrowed in the contract
//   reveal   the revealed direction is the one you were sold
//   payout   after settlement: outcome, Chainlink rounds and prices, and the Paid(you, amount) the contract pushed
//
// Two contracts, told apart by the call id: ids from 1000 are on CallEscrow v2 (the current one), smaller ids on v1.
//   v2  start = the first Chainlink round after posting, end = the round in force at expiry; both are proven
//       on-chain at settlement, so the start is unknown (shown as pending) until then. No round during the call: VOID.
//   v1  start = the round in force at posting, end = the first round at/after expiry (or the latest one).
import { hashscan } from "./config.ts";
import { TOPIC, TOPIC_V1, commitOf, contractForCall, escrowIface, liveChain, topicAddr, topicUint, versionOf, type Chain, type ContractRef, type Log, type OnchainCall } from "./chain.ts";
import type { Receipt } from "./store.ts";

export type Check = { id: "commit" | "buyer" | "cover" | "reveal" | "payout" | "contract"; ok: boolean | null; label: string; detail?: string };

export type VerifyReport = {
  callId: string;
  contract: ContractRef;
  /** 1 = the first CallEscrow (call ids below 1000), 2 = the current one. */
  version: 1 | 2;
  you: string | null;
  seller: string;
  state: "sealed" | "awaiting reveal" | "revealed" | "settled" | "unrevealed past deadline";
  sold: { up: boolean; salt: string | null } | null;
  revealed: boolean;
  up: boolean | null;
  outcome: OnchainCall["outcome"];
  /** null on v2 until settlement, and for a call settled with no start round (VOID with no round, or no reveal). */
  start: { round: string; price: number } | null;
  end: { round: string; price: number } | null;
  /** Why a v2 call has no start round, once settled. */
  startNote: string | null;
  expiry: number;
  revealDeadline: number;
  coverHbar: number;
  bondHbar: number;
  payout: { expectedHbar: number; paidHbar: number | null; tx: string | null; owedHbar: number | null } | null;
  checks: Check[];
  links: { contract: string; settle: string | null; payout: string | null; payment: string | null; cover: string | null };
};

const hbar = (t: bigint) => Number(t) / 1e8;
const usd = (p: bigint) => Number(p) / 1e8;
const nowS = () => Math.floor(Date.now() / 1000);
const WEEK = 7 * 24 * 3600 - 60;
const mirrorTxId = (tx: string) => (tx.includes("@") ? tx.replace("@", "-").replace(/\.(\d+)$/, "-$1") : tx);
const evmTx = (tx: string | null | undefined) => (tx && /^0x[0-9a-f]{64}$/i.test(tx) ? tx : null);

/** getCall reverted (UnknownCall): the id is past the contract's last call. */
export function isUnknownCall(e: unknown): boolean {
  const err = e as { code?: string; revert?: { name?: string }; shortMessage?: string; message?: string };
  return err?.code === "CALL_EXCEPTION" || err?.revert?.name === "UnknownCall" || /UnknownCall|execution reverted/.test(`${err?.shortMessage ?? ""} ${err?.message ?? ""}`);
}

/** The commit check on its own: does (seller, up, salt) hash to the on-chain commit? */
export function checkCommit(onchain: Pick<OnchainCall, "seller" | "commit">, sold: { up: boolean; salt: string | null | undefined }): Check {
  if (!sold.salt) return { id: "commit", ok: null, label: "sealed call matches what you got", detail: "the market did not give you the salt; this becomes checkable at the reveal" };
  let mine: string;
  try {
    mine = commitOf(onchain.seller, sold.up, sold.salt).toLowerCase();
  } catch (e) {
    return { id: "commit", ok: false, label: "sealed call matches what you got", detail: `bad salt: ${(e as Error).message.slice(0, 80)}` };
  }
  const ok = mine === onchain.commit.toLowerCase();
  return {
    id: "commit",
    ok,
    label: ok ? "the call you got is the one sealed before you paid" : "the call you got does NOT match the sealed commit",
    detail: ok ? `keccak256(seller, ${sold.up ? "up" : "down"}, salt) = ${onchain.commit}` : `expected ${onchain.commit}, got ${mine}`,
  };
}

function stateOf(c: OnchainCall, t: number): VerifyReport["state"] {
  if (c.outcome !== "OPEN") return "settled";
  if (c.revealed) return "revealed";
  if (t < c.expiry) return "sealed";
  if (t < c.revealDeadline) return "awaiting reveal";
  return "unrevealed past deadline";
}

const expectedPayout = (c: OnchainCall) => (c.outcome === "MISS" ? c.coverPerBuyer + c.bondPerBuyer : c.outcome === "VOID" ? c.coverPerBuyer : 0n);

async function coverEvent(chain: Chain, c: OnchainCall, you: string, coverTx: string | null): Promise<{ log: Log | null; where: string }> {
  const match = (l: Log) => l.topics[0] === TOPIC.Covered && l.topics[1] === topicUint(c.id) && l.topics[2] === topicAddr(you);
  const h = evmTx(coverTx);
  if (h) {
    const logs = await chain.receiptLogs(h).catch(() => null);
    if (logs) return { log: logs.find(match) ?? null, where: "cover tx receipt" };
  }
  const logs = await chain.logs({ topic0: TOPIC.Covered, topic1: topicUint(c.id), topic2: topicAddr(you), from: c.postedAt - 60, to: Math.min(c.buyDeadline + 600, c.postedAt + WEEK) });
  return { log: logs.find(match) ?? null, where: "mirror node" };
}

async function settlement(chain: Chain, c: OnchainCall): Promise<{ tx: string; timestamp?: string; logs: Log[] } | null> {
  const from = c.expiry;
  const to = Math.min(nowS() + 60, from + WEEK);
  const settled = (chain.version ?? versionOf(chain.contract)) === 1 ? TOPIC_V1.Settled : TOPIC.Settled; // the event differs by version
  const s = (await chain.logs({ topic0: settled, topic1: topicUint(c.id), from, to })).find((l) => l.topics[1] === topicUint(c.id));
  if (!s) return null;
  const logs = s.timestamp ? await chain.logsAt(s.timestamp) : ((await chain.receiptLogs(s.txHash)) ?? []);
  return { tx: s.txHash, timestamp: s.timestamp, logs };
}

export type VerifyOptions = {
  chain?: Chain;
  contract?: ContractRef;
  /** Your EVM address (from the receipt, the env account or the local wallet). */
  you?: string | null;
  receipt?: Receipt | null;
  /** What the market said right after payment, if there is no receipt yet. */
  sold?: { up: boolean; salt: string | null; sellerEvm?: string | null };
  coverTx?: string | null;
  paymentTx?: string | null;
  /** Retry state reads this many times (hashio can lag a few seconds right after the cover). */
  retries?: number;
};

/** Verify one call against the chain. Works with a receipt (full checks) or without (public facts only). */
export async function verifyCall(callId: string, o: VerifyOptions = {}): Promise<VerifyReport> {
  // The call id decides the contract: a v1 receipt (or a v1 id with no receipt) is checked against v1 even after
  // ENS moved to v2, and a v2 id is never looked up on v1.
  const named = o.receipt?.contract ?? o.contract ?? o.chain?.contract;
  const chain = o.chain ?? liveChain(contractForCall(callId, named));
  const version = chain.version ?? versionOf(chain.contract);
  const you = (o.you ?? o.receipt?.buyerEvm ?? null)?.toLowerCase() ?? null;
  const sold = o.sold ?? (o.receipt ? { up: o.receipt.up, salt: o.receipt.salt, sellerEvm: o.receipt.sellerEvm } : null);
  const coverTx = o.coverTx ?? o.receipt?.coverTx ?? null;
  const paymentTx = o.paymentTx ?? o.receipt?.paymentTx ?? null;
  const t = nowS();

  let c: OnchainCall;
  try {
    c = await chain.getCall(String(callId));
  } catch (e) {
    if (isUnknownCall(e)) throw new Error(`no call #${callId} on CallEscrow v1 or v2`);
    throw e;
  }
  const checks: Check[] = [];

  if (sold) {
    checks.push(checkCommit(c, sold));
    if (sold.sellerEvm && sold.sellerEvm.toLowerCase() !== c.seller) checks.push({ id: "commit", ok: false, label: "the market named a different seller than the chain", detail: `market ${sold.sellerEvm}, chain ${c.seller}` });
  }

  if (you) {
    let isB = c.buyers.includes(you) && (await chain.isBuyer(c.id, you));
    for (let i = 0; !isB && i < (o.retries ?? 0); i++) {
      await new Promise((r) => setTimeout(r, 3000));
      c = await chain.getCall(String(callId));
      isB = c.buyers.includes(you) && (await chain.isBuyer(c.id, you));
    }
    checks.push({ id: "buyer", ok: isB, label: isB ? "you are a buyer of this call on-chain" : "your address is NOT among this call's buyers on-chain", detail: `${you}; buyers ${c.buyers.length}/${c.maxBuyers}` });
    if (isB || sold) {
      let cov = await coverEvent(chain, c, you, coverTx).catch((e) => ({ log: null, where: `error: ${(e as Error).message.slice(0, 60)}` }));
      for (let i = 0; !cov.log && i < (o.retries ?? 0); i++) {
        await new Promise((r) => setTimeout(r, 3000));
        cov = await coverEvent(chain, c, you, coverTx).catch(() => cov);
      }
      const amt = cov.log ? BigInt(escrowIface.decodeEventLog("Covered", cov.log.data, cov.log.topics).amount) : null;
      const ok = amt !== null && amt === c.coverPerBuyer;
      checks.push({
        id: "cover",
        ok: cov.log ? ok : isB ? null : false,
        label: ok ? `your ${hbar(c.coverPerBuyer)} HBAR cover ${c.outcome === "OPEN" ? "is" : "was"} escrowed in the contract` : cov.log ? "the escrowed cover is not the call's coverPerBuyer" : "no Covered event found for you yet",
        detail: cov.log ? `Covered(${c.id}, you, ${hbar(amt!)} HBAR) via ${cov.where}` : cov.where,
      });
    }
  }

  const state = stateOf(c, t);
  if (c.revealed && sold) {
    const ok = c.up === sold.up;
    checks.push({ id: "reveal", ok, label: ok ? `the revealed direction (${c.up ? "UP" : "DOWN"}) is the one you were sold` : `the revealed direction (${c.up ? "UP" : "DOWN"}) is NOT what you were sold` });
  } else if (c.revealed) {
    checks.push({ id: "reveal", ok: true, label: `revealed ${c.up ? "UP" : "DOWN"} on-chain (the contract checked it against the sealed commit)` });
  } else if (state === "unrevealed past deadline") {
    checks.push({ id: "reveal", ok: true, label: "never revealed by the deadline: the contract settles it as a MISS (buyers paid)" });
  }

  let payout: VerifyReport["payout"] = null;
  let settleLink: string | null = null;
  let payoutLink: string | null = null;
  if (c.outcome !== "OPEN") {
    const s = await settlement(chain, c).catch(() => null);
    settleLink = s ? hashscan.tx(s.timestamp ?? s.tx) : null;
    if (you && c.buyers.includes(you)) {
      const exp = expectedPayout(c);
      const paid = s?.logs.filter((l) => l.topics[0] === TOPIC.Paid && l.topics[1] === topicAddr(you)) ?? [];
      const owed = s?.logs.filter((l) => l.topics[0] === TOPIC.Owed && l.topics[1] === topicAddr(you)) ?? [];
      const sum = (ls: Log[]) => ls.reduce((a, l) => a + BigInt(escrowIface.decodeEventLog(l.topics[0] === TOPIC.Paid ? "Paid" : "Owed", l.data, l.topics).amount), 0n);
      const paidT = s ? sum(paid) : null;
      const owedT = s ? sum(owed) : null;
      payout = { expectedHbar: hbar(exp), paidHbar: paidT === null ? null : hbar(paidT), owedHbar: owedT ? hbar(owedT) : null, tx: s?.tx ?? null };
      if (paidT !== null && paidT > 0n) payoutLink = settleLink;
      const ok = !s ? null : paidT === exp || (owedT ?? 0n) + (paidT ?? 0n) === exp;
      checks.push({
        id: "payout",
        ok,
        label: !s
          ? "settlement tx not found in the mirror node yet"
          : exp === 0n
            ? `${c.outcome}: nothing owed to you, nothing paid${paidT ? ` (but ${hbar(paidT!)} HBAR was)` : ""}`
            : owedT
              ? `${c.outcome}: ${hbar(owedT)} HBAR parked for you in the contract (call withdrawOwed)`
              : paidT === exp
                ? `${c.outcome}: the contract paid you ${hbar(exp)} HBAR`
                : `${c.outcome}: expected ${hbar(exp)} HBAR to you, found ${hbar(paidT ?? 0n)}`,
      });
    }
  }

  return {
    callId: c.id,
    contract: chain.contract,
    version,
    you,
    seller: c.seller,
    state,
    sold: sold ? { up: sold.up, salt: sold.salt } : null,
    revealed: c.revealed,
    up: c.revealed ? c.up : null,
    outcome: c.outcome,
    start: c.startRound !== 0n ? { round: c.startRound.toString(), price: usd(c.startPrice) } : null,
    end: c.outcome !== "OPEN" ? { round: c.endRound.toString(), price: usd(c.endPrice) } : null,
    startNote: c.startRound !== 0n || c.outcome === "OPEN" ? null : c.endRound === 0n ? "settled without a reveal" : "no Chainlink round landed during the call",
    expiry: c.expiry,
    revealDeadline: c.revealDeadline,
    coverHbar: hbar(c.coverPerBuyer),
    bondHbar: hbar(c.bondPerBuyer),
    payout,
    checks,
    links: {
      contract: hashscan.contract(chain.contract.contractId),
      settle: settleLink,
      payout: payoutLink,
      payment: paymentTx ? hashscan.tx(mirrorTxId(paymentTx)) : null,
      cover: evmTx(coverTx) ? hashscan.tx(coverTx!) : null,
    },
  };
}

/** Chainlink proxy round ids are phase-encoded: (phase << 64) | aggregatorRound. */
export const roundLabel = (id: string) => {
  const n = BigInt(id);
  return n === 0n ? "-" : `${id} (phase ${n >> 64n}, round ${n & ((1n << 64n) - 1n)})`;
};

const mark = (ok: boolean | null) => (ok === true ? "✓" : ok === false ? "✗" : "?");

/** Human-readable checklist. */
export function formatReport(r: VerifyReport): string {
  const L: string[] = [];
  const dir = r.up === null ? (r.sold ? `${r.sold.up ? "UP" : "DOWN"} (sold; not yet revealed)` : "direction hidden until reveal") : r.up ? "UP" : "DOWN";
  L.push(`call #${r.callId}  ${dir}  state: ${r.state}${r.outcome !== "OPEN" ? `  outcome: ${r.outcome}` : ""}`);
  for (const c of r.checks) L.push(`  ${mark(c.ok)} ${c.label}${c.detail ? `\n      ${c.detail}` : ""}`);
  if (r.start) L.push(`  start  HBAR/USD ${r.start.price}  Chainlink round ${roundLabel(r.start.round)}${r.version === 2 ? "  (first round after posting)" : ""}`);
  else L.push(`  start  ${r.startNote ? `- (${r.startNote})` : "pending: the first Chainlink round after posting, proven on-chain at settlement"}`);
  if (r.end) L.push(r.end.round === "0" ? "  end    - (settled without a reveal)" : `  end    HBAR/USD ${r.end.price}  Chainlink round ${roundLabel(r.end.round)}${r.version === 2 ? "  (in force at expiry)" : ""}`);
  else L.push(`  expiry ${new Date(r.expiry * 1000).toISOString()}  reveal by ${new Date(r.revealDeadline * 1000).toISOString()}`);
  if (r.links.payment) L.push(`  payment  ${r.links.payment}`);
  if (r.links.cover) L.push(`  cover    ${r.links.cover}`);
  if (r.links.settle) L.push(`  settle   ${r.links.settle}`);
  L.push(`  contract ${r.links.contract}${r.version === 1 ? "  (CallEscrow v1, retired)" : ""}`);
  return L.join("\n");
}

/** True when no check failed (unknowns are not failures). */
export const allPassed = (r: VerifyReport) => r.checks.every((c) => c.ok !== false);
