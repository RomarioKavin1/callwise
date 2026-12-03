/**
 * Spike 1: CallEscrow on Hedera testnet reading Chainlink HBAR/USD.
 *   tsx src/escrow.ts deploy   - deploy + unit probes (weibar vs tinybar)
 *   tsx src/escrow.ts open     - post two calls (A, B), buy both from the spike buyer, reveal both
 *   tsx src/escrow.ts settleA  - after expiry: show settle() reverting while no round >= expiry, then settleAtLatest(A)
 *   tsx src/escrow.ts settleB  - once the feed updates after expiry: find the first round >= expiry, settle(B, round)
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PrivateKey } from "@hiero-ledger/sdk";
import { ethers } from "ethers";
import { SPIKES_DIR, TESTNET, evmTxFee, evmWallet, loadState, log, mirror, operator, provider, saveState } from "./common.ts";

type EscrowState = {
  address: string;
  contractId: string;
  deploy: unknown;
  probes: Record<string, unknown>;
  calls: Record<string, { id: number; expiry: number; up: boolean; bps: number; salt: string; txs: Record<string, unknown> }>;
};

const artifact = JSON.parse(readFileSync(join(SPIKES_DIR, "contracts/out/CallEscrow.sol/CallEscrow.json"), "utf8"));
const feed = new ethers.Contract(TESTNET.chainlinkHbarUsd, [
  "function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)",
  "function getRoundData(uint80) view returns (uint80,int256,uint256,uint256,uint80)",
], provider);

const seller = evmWallet(operator().key);
const st = loadState<EscrowState>("escrow") as EscrowState;
st.probes ??= {};
st.calls ??= {};
const save = () => saveState("escrow", st);

const HBAR = ethers.parseEther("1"); // 1 HBAR at the JSON-RPC layer = 1e18 weibar
const TINY = 100_000_000n; // 1 HBAR inside the EVM

function escrow(signer: ethers.Signer = seller) {
  return new ethers.Contract(st.address, artifact.abi, signer);
}
function buyer() {
  const b = loadState<{ key: string }>("buyer");
  if (!b.key) throw new Error("run setup-buyer first");
  return evmWallet(PrivateKey.fromStringECDSA(b.key));
}
async function send(label: string, p: Promise<ethers.ContractTransactionResponse>) {
  const tx = await p;
  const rc = await tx.wait();
  const fee = await evmTxFee(tx.hash);
  log(label, rc?.status === 1 ? "ok" : "FAILED", fee.link, `gas ${fee.gasUsed}/${fee.gasLimit} fee ${fee.feeHbar} HBAR`);
  return { hash: tx.hash, ...fee, logs: rc?.logs.map((l) => { try { const p = escrow().interface.parseLog(l); return p ? `${p.name}(${p.args.join(",")})` : null; } catch { return null; } }).filter(Boolean) };
}
async function revertReason(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "NO REVERT";
  } catch (e: any) {
    const data = e?.data ?? e?.info?.error?.data ?? e?.error?.data;
    if (data && typeof data === "string" && data.length >= 10) {
      try {
        const err = escrow().interface.parseError(data);
        if (err) return `${err.name}(${err.args.join(",")})`;
      } catch {}
    }
    return e?.shortMessage ?? e?.message ?? String(e);
  }
}

async function deploy() {
  if (st.address) return log("already deployed", st.address, st.contractId);
  const f = new ethers.ContractFactory(artifact.abi, artifact.bytecode.object, seller);
  const c = await f.deploy(TESTNET.chainlinkHbarUsd);
  await c.waitForDeployment();
  st.address = await c.getAddress();
  const fee = await evmTxFee(c.deploymentTransaction()!.hash);
  const info = await mirror<any>(`/contracts/${st.address}`);
  st.contractId = info?.contract_id;
  st.deploy = { ...fee, contractId: st.contractId, maxAutoAssociations: info?.max_automatic_token_associations };
  save();
  log("deployed", st.address, st.contractId, fee.link, `gas ${fee.gasUsed} fee ${fee.feeHbar} HBAR`, "maxAutoAssoc", info?.max_automatic_token_associations);
}

async function probes() {
  const e = escrow();
  const expiry = Math.floor(Date.now() / 1000) + 3600;
  const salt = ethers.ZeroHash;
  // 1) value 1e18 (1 HBAR at RPC) with bondWei 1e8: should pass if the relay converts weibar -> tinybar.
  st.probes.value1e18_bond1e8 = await revertReason(e.post.staticCall(salt, expiry, TINY, { value: HBAR }));
  // 2) value 1e18 with bondWei 1e18: must revert BadValue if msg.value is tinybars.
  st.probes.value1e18_bond1e18 = await revertReason(e.post.staticCall(salt, expiry, HBAR, { value: HBAR }));
  // 3) a value that is not a whole number of tinybars.
  st.probes.value_subTinybar = await revertReason(e.post.staticCall(salt, expiry, TINY, { value: HBAR + 1n }));
  // 4) gas price the relay quotes (weibar per gas).
  const fd = await provider.getFeeData();
  st.probes.gasPrice = { weibarPerGas: fd.gasPrice?.toString(), tinybarPerGas: fd.gasPrice ? (fd.gasPrice / 10_000_000_000n).toString() : null };
  save();
  log("probes", JSON.stringify(st.probes, null, 2));
}

async function open() {
  const e = escrow();
  const latest = await feed.latestRoundData();
  const expiry = Math.floor(Date.now() / 1000) + 150;
  for (const [name, up, bps] of [["A", true, 50], ["B", false, 50]] as const) {
    if (st.calls[name]) continue;
    const salt = ethers.hexlify(ethers.randomBytes(32));
    const commit = await e.commitOf(up, bps, salt);
    const id = Number(await e.callsLength());
    const txs: Record<string, unknown> = {};
    txs.post = await send(`post ${name}`, e.post(commit, expiry, TINY, { value: HBAR }));
    txs.buy = await send(`buy ${name}`, escrow(buyer()).buy(id, { value: 2n * HBAR }));
    // a wrong salt must fail
    txs.badReveal = await revertReason(e.reveal.staticCall(id, up, bps, ethers.ZeroHash));
    txs.reveal = await send(`reveal ${name}`, e.reveal(id, up, bps, salt));
    st.calls[name] = { id, expiry, up, bps, salt, txs };
    save();
  }
  const c = await e.getCall(st.calls.A.id);
  log("call A on chain: bond", c.bond.toString(), "payment", c.payment.toString(), "startPrice", c.startPrice.toString(), "startRound", c.startRound.toString());
  log("contract eth_getBalance (weibar):", (await provider.getBalance(st.address)).toString());
  const acct = await mirror<any>(`/accounts/${st.address}`);
  log("contract mirror balance (tinybar):", acct?.balance?.balance, "feed latest updatedAt", latest[3].toString(), "expiry", expiry);
  st.probes.afterOpen = { bondStored: c.bond.toString(), paymentStored: c.payment.toString(), rpcBalanceWeibar: (await provider.getBalance(st.address)).toString(), mirrorBalanceTinybar: acct?.balance?.balance };
  save();
}

/** Walk back from the latest round to the first one with updatedAt >= expiry (null if none). */
async function firstRoundAtOrAfter(expiry: number): Promise<bigint | null> {
  const l = await feed.latestRoundData();
  if (Number(l[3]) < expiry) return null;
  let id: bigint = l[0];
  while (true) {
    const prev = await feed.getRoundData(id - 1n);
    if (Number(prev[3]) < expiry) return id;
    id -= 1n;
  }
}

