// pnpm --filter callwise-ens gate
// Live proof on Sepolia that the per-key roles hold:
//   1. momo sets its own description          -> OK
//   2. momo sets callwise.wilson              -> refused
//   3. market sets momo's callwise.wilson     -> OK
//   4. market sets momo's description         -> refused
// Each refusal is shown twice: the eth_call revert reason, and a real tx (fixed gas limit) that fails on-chain.
// Writes GATE.md with Etherscan links.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Wallet, dnsEncode, type Contract, type ContractTransactionResponse } from "ethers";
import { MARKET_KEY_ENV, addrLink, getProvider, resolverAt, txLink } from "./config.ts";
import { env } from "./env.ts";
import { callwiseRoot, resolveCallwise, urResolverOf, urText } from "./index.ts";
import { sellerPitch } from "./records.ts";

const provider = getProvider();
const GATE_MD = join(dirname(fileURLToPath(import.meta.url)), "..", "GATE.md");

/** One line that replays a reverted tx as an eth_call at its parent block and decodes the custom error. */
const REPLAY =
  "RPC=https://sepolia.gateway.tenderly.co; TX=0xTX_HASH; T=$(cast tx $TX --json --rpc-url $RPC); cast decode-error --sig 'EACUnauthorizedAccountRoles(uint256 resource,uint256 roleBitmap,address account)' $(cast call $(jq -r .to <<<$T) $(jq -r .input <<<$T) --from $(jq -r .from <<<$T) --block $(($(jq -r .blockNumber <<<$T)-1)) --rpc-url $RPC 2>&1 | grep -o '0x[0-9a-f]\\{16,\\}')";

interface Row {
  what: string;
  expect: "OK" | "refused";
  got: "OK" | "refused";
  tx: string;
  detail: string;
}
const rows: Row[] = [];

async function sendOk(res: Contract, signer: Wallet, dns: string, key: string, value: string): Promise<string> {
  const tx = (await (res.connect(signer) as Contract).setText(dns, key, value)) as ContractTransactionResponse;
  const rc = await tx.wait();
  if (!rc || rc.status !== 1) throw new Error(`tx failed ${tx.hash}`);
  return tx.hash;
}

