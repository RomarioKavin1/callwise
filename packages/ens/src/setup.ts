// pnpm --filter ens setup
// Idempotent: registers hearsay-<6 hex>.eth on Sepolia ENSv2 with its own UserRegistry, a brake
// subregistry, a PermissionedResolver with Hearsay's records, and the page/judge delegations.
// Every step checks chain state first, so re-running only does what is missing.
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
  type Contract,
  type TransactionResponse,
} from "ethers";
import {
  ADDR,
  BAND_KEY,
  BRAKE_LABEL,
  REG,
  REG_OWNER_ROOT,
  REG_OWNER_TOKEN,
  RES,
  RES_OWNER_ROOT,
  abi,
  addrLink,
  contracts,
  getProvider,
  resolverAt,
  txLink,
  userRegistry,
} from "./config.ts";
import { env, loadEnv, setEnvLine } from "./env.ts";
import { parseBand, urText } from "./read.ts";
import { desiredRecords, loadState, saveState, type EnsState } from "./state.ts";

const provider = getProvider();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const state: EnsState = loadState();
state.txs ??= {};

async function send(step: string, p: Promise<TransactionResponse>): Promise<string> {
  const tx = await p;
  console.log(`  ${step}: sent ${txLink(tx.hash)}`);
  const rc = await tx.wait();
  if (!rc || rc.status !== 1) throw new Error(`${step} failed (${tx.hash})`);
  console.log(`  ${step}: confirmed in block ${rc.blockNumber}, gas ${rc.gasUsed}`);
  state.txs![step] = tx.hash;
  saveState(state);
  return tx.hash;
}

async function chainNow(): Promise<number> {
  return (await provider.getBlock("latest"))!.timestamp;
}

function ensureKey(key: "ENS_PAGE_KEY" | "ENS_JUDGE_KEY"): Wallet {
  let pk = env(key, false);
  if (!pk) {
    pk = Wallet.createRandom().privateKey;
    setEnvLine(key, pk);
    console.log(`  generated ${key} (written to .env, not shown)`);
  }
  return new Wallet(pk, provider);
}

async function fund(owner: Wallet, to: Wallet, label: string): Promise<void> {
  const bal = await provider.getBalance(to.address);
  if (bal >= parseEther("0.002")) {
    console.log(`  ${label} ${to.address} has ${formatEther(bal)} ETH`);
    return;
  }
  await send(`fund-${label}`, owner.sendTransaction({ to: to.address, value: parseEther("0.005") }));
}

async function deployProxy(
  owner: Wallet,
  step: string,
  impl: string,
  initData: string,
  addrKey: "registry" | "brakeRegistry" | "resolver",
  saltKey: "registrySalt" | "brakeRegistrySalt" | "resolverSalt",
): Promise<string> {
  const existing = state[addrKey];
  if (existing && (await provider.getCode(existing)) !== "0x") {
    console.log(`  ${step}: exists at ${existing}`);
    return existing;
  }
  const { factory } = contracts(owner);
  state[saltKey] ??= toBigInt(randomBytes(32)).toString();
  const salt = BigInt(state[saltKey]!);
  const predicted = (await factory.deployProxy.staticCall(impl, salt, initData)) as string;
  state[addrKey] = predicted;
  saveState(state);
  await send(step, factory.deployProxy(impl, salt, initData));
  if ((await provider.getCode(predicted)) === "0x") throw new Error(`${step}: no code at ${predicted}`);
  console.log(`  ${step}: ${addrLink(predicted)}`);
  return predicted;
}

