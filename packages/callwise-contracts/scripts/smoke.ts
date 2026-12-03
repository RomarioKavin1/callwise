/**
 * Live smoke test of the deployed CallEscrow on Hedera testnet. Writes SMOKE.md.
 *  1. momo posts a call: horizon 120 s, cover 0.8, bond 0.8, maxBuyers 2 (+ 0.1 listing fee).
 *  2. The market covers for CW_BUYER_EVM.
 *  3. Rejected paths sent ON-CHAIN (reverted txs, fee charged): settle early, non-market cover, wrong-salt reveal.
 *  4. Reveal, wait past expiry, settle (round proof if the feed updated after expiry, else settleAtLatest).
 *  5. Print outcome, payouts, stats and HashScan links.
 */
import { mkdirSync, writeFileSync } from "node:fs";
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
import { PKG, iface, need, provider, sleep, txInfo, walletFromEnv, type TxInfo } from "./common.ts";

const dep = loadDeployment();
const momo = walletFromEnv("CW_MOMO_KEY");
const market = walletFromEnv("CW_MARKET_KEY");
const buyerW = walletFromEnv("CW_BUYER_KEY"); // used only to prove a non-market cover is rejected
const buyerEvm = ethers.getAddress(need("CW_BUYER_EVM"));
if (ethers.getAddress(market.address) !== ethers.getAddress(dep.market)) throw new Error("CW_MARKET_KEY is not the deployed market");

const HORIZON = 120;
const COVER = hbarToTinybar("0.8");
const BOND = hbarToTinybar("0.8");
const MAXB = 2;
const LISTING = BigInt(dep.listingFee);

const md: string[] = [];
const out = (s = "") => {
  console.log(s);
  md.push(s);
};
const rows: { step: string; tx: TxInfo }[] = [];
const feed = new ethers.Contract(
  TESTNET.chainlinkHbarUsd,
  [
    "function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)",
    "function getRoundData(uint80) view returns (uint80,int256,uint256,uint256,uint80)",
  ],
  provider,
);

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

async function balTiny(addr: string): Promise<bigint> {
  return (await provider.getBalance(addr)) / 10_000_000_000n; // weibar -> tinybar
}

const now = () => Math.floor(Date.now() / 1000);
const accounts = { momo: momo.address, market: market.address, buyer: buyerEvm };
const before: Record<string, bigint> = {};
for (const [k, a] of Object.entries(accounts)) before[k] = await balTiny(a);

const esc = callEscrow(momo, dep);
const escMarket = callEscrow(market, dep);
const escBuyer = callEscrow(buyerW, dep);
const up = Math.random() < 0.5;
const salt = ethers.hexlify(ethers.randomBytes(32));
const commit = commitOf(momo.address, up, salt);
if (commit !== (await esc.commitOf(momo.address, up, salt))) throw new Error("commitOf mismatch TS vs contract");

console.log("contract", dep.address, dep.contractId);
// 1. post
const postValue = postValueTinybar(BOND, MAXB, LISTING);
const post = await sent("postCall (momo, 0.8 bond x2 + 0.1 fee = 1.7 HBAR)", esc.postCall(commit, HORIZON, COVER, BOND, MAXB, { value: tinybarToWeibar(postValue) }));
const rc = await provider.getTransactionReceipt(post.hash);
const posted = rc!.logs.map((l) => { try { return iface.parseLog(l); } catch { return null; } }).find((l) => l?.name === "Posted")!;
const id = posted.args.id as bigint;
let call = await getCall(esc, id);
console.log(`  call #${id} expiry ${call.expiry} startRound ${call.startRound} startPrice ${call.startPrice}`);
mkdirSync(join(PKG, ".state"), { recursive: true });
writeFileSync(join(PKG, ".state/smoke.json"), JSON.stringify({ id: id.toString(), up, salt }, null, 2), { mode: 0o600 });

// 2. market covers the buyer
await sent("cover (market, for CW_BUYER_EVM, 0.8 HBAR)", escMarket.cover(id, buyerEvm, { value: tinybarToWeibar(COVER) }));

// 3. rejected paths, on-chain (explicit gasLimit so nothing is simulated away; Hedera charges >= 80% of it)
if (now() >= call.expiry - 5) throw new Error("too slow: cannot prove settle-early any more");
await sent("REJECT settleAtLatest before expiry", esc.settleAtLatest(id, { gasLimit: 60_000 }), true);
await sent("REJECT cover from a non-market account (buyer direct)", escBuyer.cover(id, buyerEvm, { value: tinybarToWeibar(COVER), gasLimit: 60_000 }), true);
await sent("REJECT reveal with a wrong salt", esc.reveal(id, up, ethers.hexlify(ethers.randomBytes(32)), { gasLimit: 60_000 }), true);

