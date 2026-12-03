// pnpm --filter worker e2e3
// E2E-2 + E2E-3 on live networks: the worker reads its band from ENS (Sepolia, via the Universal Resolver),
// trades on Hedera testnet when the judge moves the band, and an ENSv2 brake subname pauses it (and only pauses it).
import { writeFileSync } from "node:fs";
import { Wallet, dnsEncode } from "ethers";
import { chainsTo } from "@hearsay/guard";
import { BAND_KEY, chainNow, getProvider, readBand, resolverAt, takeBrake, txLink, urResolverOf, verifyBrake } from "ens";
import { makeAgent } from "./agent.js";
import { ensPort } from "./band.js";
import { BRAKES_PATH, cooldownFromEnv, drainBrakeQueue, readBrakeQueue, type BrakeClaim } from "./brakes.js";
import { hashscanTopic } from "./config.js";
import { loadState } from "./hcs.js";
import { waitForTopicMessage } from "./hedera.js";
import { runCycle, type CycleResult } from "./runCycle.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
let failed = 0;
const links: [string, string][] = [];
function check(what: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${what}${detail ? `  (${detail})` : ""}`);
}

// config.js (imported via agent.js) has loaded the repo .env by now. Keys are never printed.
const env = (k: string) => {
  const v = process.env[k]?.trim();
  if (!v) throw new Error(`missing ${k} in .env`);
  return v;
};
const name = env("ENS_NAME");
const ens = ensPort(name);
const judge = new Wallet(env("ENS_JUDGE_KEY"), getProvider());
const dns = dnsEncode(name, 255);
const cooldownS = cooldownFromEnv();
const agent = await makeAgent();
const results: CycleResult[] = [];

async function setBand(step: string, band: string) {
  const res = resolverAt(await urResolverOf(name), judge);
  const tx = await res.setText(dns, BAND_KEY, band);
  links.push([`${step}: judge setText ${BAND_KEY}=${band}`, txLink(tx.hash)]);
  console.log(`  judge setText ${BAND_KEY}=${band}: ${txLink(tx.hash)}`);
  await tx.wait();
  for (let i = 0; i < 10; i++) {
    const b = await readBand(name);
    if (b.raw === band) return;
    await sleep(3000);
  }
  throw new Error(`UR did not return ${band} after setText`);
}

async function cycle(step: string, brakes: BrakeClaim[] = []): Promise<CycleResult> {
  const r = await runCycle(agent, { band: ens, brakes, brakeCooldownS: cooldownS, log: (s) => console.log(`    ${s}`) });
  results.push(r);
  console.log(`  band source: ${r.bandSrc}  band: ${r.band ? `${r.band.lo}-${r.band.hi}` : "unavailable"}  paused: ${r.paused}`);
  console.log(`  decision: ${r.decision.action} ${r.decision.amountHbar} HBAR (${r.decision.reason})`);
  if (r.brakes.length) console.log(`  brakes: ${JSON.stringify(r.brakes)}`);
  links.push([`${step}: HCS record #${r.record.seq}`, r.record.link]);
  if (r.swap?.link) links.push([`${step}: SaucerSwap swap`, r.swap.link]);
  check(`${step}: HCS record read back byte-exact (${r.record.bytes} B <= 1024)`, r.record.readBackExact && r.record.bytes <= 1024);
  return r;
}

