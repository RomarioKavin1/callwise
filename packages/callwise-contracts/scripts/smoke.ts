/**
 * Live smoke test of CallEscrow v2 on Hedera testnet, in two stages (the shortest horizon v2 allows is 30 min).
 *
 *   tsx scripts/smoke.ts            stage 1: momo posts a call (horizon 30 min, cover 0.6, bond 0.6, 1 buyer slot,
 *                                   + 0.1 listing fee); the market covers for CW_BUYER_EVM; then the rejected paths
 *                                   are sent ON-CHAIN (reverted txs, fee charged): an early reveal with the right
 *                                   salt, an early settle, a 60 s horizon, a dust bond, a non-market cover.
 *   tsx scripts/smoke.ts finish     stage 2, after expiry: reveal, find the start and end rounds on the live feed,
 *                                   settle, and write SMOKE.md with every tx, the outcome and the payouts.
 *
 * State between the stages (the salt included) is in .state/smoke.json (gitignored, mode 600).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ethers } from "ethers";
import {
  callEscrow,
  commitOf,
  getCall,
  getSellerStats,
  hashscanContract,
  hbarToTinybar,
  loadDeployment,
  postValueTinybar,
  tinybarToHbar,
  tinybarToWeibar,
  TESTNET,
} from "../src/index.ts";
import { PKG, iface, need, provider, txInfo, walletFromEnv, type TxInfo } from "./common.ts";

// The settle-path search lives with the market (and is copied into the kit). Loaded by URL: it is outside this package.
type Round = { roundId: bigint; updatedAt: number; answer?: bigint };
type Plan =
  | { kind: "wait"; reason: string }
  | { kind: "stuck"; reason: string }
  | { kind: "void"; endRound: bigint; end: Round }
  | { kind: "price"; startRound: bigint; endRound: bigint; start: Round; end: Round };
const { planSettle } = (await import(new URL("../../../apps/callwise-market/src/settlePath.ts", import.meta.url).href)) as {
  planSettle(call: { postedAt: number; expiry: number }, now: number, latest: Round, get: (id: bigint) => Promise<Round | null>): Promise<Plan>;
};

const dep = loadDeployment();
const momo = walletFromEnv("CW_MOMO_KEY");
const market = walletFromEnv("CW_MARKET_KEY");
const buyerW = walletFromEnv("CW_BUYER_KEY"); // used only to prove a non-market cover is rejected
const buyerEvm = ethers.getAddress(need("CW_BUYER_EVM"));
if (ethers.getAddress(market.address) !== ethers.getAddress(dep.market)) throw new Error("CW_MARKET_KEY is not the deployed market");

const HORIZON = 1800; // MIN_HORIZON
const COVER = hbarToTinybar("0.6");
const BOND = hbarToTinybar("0.6"); // minBond
const MAXB = 1;
const LISTING = BigInt(dep.listingFee);
const STATE = join(PKG, ".state/smoke.json");
const GAS_CAP = 1_500_000n;

type Row = { step: string; tx: TxInfo };
type State = { id: string; up: boolean; salt: string; nextIdBefore: string; rows: Row[]; before: Record<string, string> };

const rows: Row[] = [];
const feed = new ethers.Contract(
  TESTNET.chainlinkHbarUsd,
  [
    "function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)",
    "function getRoundData(uint80) view returns (uint80,int256,uint256,uint256,uint80)",
  ],
  provider,
);
const toRound = (r: any): Round => ({ roundId: BigInt(r[0]), answer: BigInt(r[1]), updatedAt: Number(r[3]) });
const getRound = async (id: bigint): Promise<Round | null> => {
  try {
    const r = toRound(await feed.getRoundData(id));
    return r.updatedAt === 0 ? null : r;
  } catch {
    return null;
  }
};

async function sent(step: string, p: Promise<ethers.ContractTransactionResponse>, expectRevert = false): Promise<TxInfo> {
  const tx = await p;
  try {
    await tx.wait();
  } catch (e: any) {
    if (!expectRevert) throw e;
  }
  const info = await txInfo(tx.hash);
  if (expectRevert !== (info.status === "REVERTED")) throw new Error(`${step}: expected ${expectRevert ? "revert" : "success"}, got ${info.result} ${info.revert ?? ""}`);
  rows.push({ step, tx: info });
  console.log(`  ${step}: ${info.status}${info.revert ? " " + info.revert : ""} ${info.link} (fee ${info.feeHbar} HBAR)`);
  return info;
}

const balTiny = async (addr: string) => (await provider.getBalance(addr)) / 10_000_000_000n; // weibar -> tinybar
const now = () => Math.floor(Date.now() / 1000);
const accounts = { momo: momo.address, market: market.address, buyer: buyerEvm };
const esc = callEscrow(momo, dep);
const escMarket = callEscrow(market, dep);
const escBuyer = callEscrow(buyerW, dep);
const fmtPrice = (p: bigint) => (Number(p) / 1e8).toFixed(8);
const roundLabel = (r: bigint) => (r === 0n ? "-" : `\`${r}\` (phase ${r >> 64n}, round ${r & ((1n << 64n) - 1n)})`);

if (process.argv[2] !== "finish") {
  // ------------------------------------------------------------ stage 1
  const before: Record<string, string> = {};
  for (const [k, a] of Object.entries(accounts)) before[k] = (await balTiny(a)).toString();
  const up = Math.random() < 0.5;
  const salt = ethers.hexlify(ethers.randomBytes(32));
  const commit = commitOf(momo.address, up, salt);
  if (commit !== (await esc.commitOf(momo.address, up, salt))) throw new Error("commitOf mismatch TS vs contract");
  const nextIdBefore: bigint = await esc.nextCallId();
  if (nextIdBefore < 1000n) throw new Error("v2 ids must start at 1000");
  console.log("contract", dep.address, dep.contractId, "next call id", nextIdBefore);

  const postValue = postValueTinybar(BOND, MAXB, LISTING);
  const post = await sent(`postCall (momo, 0.6 bond x${MAXB} + 0.1 fee = ${tinybarToHbar(postValue)} HBAR, horizon 30 min)`, esc.postCall(commit, HORIZON, COVER, BOND, MAXB, { value: tinybarToWeibar(postValue) }));
  const rc = await provider.getTransactionReceipt(post.hash);
  const posted = rc!.logs.map((l) => { try { return iface.parseLog(l); } catch { return null; } }).find((l) => l?.name === "Posted")!;
  const id = posted.args.id as bigint;
  if (id !== nextIdBefore) throw new Error(`posted id ${id} != nextCallId ${nextIdBefore}`);
  mkdirSync(join(PKG, ".state"), { recursive: true });
  const save = () => writeFileSync(STATE, JSON.stringify({ id: id.toString(), up, salt, nextIdBefore: nextIdBefore.toString(), rows, before } satisfies State, null, 2), { mode: 0o600 });
  save();
  const call = await getCall(esc, id);
  console.log(`  call #${id} postedAt ${call.postedAt} expiry ${call.expiry}; startRound ${call.startRound} (unknown until settlement)`);

  await sent("cover (market, for CW_BUYER_EVM, 0.6 HBAR)", escMarket.cover(id, buyerEvm, { value: tinybarToWeibar(COVER) }));
  save();

  // Rejected paths, sent on-chain with an explicit gasLimit so nothing is simulated away (Hedera bills >= 80 % of it).
  await sent("REJECT reveal before expiry (right direction and salt)", esc.reveal(id, up, salt, { gasLimit: 60_000 }), true);
  await sent("REJECT reveal before expiry by another account holding the salt", escBuyer.reveal(id, up, salt, { gasLimit: 60_000 }), true);
  await sent("REJECT settle before expiry", esc.settle(id, 0, 0, { gasLimit: 60_000 }), true);
  await sent("REJECT postCall with a 60 s horizon", esc.postCall(commit, 60, COVER, BOND, MAXB, { value: tinybarToWeibar(postValue), gasLimit: 80_000 }), true);
  await sent("REJECT postCall with a 1-tinybar bond", esc.postCall(commit, HORIZON, COVER, 1n, MAXB, { value: tinybarToWeibar(1n + LISTING), gasLimit: 80_000 }), true);
  await sent("REJECT cover from a non-market account (buyer direct)", escBuyer.cover(id, buyerEvm, { value: tinybarToWeibar(COVER), gasLimit: 60_000 }), true);
  save();
  if ((await getCall(esc, id)).revealed) throw new Error("call must still be sealed");
  console.log(`\nstage 1 done. Call #${id} expires ${new Date(call.expiry * 1000).toISOString()}. Then run: tsx scripts/smoke.ts finish`);
  process.exit(0);
}

// ------------------------------------------------------------ stage 2
if (!existsSync(STATE)) throw new Error("run stage 1 first");
const st = JSON.parse(readFileSync(STATE, "utf8")) as State;
rows.push(...st.rows);
const id = BigInt(st.id);
let call = await getCall(esc, id);
if (now() < call.expiry + 15) throw new Error(`call #${id} expires in ${call.expiry - now()}s; run this at least 15 s after that`);
if (call.outcome === "OPEN" && !call.revealed) await sent(`reveal after expiry (${st.up ? "UP" : "DOWN"})`, esc.reveal(id, st.up, st.salt, { gasLimit: 100_000 }));
call = await getCall(esc, id);
let pathNote = "already settled";
if (call.outcome === "OPEN") {
  const plan = await planSettle(call, now(), toRound(await feed.latestRoundData()), getRound);
  if (plan.kind === "wait" || plan.kind === "stuck") throw new Error(`cannot settle: ${plan.kind} (${plan.reason})`);
  const startRound = plan.kind === "price" ? plan.startRound : 0n;
  pathNote =
    plan.kind === "void"
      ? `\`settle(${id}, 0, ${plan.endRound})\`: the round in force at expiry (updatedAt ${plan.end.updatedAt}) is not after postedAt (${call.postedAt}), so no round landed during the call`
      : `\`settle(${id}, ${plan.startRound}, ${plan.endRound})\`: start = first round after postedAt (updatedAt ${plan.start.updatedAt}, +${plan.start.updatedAt - call.postedAt}s), end = last round at or before expiry (updatedAt ${plan.end.updatedAt}, ${call.expiry - plan.end.updatedAt}s before expiry)`;
  // A wrong end round (the feed's first round ever) must be rejected on-chain before the right ones are accepted.
  await sent("REJECT settle with a wrong end round", esc.settle(id, startRound, (plan.endRound >> 64n << 64n) | 1n, { gasLimit: 200_000 }), true);
  // The gas limit the market and the kit use: estimate + 15 % + 90k head-room (the contract wants PAYOUT_GAS left
  // before each push, which a "gas used" estimate does not include), capped at 1.5M.
  const est = await esc.settle.estimateGas(id, startRound, plan.endRound);
  const want = (est * 115n) / 100n + 90_000n;
  console.log(`  settle gas estimate ${est}, limit ${want > GAS_CAP ? GAS_CAP : want}`);
  await sent("settle (start and end rounds proven on-chain)", esc.settle(id, startRound, plan.endRound, { gasLimit: want > GAS_CAP ? GAS_CAP : want }));
  call = await getCall(esc, id);
}

const settleTx = rows[rows.length - 1].tx;
const src = await provider.getTransactionReceipt(settleTx.hash);
const paid = src!.logs
  .map((l) => { try { return iface.parseLog(l); } catch { return null; } })
  .filter((l) => l && (l.name === "Paid" || l.name === "Owed"))
  .map((l) => ({ event: l!.name, to: l!.args.to as string, amount: l!.args.amount as bigint }));
const stats = await getSellerStats(esc, momo.address);
const totalFees = rows.reduce((s, r) => s + r.tx.feeHbar, 0);
const nameOf = (a: string) => Object.entries(accounts).find(([, v]) => ethers.getAddress(v) === ethers.getAddress(a))?.[0] ?? a;

const md: string[] = [];
const out = (s = "") => {
  console.log(s);
  md.push(s);
};
out(`# CallEscrow v2 live smoke test (Hedera testnet)`);
out();
out(`Run ${new Date().toISOString()} by \`scripts/smoke.ts\` (two stages, 30 min apart). Contract [\`${dep.contractId}\`](${hashscanContract(dep.contractId)}) (\`${dep.address}\`), [deploy tx](${dep.deployTxLink}), listing fee ${tinybarToHbar(LISTING)} HBAR, min bond ${tinybarToHbar(BigInt(dep.minBond ?? 0))} HBAR, market \`${dep.market}\`. The v1 run is in [SMOKE-v1.md](SMOKE-v1.md).`);
out();
out(`Call **#${id}** (\`nextCallId()\` was ${st.nextIdBefore} before the post: v2 ids start at 1000): seller momo \`${momo.address}\`, horizon ${HORIZON} s, cover ${tinybarToHbar(COVER)} HBAR, bond ${tinybarToHbar(BOND)} HBAR per buyer, maxBuyers ${MAXB}, sealed direction **${st.up ? "UP" : "DOWN"}**.`);
out();
out(`| Step | Result | Gas used / limit | Fee (HBAR) | Tx |`);
out(`|---|---|---|---|---|`);
for (const r of rows) out(`| ${r.step} | ${r.tx.status}${r.tx.revert ? " `" + r.tx.revert + "`" : ""} | ${r.tx.gasUsed} / ${r.tx.gasLimit} | ${r.tx.feeHbar.toFixed(4)} | [${r.tx.consensus}](${r.tx.link}) |`);
out();
out(`## Outcome: **${call.outcome}**`);
out();
out(`- Posted at ${call.postedAt}, expiry ${call.expiry}. Settled with ${pathNote}.`);
out(`- Start: round ${roundLabel(call.startRound)}${call.startRound ? `, price ${fmtPrice(call.startPrice)} USD` : " (none: no round during the call)"}.`);
out(`- End: round ${roundLabel(call.endRound)}, price ${fmtPrice(call.endPrice)} USD.`);
out(`- Payouts (events of the settle tx, tinybar inside the EVM):`);
for (const p of paid) out(`  - ${p.event} ${nameOf(p.to)} \`${p.to}\`: ${tinybarToHbar(p.amount)} HBAR`);
out(`- momo sellerStats on v2: posted ${stats.posted}, hits ${stats.hits}, misses ${stats.misses}, voids ${stats.voids}, unrevealed ${stats.unrevealed}, earned ${tinybarToHbar(stats.earned)}, slashed ${tinybarToHbar(stats.slashed)} HBAR.`);
out(`- Market fees accrued in the contract: ${tinybarToHbar(await esc.marketFees())} HBAR.`);
out();
out(`## Balance changes (HBAR, includes all fees)`);
out();
for (const [k, a] of Object.entries(accounts)) out(`- ${k}: ${tinybarToHbar((await balTiny(a)) - BigInt(st.before[k]))}`);
out(`- Total tx fees in this run: ${totalFees.toFixed(4)} HBAR. Reverted txs are charged too (at least 80 % of their gas limit).`);
out();
out(`## Notes`);
out();
out(`- The rejected paths are real reverted transactions on chain (decoded from the mirror node's \`error_message\`), not \`eth_call\` simulations.`);
out(`- \`reveal\` before expiry reverts \`NotYet()\` even with the right direction and salt, for the seller and for anyone else holding the salt.`);
out(`- The start price is not known at posting: \`getCall\` shows \`startRound = 0\` until settlement, where the first round after \`postedAt\` is proven.`);
out(`- HIT, MISS, VOID, MISS-by-no-reveal, the round proofs, phase boundaries and the audit's attacks are covered with exact amounts in \`contracts/test\` (57 Foundry tests).`);
writeFileSync(join(PKG, "SMOKE.md"), md.join("\n") + "\n");
console.log("\nwrote SMOKE.md");
