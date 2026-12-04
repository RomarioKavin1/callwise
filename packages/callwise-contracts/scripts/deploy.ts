/**
 * Deploy CallEscrow v2 to Hedera testnet with HEDERA_OPERATOR_KEY.
 *   feed = Chainlink HBAR/USD proxy, market = CW_MARKET_EVM, listingFee = 0.1 HBAR, minBond = 0.6 HBAR (tinybar).
 * Writes deployments/testnet.json (the current deployment). v1 stays recorded in deployments/testnet-v1.json and
 * is summarised in the new file's `previous` field. Refuses to redeploy unless --force.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ethers } from "ethers";
import { TESTNET } from "../src/constants.ts";
import { PKG, artifact, mirror, need, txInfo, waitMirror, walletFromEnv } from "./common.ts";

const out = join(PKG, "deployments/testnet.json");
if (existsSync(out) && JSON.parse(readFileSync(out, "utf8")).address && !process.argv.includes("--force")) {
  console.log("already deployed:", JSON.parse(readFileSync(out, "utf8")).address, "(pass --force to redeploy)");
  process.exit(0);
}

const LISTING_FEE = 10_000_000n; // 0.1 HBAR in tinybar (constructor arg is in the EVM unit)
const MIN_BOND = 60_000_000n; // 0.6 HBAR in tinybar
const v1Path = join(PKG, "deployments/testnet-v1.json");
const v1 = existsSync(v1Path) ? JSON.parse(readFileSync(v1Path, "utf8")) : null;
const market = ethers.getAddress(need("CW_MARKET_EVM"));
const deployer = walletFromEnv("HEDERA_OPERATOR_KEY");
const { abi, bytecode } = artifact();

const factory = new ethers.ContractFactory(abi as any, bytecode, deployer);
const c = await factory.deploy(TESTNET.chainlinkHbarUsd, market, LISTING_FEE, MIN_BOND);
await c.waitForDeployment();
const address = await c.getAddress();
const hash = c.deploymentTransaction()!.hash;
const info = await txInfo(hash);
const m = await waitMirror(() => mirror<any>(`/contracts/${address}`), "contract");

// sanity: read back the immutables
const live = new ethers.Contract(address, abi as any, deployer);
const [feed, mkt, fee, minBond, firstId, nextId] = await Promise.all([live.feed(), live.market(), live.listingFee(), live.minBond(), live.FIRST_CALL_ID(), live.nextCallId()]);
if (fee !== LISTING_FEE || minBond !== MIN_BOND || ethers.getAddress(mkt) !== market) throw new Error("constructor args mismatch");
if (ethers.getAddress(feed) !== ethers.getAddress(TESTNET.chainlinkHbarUsd)) throw new Error("feed mismatch");
if (v1 && (ethers.getAddress(v1.market) !== market || ethers.getAddress(v1.feed) !== ethers.getAddress(feed))) throw new Error("v2 must use v1's market and feed");
if (firstId !== 1000n || nextId !== 1000n) throw new Error("call ids must start at 1000");

const dep = {
  version: 2,
  network: "testnet",
  chainId: TESTNET.chainId,
  address,
  contractId: m.contract_id as string,
  deployTx: hash,
  deployTxLink: info.link,
  deployer: deployer.address,
  feed,
  market,
  listingFee: LISTING_FEE.toString(),
  minBond: MIN_BOND.toString(),
  firstCallId: Number(firstId),
  deployedAt: new Date().toISOString(),
  // v1 (call ids 0..999): full record and ABI in deployments/testnet-v1.json
  previous: v1 ? [{ version: 1, address: v1.address, contractId: v1.contractId, deployTx: v1.deployTx, deployTxLink: v1.deployTxLink, deployedAt: v1.deployedAt, file: "testnet-v1.json" }] : [],
  abi,
};
writeFileSync(out, JSON.stringify(dep, null, 2) + "\n");
console.log("deployed", address, dep.contractId, info.link, `gas ${info.gasUsed}/${info.gasLimit} fee ${info.feeHbar} HBAR`);
