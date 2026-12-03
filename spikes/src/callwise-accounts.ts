/**
 * One-time setup for the Callwise agents. Idempotent: it skips any key that already exists in .env.
 * Hedera testnet: ECDSA accounts with an EVM alias for the market, momo, newsy and buyer agents, funded from the operator.
 * Sepolia: fresh wallets for the market, momo and newsy (for ENS record writes), funded with a little ETH from the owner.
 * Keys are appended to the repo .env (gitignored, mode 600) and never printed.
 */
import { appendFileSync, chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AccountCreateTransaction, Hbar, PrivateKey } from "@hiero-ledger/sdk";
import { ethers } from "ethers";
import { SPIKES_DIR, log, sdkClient } from "./common.ts";

const ENV = join(SPIKES_DIR, "..", ".env");
const has = (k: string) => new RegExp(`^${k}=`, "m").test(readFileSync(ENV, "utf8"));
const put = (k: string, v: string) => {
  appendFileSync(ENV, `${k}=${v}\n`);
  chmodSync(ENV, 0o600);
};

const HEDERA: [string, number][] = [
  ["MARKET", 150],
  ["MOMO", 80],
  ["NEWSY", 80],
  ["BUYER", 60],
];
const client = sdkClient();
for (const [name, hbar] of HEDERA) {
  if (has(`CW_${name}_ID`)) {
    log(`hedera ${name} exists`);
    continue;
  }
  const key = PrivateKey.generateECDSA();
  const tx = await new AccountCreateTransaction()
    .setECDSAKeyWithAlias(key)
    .setInitialBalance(new Hbar(hbar))
    .setMaxAutomaticTokenAssociations(-1)
    .setAccountMemo(`callwise ${name.toLowerCase()} agent`)
    .execute(client);
  const id = (await tx.getReceipt(client)).accountId!.toString();
  put(`CW_${name}_ID`, id);
  put(`CW_${name}_KEY`, key.toStringRaw());
  put(`CW_${name}_EVM`, "0x" + key.publicKey.toEvmAddress());
  log(`hedera ${name} ${id} funded ${hbar} HBAR`);
}
client.close();

const env = Object.fromEntries(
  readFileSync(ENV, "utf8")
    .split("\n")
    .filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim()]),
);
const sep = new ethers.JsonRpcProvider(env.SEPOLIA_RPC || "https://ethereum-sepolia-rpc.publicnode.com");
const owner = new ethers.Wallet(env.SEPOLIA_OWNER_KEY, sep);
for (const name of ["MARKET", "MOMO", "NEWSY"]) {
  if (has(`CW_${name}_SEPOLIA_KEY`)) {
    log(`sepolia ${name} exists`);
    continue;
  }
  const w = ethers.Wallet.createRandom();
  put(`CW_${name}_SEPOLIA_KEY`, w.privateKey);
  put(`CW_${name}_SEPOLIA_ADDR`, w.address);
  const tx = await owner.sendTransaction({ to: w.address, value: ethers.parseEther(name === "MARKET" ? "0.02" : "0.008") });
  await tx.wait();
  log(`sepolia ${name} ${w.address} funded`);
}
