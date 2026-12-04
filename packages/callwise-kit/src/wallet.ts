// A local buyer wallet, so nobody has to hand an agent their own private key.
//
//   wallet new  -> a fresh ECDSA key in ~/.callwise/wallet.json (mode 600, never printed) and its EVM address.
//   The user sends a few testnet HBAR to that address from their own wallet. Hedera auto-creates a *hollow*
//   account for an EVM alias that receives HBAR; it becomes a full account the first time it pays a fee for a
//   transaction signed with its key (HIP-583). x402 payments are paid for by the facilitator's fee payer, so the
//   kit completes the account itself with one tiny self-paid transfer before the first buy.
//
// Credentials, everywhere in the kit: HEDERA_ACCOUNT_ID + HEDERA_PRIVATE_KEY if set, else ~/.callwise/wallet.json.
import { AccountId, Client, Hbar, PrivateKey, TransferTransaction } from "@x402/hedera";
import { parseKey } from "./buy.ts";
import { existsSync, statSync } from "node:fs";
import { KIT, RUN, hashscan } from "./config.ts";
import { kitPath, readJson, writePrivateJson } from "./store.ts";

export type WalletFile = { v: 1; type: "ECDSA_SECP256K1"; network: "testnet"; evm: string; privateKey: string; accountId?: string; createdAt: string };
export type Account = { id: string; key: string; evm: string; source: "env" | "wallet" };

export const walletPath = () => kitPath("wallet.json");

export function readWallet(): WalletFile | null {
  const p = walletPath();
  if (!existsSync(p)) return null;
  const w = readJson<WalletFile>(p, null as never);
  if (!w?.privateKey || !w.evm) throw new Error(`${p} is not a Callwise wallet`);
  return w;
}

/** Generate and save a new key. Refuses to overwrite an existing wallet (it may hold HBAR). */
export function newWallet(): { evm: string; path: string } {
  const p = walletPath();
  if (existsSync(p)) throw new Error(`a wallet already exists at ${p}; move it away first if you really want a new one (it may hold HBAR)`);
  const key = PrivateKey.generateECDSA();
  const evm = "0x" + key.publicKey.toEvmAddress();
  writePrivateJson(p, { v: 1, type: "ECDSA_SECP256K1", network: "testnet", evm, privateKey: "0x" + key.toStringRaw(), createdAt: new Date().toISOString() } satisfies WalletFile);
  return { evm, path: p };
}

/** File mode of the wallet (e.g. "600"), for status output. */
export const walletMode = () => (existsSync(walletPath()) ? (statSync(walletPath()).mode & 0o777).toString(8) : null);

type MirrorAccount = { account: string; evm_address?: string; key?: { _type?: string; key?: string } | null; balance?: { balance?: number } };