/** eth_call for the revert reason, then a real tx with a fixed gas limit so the refusal is on-chain. */
async function sendRefused(res: Contract, signer: Wallet, dns: string, key: string, value: string): Promise<{ refused: boolean; reason: string; hash: string }> {
  const r = res.connect(signer) as Contract;
  let reason = "";
  try {
    await r.setText.staticCall(dns, key, value);
    return { refused: false, reason: "eth_call succeeded", hash: "" };
  } catch (e) {
    const err = e as { revert?: { name?: string; args?: unknown[] }; shortMessage?: string; data?: string };
    // Fully decoded: resource is keccak256(text key), roleBitmap 16 is ROLE_SET_TEXT, account is the refused sender.
    reason = err.revert
      ? `\`${err.revert.name}(resource = 0x${BigInt(String(err.revert.args?.[0])).toString(16).padStart(64, "0")}, roleBitmap = ${String(err.revert.args?.[1])}, account = ${String(err.revert.args?.[2])})\`${err.data ? `, revert data \`${err.data}\`` : ""}`
      : (err.shortMessage ?? String(e));
  }
  const tx = (await r.setText(dns, key, value, { gasLimit: 120_000n })) as ContractTransactionResponse;
  const rc = await provider.waitForTransaction(tx.hash);
  return { refused: rc?.status === 0, reason, hash: tx.hash };
}

async function main() {
  const root = callwiseRoot();
  const momoName = `momo.${root}`;
  const dns = dnsEncode(momoName, 255);
  const momo = new Wallet(env("CW_MOMO_SEPOLIA_KEY"), provider);
  const market = new Wallet(env(MARKET_KEY_ENV), provider);
  const resolverAddr = await urResolverOf(momoName);
  const res = resolverAt(resolverAddr);
  console.log(`Gate on Sepolia: ${momoName} (resolver ${resolverAddr})\n`);

  // 1. momo edits its own description.
  const canonical = sellerPitch("momo", root).description;
  const marker = `${canonical} [gate ${new Date().toISOString()}]`;
  const h1 = await sendOk(res, momo, dns, "description", marker);
  const read1 = await urText(momoName, "description");
  rows.push({ what: "momo key sets momo `description`", expect: "OK", got: read1 === marker ? "OK" : "refused", tx: h1, detail: "UR reads the new value back" });
  const h1b = await sendOk(res, momo, dns, "description", canonical);
  console.log(`1. momo description: ${txLink(h1)} (restored ${txLink(h1b)})`);

  // 2. momo tries a stats key.
  const r2 = await sendRefused(res, momo, dns, "callwise.wilson", "0.99");
  rows.push({ what: "momo key sets momo `callwise.wilson`", expect: "refused", got: r2.refused ? "refused" : "OK", tx: r2.hash, detail: r2.reason });
  console.log(`2. momo wilson: ${r2.refused ? "refused" : "NOT refused"} ${txLink(r2.hash)}  ${r2.reason}`);

  // 3. market writes momo's wilson (0 settled calls -> Wilson lower bound 0).
  const wilson = "0.0000";
  const h3 = await sendOk(res, market, dns, "callwise.wilson", wilson);
  const read3 = await urText(momoName, "callwise.wilson");
  rows.push({ what: "market key sets momo `callwise.wilson`", expect: "OK", got: read3 === wilson ? "OK" : "refused", tx: h3, detail: `UR reads ${read3}` });
  console.log(`3. market wilson: ${txLink(h3)}`);

  // 4. market tries momo's pitch.
  const r4 = await sendRefused(res, market, dns, "description", "market overwrote this");
  rows.push({ what: "market key sets momo `description`", expect: "refused", got: r4.refused ? "refused" : "OK", tx: r4.hash, detail: r4.reason });
  console.log(`4. market description: ${r4.refused ? "refused" : "NOT refused"} ${txLink(r4.hash)}  ${r4.reason}`);

  const after = await urText(momoName, "description");
  const cw = await resolveCallwise(root);
  const pass = rows.every((r) => r.expect === r.got) && after === canonical;

  const md = [
    "# callwise-ens gate (Sepolia, ENSv2)",
    "",
    `Run ${new Date().toISOString()} by \`pnpm --filter callwise-ens gate\`. Result: **${pass ? "PASS" : "FAIL"}**.`,
    "",
    `- Root: \`${root}\` (resolver per name; \`momo.${root}\` resolver ${addrLink(resolverAddr)})`,
    `- momo key ${addrLink(momo.address)}, market key ${addrLink(market.address)}`,
    "- Roles: momo key holds `ROLE_SET_TEXT` only for `description`, `agent-context`, `url`; the market key only for the stats keys. Granted with `grantSetterRoles` (per text key, on momo's own resolver).",
    "- Refusals: the decoded eth_call revert reason (`resource` = keccak256 of the text key, `roleBitmap` 16 = `ROLE_SET_TEXT`), plus a real tx sent with a fixed gas limit, which reverts on-chain (status 0).",
    "- To decode a reverted tx again, replay it read-only at its parent block (needs `cast`, `jq` and an RPC with historical state):",
    "  `" + REPLAY + "`",
    "",
    "| # | Action | Expected | Result | Tx | Detail |",
    "|---|---|---|---|---|---|",
    ...rows.map((r, i) => `| ${i + 1} | ${r.what} | ${r.expect} | **${r.got}** | [${r.tx.slice(0, 10)}…](${txLink(r.tx)}) | ${r.detail} |`),
    "",
    `After the run, \`momo.${root}\` description is the original pitch: ${after === canonical ? "yes" : "NO"}.`,
    "",
    "Live read through the Universal Resolver (`resolveCallwise()`):",
    "",
    "```json",
    JSON.stringify({ root: cw.root, contract: cw.contract, market: { name: cw.market.name, payTo: cw.market.payTo }, sellers: cw.sellers.map((s) => ({ name: s.name, payTo: s.payTo, wilson: s.wilson, description: s.description.slice(0, 60) + "…" })) }, null, 2),
    "```",
    "",
  ].join("\n");
  writeFileSync(GATE_MD, md);
  console.log(`\n${pass ? "PASS" : "FAIL"}; wrote GATE.md`);
  if (!pass) process.exit(1);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