let bandDirty = false;
try {
  console.log(`E2E-2/E2E-3 for ${name} (cooldown ${cooldownS}s)\n`);
  // A brake honoured by an earlier run starts a cooldown; wait it out so (c) is honoured.
  const prevHonour = loadState().brake?.honouredAt;
  const coolLeft = prevHonour ? prevHonour + cooldownS - Math.floor(Date.now() / 1000) : 0;
  if (coolLeft > 0) {
    console.log(`  a brake was honoured ${cooldownS - coolLeft}s ago; waiting ${coolLeft + 2}s for the cooldown`);
    await sleep((coolLeft + 2) * 1000);
  }
  const startBand = await readBand(name);
  if (startBand.raw !== "40-60") {
    console.log(`  band is ${startBand.raw}, restoring 40-60 first`);
    await setBand("pre", "40-60");
  }

  console.log("\n(a) cycle, band from ENS");
  const a = await cycle("a");
  check("(a) band source is ens:<name>", a.bandSrc === `ens:${name}`, a.bandSrc);
  check("(a) band is 40-60", a.band?.lo === 40 && a.band?.hi === 60);
  check("(a) not paused", !a.paused);

  console.log("\n(b) judge moves the band to 20-40 -> the worker sells");
  bandDirty = true;
  await setBand("b", "20-40");
  const b = await cycle("b");
  check("(b) band source is ens:, band 20-40", b.bandSrc === `ens:${name}` && b.band?.lo === 20 && b.band?.hi === 40);
  check("(b) sold 1-5 HBAR, swap SUCCESS", b.decision.action === "sell_hbar" && b.decision.amountHbar >= 1 && b.decision.amountHbar <= 5 && b.swap?.status === "SUCCESS", `${b.decision.amountHbar} HBAR ${b.swap?.status}`);
  await setBand("b", "40-60");
  bandDirty = false;

  console.log("\n(c) takeBrake to a fresh guest -> the worker pauses");
  const guest = Wallet.createRandom().address;
  const brake = await takeBrake(name, guest);
  links.push([`c: takeBrake ${brake.fullName}`, txLink(brake.hash)]);
  console.log(`  takeBrake ${brake.fullName} -> guest ${guest}: ${txLink(brake.hash)}`);
  await brake.tx.wait();
  // The claim goes through the queue file, as the web page will write it.
  writeFileSync(BRAKES_PATH, JSON.stringify([{ label: brake.label, guest, claimedAt: Math.floor(Date.now() / 1000) }], null, 2) + "\n");
  const queued = readBrakeQueue();
  const c = await cycle("c", queued);
  drainBrakeQueue(queued.map((q) => q.label));
  check("(c) paused, hold", c.paused && c.decision.action === "hold" && c.decision.reason === "paused");
  check("(c) record logs brake ok", c.brakes.some((x) => x.label === brake.label && x.ok), JSON.stringify(c.brakes));
  check("(c) queue drained", readBrakeQueue().length === 0);

  console.log("\n(d) during the brake, the judge moves the band to 20-40 -> still holds (paused)");
  bandDirty = true;
  await setBand("d", "20-40");
  const d = await cycle("d");
  check("(d) band 20-40 read from ENS, but paused and no swap", d.band?.lo === 20 && d.paused && d.decision.action === "hold" && !d.swap);
  check("(d) brake did not change the band", d.band?.lo === 20 && d.band?.hi === 40);
  await setBand("d", "40-60");
  bandDirty = false;

  console.log(`\n(e) wait past expiry (${brake.expiry}) and the worker's pause, then re-submit the same label`);
  for (;;) {
    const now = await chainNow();
    if (now > brake.expiry + 2) break;
    await sleep(Math.min(15, brake.expiry - now + 4) * 1000);
  }
  // The worker's pause ends at local-clock honour time + ttl, which can trail chain expiry by a block or so.
  const until = loadState().brake?.pausedUntil ?? 0;
  const localLeft = until - Math.floor(Date.now() / 1000);
  if (localLeft >= 0) await sleep((localLeft + 1) * 1000);
  const fresh = await verifyBrake(name, brake.label);
  console.log(`  verifyBrake(${brake.label}) with no used-set: ok=${fresh.ok} reason=${fresh.reason} ttl=${fresh.ttl}s`);
  // Once expired, findOwner returns 0x0, so the verifier reports no-owner (checked before expiry).
  check("(e) on-chain the brake is dead (expired/no-owner)", !fresh.ok && ["expired", "no-owner"].includes(fresh.reason) && fresh.ttl <= 0);
  // Cooldown, live: a brand-new valid brake taken now is still inside the cooldown and must be ignored.
  const guest2 = Wallet.createRandom().address;
  const brake2 = await takeBrake(name, guest2);
  links.push([`e: takeBrake ${brake2.fullName} (in cooldown)`, txLink(brake2.hash)]);
  console.log(`  takeBrake ${brake2.fullName} -> guest ${guest2}: ${txLink(brake2.hash)}`);
  await brake2.tx.wait();
  const e = await cycle("e", [{ label: brake.label, guest }, { label: brake2.label, guest: guest2 }]);
  const ref = e.brakes.find((x) => x.label === brake.label);
  check("(e) re-submitted label refused (replay/expired)", !!ref && !ref.ok && ["replay", "expired", "no-owner"].includes(ref.reason ?? ""), JSON.stringify(ref));
  const cool = e.brakes.find((x) => x.label === brake2.label);
  check(`(e) fresh valid brake inside the ${cooldownS}s cooldown ignored`, !!cool && !cool.ok && cool.reason === "cooldown", JSON.stringify(cool));
  check("(e) not paused", !e.paused && e.decision.reason !== "paused", e.decision.reason);

  console.log("\nHash chain over the new records (from the mirror node)");
  const topic = results[0].topicId;
  const first = results[0].record.seq;
  const last = results[results.length - 1].record.seq;
  let prev = first > 1 ? (await waitForTopicMessage(topic, first - 1)).text : null;
  let chainOk = true;
  for (let seq = first; seq <= last; seq++) {
    const msg = (await waitForTopicMessage(topic, seq)).text;
    const okLink = chainsTo(msg, prev);
    const rec = JSON.parse(msg);
    console.log(`  #${seq} cycle ${rec.cycle} ${rec.bandSrc} band ${JSON.stringify(rec.band)} ${rec.decision.action}${rec.pause ? " PAUSED" : ""} prevHash ${okLink ? "chains" : "BROKEN"}`);
    chainOk &&= okLink;
    prev = msg;
  }
  check(`chain #${first - 1}..#${last} verified from the mirror node`, chainOk);
  console.log(`\nTopic: ${hashscanTopic(topic)}`);
} finally {
  if (bandDirty) {
    console.log("  restoring band 40-60 after a failure");
    await setBand("restore", "40-60").catch((err) => console.error(`  RESTORE FAILED: ${err}`));
  }
  agent.client.close();
}

console.log("\nLinks:");
for (const [k, v] of links) console.log(`  ${k.padEnd(58)} ${v}`);
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
