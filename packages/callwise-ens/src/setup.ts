// pnpm --filter callwise-ens setup
// Idempotent. Registers callwise-<6 hex>.eth on Sepolia ENSv2 with its own UserRegistry, the subnames
// market / momo / newsy, and one PermissionedResolver per name. ENSv2 resolver roles are per resolver and
// per text key (not per name), so each name gets its own resolver; on it:
//   - the seller's key holds ROLE_SET_TEXT for its pitch keys only,
//   - the market key holds ROLE_SET_TEXT for the stats keys only,
//   - the owner keeps root roles.
// Every step reads chain state first; re-running only does what is missing. State: state.json (no keys).
import {
  Interface,
  Wallet,
  ZeroAddress,
  ZeroHash,
  dnsEncode,
  formatEther,
  formatUnits,
  getAddress,
  hexlify,
  id,
  parseEther,
  randomBytes,
  toBigInt,
  type TransactionResponse,
} from "ethers";
import {
  ADDR,
  MARKET_KEY_ENV,
  MARKET_LABEL,
  PITCH_KEYS,
  REG_OWNER_ROOT,
  REG_OWNER_TOKEN,
  RES,
  RES_OWNER_ROOT,
  SELLERS,
  SELLER_LABELS,
  STATS_KEYS,
  SUBNAMES,
  abi,
  addrLink,
  contracts,
  getProvider,
  resolverAt,
  txLink,
  userRegistry,
} from "./config.ts";
import { env, loadEnv, setEnvLine } from "./env.ts";
import { urResolverOf, urText } from "./index.ts";
import { marketRecords, rootRecords, sellerPitch } from "./records.ts";
import { loadState, saveState, type CallwiseEnsState } from "./state.ts";

const provider = getProvider();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const BUDGET = parseEther("0.05");

const state: CallwiseEnsState = loadState();
state.txs ??= {};
state.resolvers ??= {};
state.resolverSalts ??= {};

async function send(step: string, p: Promise<TransactionResponse>): Promise<string> {
  const tx = await p;
  console.log(`  ${step}: ${txLink(tx.hash)}`);
  const rc = await tx.wait();
  if (!rc || rc.status !== 1) throw new Error(`${step} failed (${tx.hash})`);
  state.txs![step] = tx.hash;
  saveState(state);
  return tx.hash;
}

async function chainNow(): Promise<number> {
  return (await provider.getBlock("latest"))!.timestamp;
}

function wallet(keyEnv: string, addrEnv?: string): Wallet {
  const w = new Wallet(env(keyEnv), provider);
  const expected = addrEnv ? env(addrEnv, false) : "";
  if (expected && getAddress(expected) !== w.address) throw new Error(`${addrEnv} does not match ${keyEnv}`);
  return w;
}

async function topUp(owner: Wallet, to: Wallet, label: string): Promise<void> {
  const bal = await provider.getBalance(to.address);
  if (bal >= parseEther("0.001")) {
    console.log(`  ${label} ${to.address}: ${formatEther(bal)} ETH`);
    return;
  }
  await send(`fund-${label}`, owner.sendTransaction({ to: to.address, value: parseEther("0.003") }));
}

async function deployProxy(owner: Wallet, step: string, impl: string, initData: string, slot: string, salts: Record<string, string>, addrs: Record<string, string>): Promise<string> {
  const existing = addrs[slot];
  if (existing && (await provider.getCode(existing)) !== "0x") {
    console.log(`  ${step}: exists at ${existing}`);
    return existing;
  }
  const { factory } = contracts(owner);
  salts[slot] ??= toBigInt(randomBytes(32)).toString();
  const salt = BigInt(salts[slot]);
  const predicted = (await factory.deployProxy.staticCall(impl, salt, initData)) as string;
  addrs[slot] = predicted;
  saveState(state);
  await send(step, factory.deployProxy(impl, salt, initData));
  if ((await provider.getCode(predicted)) === "0x") throw new Error(`${step}: no code at ${predicted}`);
  console.log(`  ${step}: ${addrLink(predicted)}`);
  return predicted;
}

