// pnpm --filter ens gate2
// Proves Gate 2 on real Sepolia: the name resolves, the band is delegated to the judge only,
// unauthorised writes revert, and brakes are honoured only when short-lived and role-free.
import { Wallet, ZeroAddress, dnsEncode, formatEther, getAddress, type Contract } from "ethers";
import { BAND_KEY, BRAKE_MAX_TTL, REG, addrLink, getProvider, resolverAt, txLink, userRegistry } from "./config.ts";
import { env, loadEnv } from "./env.ts";
import { readBand, readRecords, urAddr, urResolverOf } from "./read.ts";
import { brakeRegistryOf, chainNow, takeBrake, verifyBrake, type BrakeVerdict } from "./brake.ts";
import { loadState } from "./state.ts";

const provider = getProvider();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
let failed = 0;
const txs: [string, string][] = [];

function check(what: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${what}${detail ? `  (${detail})` : ""}`);
}

async function reverts(what: string, call: () => Promise<unknown>) {
  try {
    await call();
    check(`refused: ${what}`, false, "call succeeded");
  } catch (e) {
    const err = e as { revert?: { name?: string }; shortMessage?: string; code?: string };
    const reason = err.revert?.name ?? err.shortMessage ?? String(e);
    check(`refused: ${what}`, err.code === "CALL_EXCEPTION", reason);
  }
}

async function sendAndWait(step: string, p: Promise<{ hash: string; wait(): Promise<unknown> }>) {
  const tx = await p;
  txs.push([step, tx.hash]);
  console.log(`  ${step}: ${txLink(tx.hash)}`);
  await tx.wait();
}

const fmtVerdict = (v: BrakeVerdict) => `ok=${v.ok} reason=${v.reason} ttl=${v.ttl}s`;

async function main() {
  loadEnv();
  const name = env("ENS_NAME", false) || loadState().name;
  if (!name) throw new Error("no ENS_NAME; run `pnpm --filter ens run setup` first");
  const owner = new Wallet(env("SEPOLIA_OWNER_KEY"), provider);
  const page = new Wallet(env("ENS_PAGE_KEY"), provider);
  const judge = new Wallet(env("ENS_JUDGE_KEY"), provider);
  const hot = Wallet.createRandom(); // stands in for the agent's hot key: holds no ENS roles
  const balancesBefore = await Promise.all([owner, page, judge].map((w) => provider.getBalance(w.address)));
  const dns = dnsEncode(name, 255);
  console.log(`Gate 2 on Sepolia for ${name}\n`);

  console.log("1. resolution through the Universal Resolver");
  const resolverAddr = await urResolverOf(name);
  check("UR finds a resolver", resolverAddr !== ZeroAddress, addrLink(resolverAddr));
  const addr = await urAddr(name);
  check("addr(60) is the owner", addr !== "0x" && getAddress(addr) === owner.address, addr);
  const band = await readBand(name);
  check("hearsay.band reads 40-60", band.raw === "40-60", band.raw);
  const recs = await readRecords(name);
  check("agent-context resolves", recs["agent-context"].includes("hedera"), recs["agent-context"].slice(0, 70) + "...");
  check("url + description resolve", !!recs.url && !!recs.description, recs.url);

  console.log("\n2. judge's delegated band edit (Enhanced Access Control, per-key)");
  const resJudge = resolverAt(resolverAddr, judge);
  await sendAndWait("judge setText band=30-50", resJudge.setText(dns, BAND_KEY, "30-50"));
  const b2 = await readBand(name);
  check("UR returns 30-50 after judge edit", b2.raw === "30-50", b2.raw);
  await sendAndWait("judge restores band=40-60", resJudge.setText(dns, BAND_KEY, "40-60"));
  const b3 = await readBand(name);
  check("UR returns 40-60 after restore", b3.raw === "40-60", b3.raw);

  console.log("\n3. refusals (eth_call from each key)");
  const res = resolverAt(resolverAddr);
  const brakeRegAddr = await brakeRegistryOf(name);
  const brakeReg = userRegistry(brakeRegAddr);
  const from = (a: string) => ({ from: a });
  // Positive control: the same call from the judge simulates fine, so the refusals below are about roles.
  try {
    await res.setText.staticCall(dns, BAND_KEY, "40-60", from(judge.address));
    check("control: judge setText(band) simulates OK", true);
  } catch (e) {
    check("control: judge setText(band) simulates OK", false, String(e));
  }
  await reverts("hot key sets hearsay.band", () => res.setText.staticCall(dns, BAND_KEY, "0-100", from(hot.address)));
  await reverts("page key sets hearsay.band", () => res.setText.staticCall(dns, BAND_KEY, "0-100", from(page.address)));
  await reverts("judge sets another key (url)", () => res.setText.staticCall(dns, "url", "https://evil.example", from(judge.address)));
  await reverts("judge sets addr(60)", () => res.setAddress.staticCall(dns, 60n, judge.address, from(judge.address)));
  await reverts("page key grants ROLE_REGISTRAR", () =>
    (brakeReg as Contract).grantRootRoles.staticCall(REG.REGISTRAR, hot.address, from(page.address)),
  );
  const now0 = await chainNow();
  await reverts("hot key registers a brake", () =>
    brakeReg.register.staticCall("g-hot0001", hot.address, ZeroAddress, ZeroAddress, 0n, now0 + 100, from(hot.address)),
  );

  console.log("\n4. brakes");
  const used = new Set<string>();
  // Bad brakes first (the page key CAN mint them; the verifier must refuse them).
  const longGuest = Wallet.createRandom().address;
  const long = await takeBrake(name, longGuest, { ttl: 86_400 });
  txs.push(["1-day brake", long.hash]);
  console.log(`  1-day brake ${long.fullName}: ${txLink(long.hash)}`);
  const roleGuest = Wallet.createRandom().address;
  await long.tx.wait();
  const roled = await takeBrake(name, roleGuest, { roles: REG.RENEW });
  txs.push(["brake with ROLE_RENEW", roled.hash]);
  console.log(`  brake with ROLE_RENEW ${roled.fullName}: ${txLink(roled.hash)}`);
  await roled.tx.wait();
  const vLong = await verifyBrake(name, long.label);
  check("1-day brake rejected", !vLong.ok && vLong.reason === "ttl-too-long", fmtVerdict(vLong));
  const vRoled = await verifyBrake(name, roled.label);
  check("brake whose guest holds ROLE_RENEW rejected", !vRoled.ok && vRoled.reason === "guest-has-token-roles", fmtVerdict(vRoled));

  // The real brake.
  const guest = Wallet.createRandom().address;
  const t0 = Date.now();
  const brake = await takeBrake(name, guest);
  console.log(`  takeBrake ${brake.fullName} -> guest ${guest}`);
  console.log(`  broadcast in ${Date.now() - t0} ms: ${txLink(brake.hash)}`);
  txs.push(["takeBrake", brake.hash]);
  await brake.tx.wait();
  console.log(`  confirmed after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  const v1 = await verifyBrake(name, brake.label, undefined, used);
  check(`verifyBrake true (0 < ttl <= ${BRAKE_MAX_TTL})`, v1.ok, fmtVerdict(v1));
  if (v1.ok) used.add(brake.label);
  const vReplay = await verifyBrake(name, brake.label, undefined, used);
  check("same label again rejected as replay", !vReplay.ok && vReplay.reason === "replay", fmtVerdict(vReplay));

  console.log(`  waiting for expiry at ${brake.expiry} ...`);
  for (;;) {
    const now = await chainNow();
    if (now > brake.expiry) break;
    await sleep(Math.min(15, brake.expiry - now + 2) * 1000);
  }
  const v2 = await verifyBrake(name, brake.label);
  check("verifyBrake false after expiry", !v2.ok, fmtVerdict(v2));
  const latest = (await brakeReg.latestOwnerOf(await brakeReg.findTokenId(brake.label))) as string;
  console.log(`  (note: latestOwnerOf still says ${latest}; findOwner says ${await brakeReg.findOwner(brake.label)})`);

  const balancesAfter = await Promise.all([owner, page, judge].map((w) => provider.getBalance(w.address)));
  const spent = balancesBefore.reduce((a, b, i) => a + (b - balancesAfter[i]), 0n);

  console.log("\nTransactions:");
  for (const [k, h] of txs) console.log(`  ${k.padEnd(26)} ${txLink(h)}`);
  console.log(`\nETH spent by this run: ${formatEther(spent)}`);
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