async function settleA() {
  const a = st.calls.A;
  const e = escrow();
  const now = Math.floor(Date.now() / 1000);
  if (now < a.expiry) return log(`A expires in ${a.expiry - now}s`);
  const l = await feed.latestRoundData();
  log("feed latest round", l[0].toString(), "updatedAt", l[3].toString(), "expiry", a.expiry);
  a.txs.settleLatestRoundTooEarly = await revertReason(e.settle.staticCall(a.id, l[0]));
  log("settle(A, latest) ->", a.txs.settleLatestRoundTooEarly);
  const first = await firstRoundAtOrAfter(a.expiry);
  if (first) {
    log("feed already updated after expiry; settling A on the first round", first.toString());
    a.txs.settle = await send("settle A", e.settle(a.id, first));
  } else {
    a.txs.settle = await send("settleAtLatest A", e.settleAtLatest(a.id));
  }
  a.txs.doubleSettle = await revertReason(e.settleAtLatest.staticCall(a.id));
  save();
  const c = await e.getCall(a.id);
  log("A settled", c.settled, "endPrice", c.endPrice.toString(), "endRound", c.endRound.toString());
}

async function settleB() {
  const b = st.calls.B;
  const e = escrow();
  const first = await firstRoundAtOrAfter(b.expiry);
  if (!first) {
    const l = await feed.latestRoundData();
    b.txs.settleLatestBeforeUpdate = await revertReason(e.settle.staticCall(b.id, l[0]));
    save();
    return log("WAIT: no round >= expiry yet; settle(B, latest) ->", b.txs.settleLatestBeforeUpdate, "latest updatedAt", l[3].toString(), "expiry", b.expiry);
  }
  b.txs.firstRound = first.toString();
  b.txs.settleAtLatestAfterUpdate = await revertReason(e.settleAtLatest.staticCall(b.id));
  b.txs.settleWrongRound = await revertReason(e.settle.staticCall(b.id, first + 1n));
  b.txs.settleEarlierRound = await revertReason(e.settle.staticCall(b.id, first - 1n));
  log("probes", b.txs.settleAtLatestAfterUpdate, b.txs.settleWrongRound, b.txs.settleEarlierRound);
  b.txs.settle = await send("settle B", e.settle(b.id, first));
  save();
  const c = await e.getCall(b.id);
  log("B settled", c.settled, "endPrice", c.endPrice.toString(), "endRound", c.endRound.toString());
}

const cmd = process.argv[2];
if (cmd === "deploy") { await deploy(); await probes(); }
else if (cmd === "open") await open();
else if (cmd === "settleA") await settleA();
else if (cmd === "settleB") await settleB();
else log("usage: escrow.ts deploy|open|settleA|settleB");