async function main() {
  loadEnv();
  const owner = wallet("SEPOLIA_OWNER_KEY");
  const startBal = await provider.getBalance(owner.address);
  console.log(`owner ${owner.address}: ${formatEther(startBal)} ETH`);
  if ((await provider.getCode(owner.address)) !== "0x") throw new Error("owner has code (EIP-7702); ENSv2 ERC1155 mints to it would revert");

  console.log("1. agent keys");
  const market = wallet(MARKET_KEY_ENV, "CW_MARKET_SEPOLIA_ADDR");
  const sellers = Object.fromEntries(SELLER_LABELS.map((l) => [l, wallet(SELLERS[l].keyEnv, SELLERS[l].addrEnv)])) as Record<string, Wallet>;
  await topUp(owner, market, "market");
  for (const l of SELLER_LABELS) await topUp(owner, sellers[l], l);

  const { registrar, ethRegistry, usdc } = contracts(owner);

  console.log("2. label");
  if (!state.label) {
    for (;;) {
      const label = `callwise-${hexlify(randomBytes(3)).slice(2)}`;
      if (await registrar.isAvailable(label)) {
        state.label = label;
        state.name = `${label}.eth`;
        break;
      }
    }
    saveState(state);
  }
  const label = state.label!;
  const root = state.name!;
  console.log(`  ${root}`);

  console.log("3. registry + one resolver per name (VerifiableFactory)");
  const regIface = new Interface(abi("UserRegistry"));
  const resIface = new Interface(abi("PermissionedResolver"));
  // State-backed views so deployProxy persists the predicted address before it sends.
  const regAddrs = {
    get registry() { return state.registry!; },
    set registry(v: string) { state.registry = v; },
  } as Record<string, string>;
  const regSalts = {
    get registry() { return state.registrySalt!; },
    set registry(v: string) { state.registrySalt = v; },
  } as Record<string, string>;
  const registry = await deployProxy(
    owner, "deploy-registry", ADDR.userRegistryImpl,
    regIface.encodeFunctionData("initialize", [[{ account: owner.address, roleBitmap: REG_OWNER_ROOT }]]),
    "registry", regSalts, regAddrs,
  );

  const fullName = (sub: string) => (sub === "root" ? root : `${sub}.${root}`);
  const desired: Record<string, Record<string, string>> = {
    root: rootRecords(root),
    [MARKET_LABEL]: marketRecords(root),
    ...Object.fromEntries(SELLER_LABELS.map((l) => [l, sellerPitch(l, root)])),
  };
  const addrOf: Record<string, string> = { root: owner.address, [MARKET_LABEL]: market.address, ...Object.fromEntries(SELLER_LABELS.map((l) => [l, sellers[l].address])) };
  for (const slot of ["root", ...SUBNAMES]) {
    const dns = dnsEncode(fullName(slot), 255);
    // Initial records are written inside initialize(), saving a tx per key.
    const initCalls = [
      ...Object.entries(desired[slot]).map(([k, v]) => resIface.encodeFunctionData("setText", [dns, k, v])),
      resIface.encodeFunctionData("setAddress", [dns, 60n, addrOf[slot]]),
    ];
    await deployProxy(
      owner, `deploy-resolver-${slot}`, ADDR.permissionedResolverImpl,
      resIface.encodeFunctionData("initialize", [[{ account: owner.address, roleBitmap: RES_OWNER_ROOT }], initCalls]),
      slot, state.resolverSalts!, state.resolvers!,
    );
  }
  const resolvers = state.resolvers!;

  console.log("4. register via commit-reveal");
  const registeredOwner = (await ethRegistry.findOwner(label)) as string;
  if (registeredOwner !== ZeroAddress) {
    if (getAddress(registeredOwner) !== owner.address) throw new Error(`${root} is owned by ${registeredOwner}`);
    console.log("  already registered to owner");
  } else {
    const duration = (await registrar.MIN_REGISTER_DURATION()) as bigint;
    state.duration = duration.toString();
    state.commitSecret ??= hexlify(randomBytes(32));
    saveState(state);
    const commitment = (await registrar.makeCommitment(label, owner.address, state.commitSecret, registry, resolvers.root, duration, ZeroHash)) as string;
    const minAge = Number(await registrar.MIN_COMMITMENT_AGE());
    const maxAge = Number(await registrar.MAX_COMMITMENT_AGE());
    let at = Number(await registrar.commitmentAt(commitment));
    if (at === 0 || (await chainNow()) > at + maxAge) {
      await send("commit", registrar.commit(commitment));
      at = Number(await registrar.commitmentAt(commitment));
    }
    for (;;) {
      const left = at + minAge + 1 - (await chainNow());
      if (left < 0) break;
      console.log(`  waiting ${left + 1}s for MIN_COMMITMENT_AGE (${minAge}s)`);
      await sleep(Math.min(left + 1, 15) * 1000);
    }
    const [base, premium] = (await registrar.getRegisterPrice(label, duration, ADDR.mockUsdc)) as [bigint, bigint];
    const price = base + premium;
    console.log(`  price ${formatUnits(price, 6)} mock USDC for ${Number(duration) / 86400} days`);
    if (((await usdc.balanceOf(owner.address)) as bigint) < price) await send("mint-usdc", usdc.mint(owner.address, price));
    if (((await usdc.allowance(owner.address, ADDR.ethRegistrar)) as bigint) < price) await send("approve-usdc", usdc.approve(ADDR.ethRegistrar, price));
    await send("register", registrar.register(label, owner.address, state.commitSecret, registry, resolvers.root, duration, ADDR.mockUsdc, ZeroHash));
  }
  if (state.commitSecret) {
    delete state.commitSecret;
    saveState(state);
  }

  console.log("5. registry wiring + subnames");
  const nameReg = userRegistry(registry, owner);
  const [parent, parentLabel] = (await nameReg.getParent()) as [string, string];
  if (getAddress(parent) !== getAddress(ADDR.ethRegistry) || parentLabel !== label) await send("setParent-registry", nameReg.setParent(ADDR.ethRegistry, label));
  else console.log("  registry parent ok");
  const expiry = (await ethRegistry.findExpiry(label)) as bigint;
  for (const sub of SUBNAMES) {
    if (((await nameReg.findOwner(sub)) as string) === ZeroAddress) {
      await send(`register-${sub}`, nameReg.register(sub, owner.address, ZeroAddress, resolvers[sub], REG_OWNER_TOKEN, expiry));
    } else console.log(`  ${sub}.${root} registered`);
    const ur = await urResolverOf(fullName(sub));
    if (getAddress(ur) !== getAddress(resolvers[sub])) throw new Error(`${sub}.${root}: UR finds resolver ${ur}, expected ${resolvers[sub]}`);
  }

  console.log("6. per-key setter roles (grantSetterRoles, one multicall per resolver)");
  const grantsFor = (slot: string): [Wallet, readonly string[]][] => {
    if (slot === MARKET_LABEL) return [[market, STATS_KEYS]];
    if ((SELLER_LABELS as string[]).includes(slot)) return [[sellers[slot], PITCH_KEYS], [market, STATS_KEYS]];
    return [];
  };
  for (const slot of SUBNAMES) {
    const res = resolverAt(resolvers[slot], owner);
    const dns = dnsEncode(fullName(slot), 255);
    const calls: string[] = [];
    for (const [who, keys] of grantsFor(slot)) {
      for (const k of keys) {
        if (await res.hasRoles(BigInt(id(k)), RES.SET_TEXT, who.address)) continue;
        calls.push(resIface.encodeFunctionData("grantSetterRoles", [resIface.encodeFunctionData("setText", [dns, k, ""]), who.address]));
      }
    }
    if (calls.length) await send(`grant-${slot}`, res.multicall(calls));
    else console.log(`  ${slot}: roles in place`);
  }

  console.log("7. owner records (read back through the Universal Resolver)");
  for (const slot of ["root", ...SUBNAMES]) {
    const name = fullName(slot);
    const dns = dnsEncode(name, 255);
    const calls: string[] = [];
    for (const [k, v] of Object.entries(desired[slot])) {
      if ((await urText(name, k)) !== v) calls.push(resIface.encodeFunctionData("setText", [dns, k, v]));
    }
    if (calls.length) await send(`records-${slot}`, resolverAt(resolvers[slot], owner).multicall(calls));
    else console.log(`  ${name}: ${Object.keys(desired[slot]).length} records ok`);
  }

  console.log("8. market key: payTo on each name (stats role)");
  const payTo: Record<string, string> = {};
  const idEnv: Record<string, string> = { [MARKET_LABEL]: "CW_MARKET_ID", momo: "CW_MOMO_ID", newsy: "CW_NEWSY_ID" };
  for (const sub of SUBNAMES) {
    const hid = env(idEnv[sub], false);
    if (hid) payTo[sub] = `hedera:testnet:${hid}`;
  }
  for (const [sub, v] of Object.entries(payTo)) {
    const name = fullName(sub);
    if ((await urText(name, "callwise.payTo")) === v) {
      console.log(`  ${name}: callwise.payTo ok`);
      continue;
    }
    await send(`payTo-${sub}`, resolverAt(resolvers[sub], market).setText(dnsEncode(name, 255), "callwise.payTo", v));
  }

  if (env("CALLWISE_ENS", false) !== root) {
    setEnvLine("CALLWISE_ENS", root);
    console.log(`  CALLWISE_ENS=${root} written to .env`);
  }

  const spent = startBal - (await provider.getBalance(owner.address));
  console.log(`\nDone. ${root}`);
  console.log(`  registry ${addrLink(registry)}`);
  for (const slot of ["root", ...SUBNAMES]) console.log(`  resolver ${slot.padEnd(6)} ${addrLink(resolvers[slot])}`);
  console.log(`  owner spent this run: ${formatEther(spent)} ETH (budget ${formatEther(BUDGET)})`);
  if (spent > BUDGET) console.log("  WARNING: over budget");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