// 4. reveal, wait, settle
await sent(`reveal (${up ? "UP" : "DOWN"})`, esc.reveal(id, up, salt));
const wait = call.expiry + 15 - now(); // hashio's eth_call block time lags wall clock
if (wait > 0) {
  console.log(`  waiting ${wait}s for expiry + 15s`);
  await sleep(wait * 1000);
}
const latest = await feed.latestRoundData();
let settlePath: string;
if (Number(latest[3]) < call.expiry) {
  settlePath = "settleAtLatest (no Chainlink round since expiry: the latest round is the price in force)";
  await sent("settleAtLatest", esc.settleAtLatest(id));
} else {
  let rid: bigint = latest[0];
  while (Number((await feed.getRoundData(rid - 1n))[3]) >= call.expiry) rid -= 1n;
  settlePath = `settle(id, ${rid}) (first Chainlink round with updatedAt >= expiry)`;
  await sent("settle (round proof)", esc.settle(id, rid));
}
call = await getCall(esc, id);

// payouts from the settle tx's Paid events
const settleTx = rows[rows.length - 1].tx;
const src = await provider.getTransactionReceipt(settleTx.hash);
const paid = src!.logs
  .map((l) => { try { return iface.parseLog(l); } catch { return null; } })
  .filter((l) => l && (l.name === "Paid" || l.name === "Owed"))
  .map((l) => ({ event: l!.name, to: l!.args.to as string, amount: l!.args.amount as bigint }));
const after: Record<string, bigint> = {};
for (const [k, a] of Object.entries(accounts)) after[k] = await balTiny(a);
const stats = await getSellerStats(esc, momo.address);
const totalFees = rows.reduce((s, r) => s + r.tx.feeHbar, 0);
const nameOf = (a: string) => Object.entries(accounts).find(([, v]) => ethers.getAddress(v) === ethers.getAddress(a))?.[0] ?? a;
const fmtPrice = (p: bigint) => (Number(p) / 1e8).toFixed(8);

out(`# CallEscrow live smoke test (Hedera testnet)`);
out();
out(`Run ${new Date().toISOString()} by \`scripts/smoke.ts\`. Contract [\`${dep.contractId}\`](${hashscanContract(dep.contractId)}) (\`${dep.address}\`), listing fee ${tinybarToHbar(LISTING)} HBAR, market \`${dep.market}\`.`);
out();
out(`Call #${id}: seller momo \`${momo.address}\`, horizon ${HORIZON} s, cover ${tinybarToHbar(COVER)} HBAR, bond ${tinybarToHbar(BOND)} HBAR per buyer, maxBuyers ${MAXB}, sealed direction **${up ? "UP" : "DOWN"}**.`);
out();
out(`| Step | Result | Gas used / limit | Fee (HBAR) | Tx |`);
out(`|---|---|---|---|---|`);
for (const r of rows) out(`| ${r.step} | ${r.tx.status}${r.tx.revert ? " `" + r.tx.revert + "`" : ""} | ${r.tx.gasUsed} / ${r.tx.gasLimit} | ${r.tx.feeHbar.toFixed(4)} | [${r.tx.consensus}](${r.tx.link}) |`);
out();
out(`## Outcome: **${call.outcome}**`);
out();
out(`- Start: round \`${call.startRound}\`, price ${fmtPrice(call.startPrice)} USD.`);
out(`- End: round \`${call.endRound}\`, price ${fmtPrice(call.endPrice)} USD, via ${settlePath}.`);
out(`- Payouts (Paid events, tinybar inside the EVM):`);
for (const p of paid) out(`  - ${p.event} ${nameOf(p.to)} \`${p.to}\`: ${tinybarToHbar(p.amount)} HBAR`);
out(`- momo sellerStats: posted ${stats.posted}, hits ${stats.hits}, misses ${stats.misses}, voids ${stats.voids}, unrevealed ${stats.unrevealed}, earned ${tinybarToHbar(stats.earned)}, slashed ${tinybarToHbar(stats.slashed)} HBAR.`);
out(`- Market fees accrued in the contract: ${tinybarToHbar(await esc.marketFees())} HBAR.`);
out();
out(`## Balance changes (HBAR, includes all fees)`);
out();
for (const k of Object.keys(accounts)) out(`- ${k}: ${tinybarToHbar(after[k] - before[k])}`);
out(`- Total tx fees in this run: ${totalFees.toFixed(4)} HBAR. Reverted txs are charged too (at least 80 % of their gas limit).`);
writeFileSync(join(PKG, "SMOKE.md"), md.join("\n") + "\n");
console.log("\nwrote SMOKE.md");