async function main() {
  loadEnv();
  const owner = new Wallet(env("SEPOLIA_OWNER_KEY"), provider);
  console.log(`owner ${owner.address}: ${formatEther(await provider.getBalance(owner.address))} ETH`);
  if ((await provider.getCode(owner.address)) !== "0x") {
    throw new Error("owner is EIP-7702 delegated (has code); ENSv2 ERC1155 mints to it would revert");
  }

  console.log("1. page + judge keys");
  const page = ensureKey("ENS_PAGE_KEY");
  const judge = ensureKey("ENS_JUDGE_KEY");
  console.log(`  page ${page.address}\n  judge ${judge.address}`);
  await fund(owner, page, "page");
  await fund(owner, judge, "judge");

  const { registrar, ethRegistry, usdc } = contracts(owner);

  console.log("2. label");
  if (!state.label) {
    for (;;) {
      const label = `hearsay-${hexlify(randomBytes(3)).slice(2)}`;
      if (await registrar.isAvailable(label)) {
        state.label = label;
        state.name = `${label}.eth`;
        break;
      }
    }
    saveState(state);
  }
  const label = state.label!;
  const name = state.name!;
  const dns = dnsEncode(name, 255);
  console.log(`  ${name}`);

  console.log("3. registries + resolver (via VerifiableFactory)");
  const regIface = new Interface(abi("UserRegistry"));
  const resIface = new Interface(abi("PermissionedResolver"));
  const registry = await deployProxy(
    owner,
    "deploy-registry",
    ADDR.userRegistryImpl,
    regIface.encodeFunctionData("initialize", [[{ account: owner.address, roleBitmap: REG_OWNER_ROOT }]]),
    "registry",
    "registrySalt",
  );
  const brakeRegistry = await deployProxy(
    owner,
    "deploy-brake-registry",
    ADDR.userRegistryImpl,
    regIface.encodeFunctionData("initialize", [
      [
        { account: owner.address, roleBitmap: REG_OWNER_ROOT },
        { account: page.address, roleBitmap: REG.REGISTRAR },
      ],
    ]),
    "brakeRegistry",
    "brakeRegistrySalt",
  );
  const records = desiredRecords();
  // Records are written inside initialize() (role checks are skipped while initializing), saving one tx per key.
  const initCalls = [
    ...Object.entries(records).map(([k, v]) => resIface.encodeFunctionData("setText", [dns, k, v])),
    resIface.encodeFunctionData("setAddress", [dns, 60n, owner.address]),
  ];
  const resolver = await deployProxy(
    owner,
    "deploy-resolver",
    ADDR.permissionedResolverImpl,
    resIface.encodeFunctionData("initialize", [[{ account: owner.address, roleBitmap: RES_OWNER_ROOT }], initCalls]),
    "resolver",
    "resolverSalt",
  );

  console.log("4. register via commit-reveal");
  const registeredOwner = (await ethRegistry.findOwner(label)) as string;
  if (registeredOwner !== ZeroAddress) {
    if (getAddress(registeredOwner) !== owner.address) throw new Error(`${name} is owned by ${registeredOwner}`);
    console.log(`  already registered to owner`);
  } else {
    const duration = (await registrar.MIN_REGISTER_DURATION()) as bigint;
    state.duration = duration.toString();
    state.commitSecret ??= hexlify(randomBytes(32));
    saveState(state);
    const commitment = (await registrar.makeCommitment(
      label, owner.address, state.commitSecret, registry, resolver, duration, ZeroHash,
    )) as string;
    const minAge = Number(await registrar.MIN_COMMITMENT_AGE());
    const maxAge = Number(await registrar.MAX_COMMITMENT_AGE());
    let at = Number(await registrar.commitmentAt(commitment));
    if (at === 0 || (await chainNow()) > at + maxAge) {
      await send("commit", registrar.commit(commitment));
      at = Number(await registrar.commitmentAt(commitment));
    }
    for (;;) {
      const now = await chainNow();
      const left = at + minAge + 1 - now;
      if (left < 0) break;
      console.log(`  waiting ${left + 1}s for MIN_COMMITMENT_AGE (${minAge}s)`);
      await sleep(Math.min(left + 1, 15) * 1000);
    }
    const [base, premium] = (await registrar.getRegisterPrice(label, duration, ADDR.mockUsdc)) as [bigint, bigint];
    const price = base + premium;
    console.log(`  price ${formatUnits(price, 6)} mock USDC for ${Number(duration) / 86400} days`);
    if (((await usdc.balanceOf(owner.address)) as bigint) < price) await send("mint-usdc", usdc.mint(owner.address, price));
    if (((await usdc.allowance(owner.address, ADDR.ethRegistrar)) as bigint) < price) {
      await send("approve-usdc", usdc.approve(ADDR.ethRegistrar, price));
    }
    await send(
      "register",
      registrar.register(label, owner.address, state.commitSecret, registry, resolver, duration, ADDR.mockUsdc, ZeroHash),
    );
  }

  console.log("5. registry wiring");
  const nameReg = userRegistry(registry, owner);
  const brakeReg = userRegistry(brakeRegistry, owner);
  const sameParent = async (reg: Contract, parent: string, childLabel: string) => {
    const [p, l] = (await reg.getParent()) as [string, string];
    return getAddress(p) === getAddress(parent) && l === childLabel;
  };
  if (!(await sameParent(nameReg, ADDR.ethRegistry, label))) await send("setParent-registry", nameReg.setParent(ADDR.ethRegistry, label));
  else console.log("  registry parent ok");
  if (((await nameReg.findOwner(BRAKE_LABEL)) as string) === ZeroAddress) {
    const expiry = (await ethRegistry.findExpiry(label)) as bigint;
    await send(
      "register-brake",
      nameReg.register(BRAKE_LABEL, owner.address, brakeRegistry, ZeroAddress, REG_OWNER_TOKEN, expiry),
    );
  } else console.log("  brake.<name> registered");
  if (getAddress((await nameReg.getSubregistry(BRAKE_LABEL)) as string) !== getAddress(brakeRegistry)) {
    throw new Error("brake subregistry mismatch");
  }
  if (!(await sameParent(brakeReg, registry, BRAKE_LABEL))) await send("setParent-brake", brakeReg.setParent(registry, BRAKE_LABEL));
  else console.log("  brake registry parent ok");
  if (!(await brakeReg.hasRootRoles(REG.REGISTRAR, page.address))) {
    await send("grant-page-registrar", brakeReg.grantRootRoles(REG.REGISTRAR, page.address));
  } else console.log("  page key holds ROLE_REGISTRAR on brake registry");

  console.log("6. judge: setText(hearsay.band) only");
  const res = resolverAt(resolver, owner);
  const bandResource = BigInt(id(BAND_KEY));
  if (!(await res.hasRoles(bandResource, RES.SET_TEXT, judge.address))) {
    const setter = resIface.encodeFunctionData("setText", [dns, BAND_KEY, ""]);
    await send("grant-judge-band", res.grantSetterRoles(setter, judge.address));
  } else console.log("  judge already delegated");

  console.log("7. records (read back through the Universal Resolver)");
  for (const [k, v] of Object.entries(records)) {
    const cur = await urText(name, k);
    if (k === BAND_KEY) {
      // The band belongs to the owner/judge; only set it if missing or invalid.
      try {
        parseBand(cur);
        console.log(`  ${k} = ${cur}`);
        continue;
      } catch {
        /* fall through and set default */
      }
    } else if (cur === v) {
      console.log(`  ${k} = ${v.length > 60 ? v.slice(0, 57) + "..." : v}`);
      continue;
    }
    await send(`setText-${k}`, res.setText(dns, k, v));
  }

  if (env("ENS_NAME", false) !== name) {
    setEnvLine("ENS_NAME", name);
    console.log(`  ENS_NAME=${name} written to .env`);
  }

  console.log(`\nDone. ${name}`);
  console.log(`  name registry   ${addrLink(registry)}`);
  console.log(`  brake registry  ${addrLink(brakeRegistry)}`);
  console.log(`  resolver        ${addrLink(resolver)}`);
  console.log(`  owner balance   ${formatEther(await provider.getBalance(owner.address))} ETH`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