async function mirrorAccount(idOrEvm: string): Promise<MirrorAccount | null> {
  const r = await fetch(`${KIT.mirror}/accounts/${idOrEvm}`, { signal: AbortSignal.timeout(15_000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`mirror node /accounts/${idOrEvm}: HTTP ${r.status}`);
  return (await r.json()) as MirrorAccount;
}

export type WalletStatus = {
  evm: string;
  path: string;
  mode: string | null;
  accountId: string | null;
  balanceHbar: number | null;
  /** Auto-created from an EVM alias but not yet completed (no key on the account). */
  hollow: boolean | null;
  links: { account: string | null };
};

/** Public facts about the local wallet. Never returns the key. */
export async function walletStatus(): Promise<WalletStatus | null> {
  const w = readWallet();
  if (!w) return null;
  const a = await mirrorAccount(w.evm);
  if (a?.account && w.accountId !== a.account) writePrivateJson(walletPath(), { ...w, accountId: a.account });
  return {
    evm: w.evm,
    path: walletPath(),
    mode: walletMode(),
    accountId: a?.account ?? null,
    balanceHbar: a ? (a.balance?.balance ?? 0) / 1e8 : null,
    hollow: a ? !a.key?.key : null,
    links: { account: a?.account ? hashscan.account(a.account) : null },
  };
}

/**
 * Complete a hollow account (HIP-583): the account pays the fee for a 1-tinybar transfer to the network fee
 * account 0.0.98, signed with its own key. Returns the tx id, or null if the account was already complete.
 */
export async function completeWallet(): Promise<{ txId: string; link: string } | null> {
  const st = await walletStatus();
  if (!st) throw new Error(`no wallet: run \`${RUN} wallet new\``);
  if (!st.accountId) throw new Error(`no Hedera account at ${st.evm} yet: send it a few testnet HBAR first`);
  if (!st.hollow) return null;
  const w = readWallet()!;
  const client = Client.forTestnet().setOperator(AccountId.fromString(st.accountId), parseKey(w.privateKey));
  try {
    const tx = await new TransferTransaction()
      .addHbarTransfer(st.accountId, Hbar.fromTinybars(-1))
      .addHbarTransfer("0.0.98", Hbar.fromTinybars(1))
      .setTransactionMemo("callwise: complete hollow account")
      .execute(client);
    await tx.getReceipt(client);
    const txId = tx.transactionId.toString();
    return { txId, link: hashscan.tx(txId) };
  } finally {
    client.close();
  }
}

/**
 * The buyer's account: env HEDERA_ACCOUNT_ID + HEDERA_PRIVATE_KEY if set, else ~/.callwise/wallet.json,
 * else a clear error. `evm` is the account's EVM address (its alias if it has one).
 */
export async function loadAccount(env: NodeJS.ProcessEnv = process.env, opts: { resolve?: boolean; role?: "buyer" | "seller" } = {}): Promise<Account> {
  const resolve = opts.resolve ?? true;
  const id = env.HEDERA_ACCOUNT_ID?.trim();
  const key = env.HEDERA_PRIVATE_KEY?.trim();
  if (id || key) {
    if (!id || !/^0\.0\.\d+$/.test(id)) throw new Error("HEDERA_PRIVATE_KEY is set but HEDERA_ACCOUNT_ID (0.0.N) is not; set both, or unset both to use the local wallet");
    if (!key) throw new Error("HEDERA_ACCOUNT_ID is set but HEDERA_PRIVATE_KEY is not; set both, or unset both to use the local wallet");
    const pk = parseKey(key);
    let evm = pk.type === "secp256k1" ? "0x" + pk.publicKey.toEvmAddress() : "0x" + AccountId.fromString(id).toEvmAddress();
    if (resolve) {
      const a = await mirrorAccount(id).catch(() => null);
      if (a?.evm_address) evm = a.evm_address;
    }
    return { id, key, evm: evm.toLowerCase(), source: "env" };
  }
  const w = readWallet();
  if (!w) throw new Error(`no ${opts.role ?? "buyer"} account: run \`${RUN} wallet new\` (a local key you fund with a few testnet HBAR), or set HEDERA_ACCOUNT_ID and HEDERA_PRIVATE_KEY`);
  let accountId = w.accountId ?? null;
  if (!accountId && resolve) {
    accountId = (await mirrorAccount(w.evm))?.account ?? null;
    if (accountId) writePrivateJson(walletPath(), { ...w, accountId });
  }
  if (!accountId) throw new Error(`your wallet ${w.evm} has no Hedera account yet: send it a few testnet HBAR from your own wallet, then run \`${RUN} wallet\``);
  return { id: accountId, key: w.privateKey, evm: w.evm.toLowerCase(), source: "wallet" };
}

/** An account's HBAR balance from the mirror node; null when it can't be read (never blocks on a mirror outage). */
export async function balanceHbar(idOrEvm: string): Promise<number | null> {
  const a = await mirrorAccount(idOrEvm).catch(() => null);
  return a ? (a.balance?.balance ?? 0) / 1e8 : null;
}

const fmtHbar = (x: number) => String(Math.round(x * 1e4) / 1e4);

/** "wallet has X HBAR; <what> needs about Y. Fund <account> and retry", or null when the balance is enough or unknown. */
export function fundsProblem(haveHbar: number | null, needHbar: number, account: string, what: string): string | null {
  if (haveHbar === null || haveHbar + 1e-9 >= needHbar) return null;
  return `wallet has ${fmtHbar(haveHbar)} HBAR; ${what} needs about ${fmtHbar(needHbar)}. Fund ${account} and retry`;
}

/** Throw the funding hint when `account` holds less than `needHbar` (per the mirror node). */
export async function assertFunds(account: string, needHbar: number, what: string, balance: (id: string) => Promise<number | null> = balanceHbar): Promise<void> {
  const bad = fundsProblem(await balance(account), needHbar, account, what);
  if (bad) throw new Error(bad);
}

export const FUND_HELP =
  "Send a few testnet HBAR to this address from your own wallet (HashPack, or the portal.hedera.com faucet). Your own key never leaves your wallet; this one only ever holds what you send it.";
