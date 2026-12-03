/**
 * Deploy CallEscrow to Hedera testnet with HEDERA_OPERATOR_KEY.
 *   feed = Chainlink HBAR/USD proxy, market = CW_MARKET_EVM, listingFee = 0.1 HBAR (10_000_000 tinybar).
 * Writes deployments/testnet.json. Refuses to redeploy unless --force.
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
const market = ethers.getAddress(need("CW_MARKET_EVM"));
const deployer = walletFromEnv("HEDERA_OPERATOR_KEY");
const { abi, bytecode } = artifact();

const factory = new ethers.ContractFactory(abi as any, bytecode, deployer);
const c = await factory.deploy(TESTNET.chainlinkHbarUsd, market, LISTING_FEE);
await c.waitForDeployment();
const address = await c.getAddress();
const hash = c.deploymentTransaction()!.hash;
const info = await txInfo(hash);
const m = await waitMirror(() => mirror<any>(`/contracts/${address}`), "contract");

// sanity: read back the immutables
const live = new ethers.Contract(address, abi as any, deployer);
const [feed, mkt, fee] = await Promise.all([live.feed(), live.market(), live.listingFee()]);
if (fee !== LISTING_FEE || ethers.getAddress(mkt) !== market) throw new Error("constructor args mismatch");

const dep = {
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
  deployedAt: new Date().toISOString(),
  abi,
};
writeFileSync(out, JSON.stringify(dep, null, 2) + "\n");
console.log("deployed", address, dep.contractId, info.link, `gas ${info.gasUsed}/${info.gasLimit} fee ${info.feeHbar} HBAR`);
