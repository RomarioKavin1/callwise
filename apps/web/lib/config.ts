// Public configuration. Every value here is an endpoint or an id, never an ENS record value:
// the ENS records themselves are always read live through the Universal Resolver.
export const API = (process.env.NEXT_PUBLIC_HEARSAY_API ?? "").replace(/\/+$/, "");
export const ENS_FALLBACK = process.env.NEXT_PUBLIC_HEARSAY_ENS || null;
export const TOPIC_FALLBACK = process.env.NEXT_PUBLIC_HEARSAY_TOPIC || "0.0.11716329";

export const MIRROR = "https://testnet.mirrornode.hedera.com";
export const SEPOLIA_RPC = "https://ethereum-sepolia-rpc.publicnode.com";
export const UNIVERSAL_RESOLVER = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
export const RECORD_KEYS = ["hearsay.band", "description", "agent-context", "url", "hearsay.hedera.account", "hearsay.hcs.topic"] as const;

export const POLL_MS = 5000;

export const hashscan = {
  topic: (id: string) => `https://hashscan.io/testnet/topic/${id}`,
  /** Hedera tx id "0.0.x@sec.nanos" -> HashScan's "0.0.x-sec-nanos" form. */
  tx: (txId: string) => `https://hashscan.io/testnet/transaction/${txId.replace("@", "-").replace(/\.(\d+)$/, "-$1")}`,
  /** A topic message is reachable by its consensus timestamp. */
  message: (consensusTs: string) => `https://hashscan.io/testnet/transaction/${consensusTs}`,
  account: (id: string) => `https://hashscan.io/testnet/account/${id}`,
};
export const etherscanTx = (h: string) => `https://sepolia.etherscan.io/tx/${h}`;
export const etherscanAddr = (a: string) => `https://sepolia.etherscan.io/address/${a}`;
export const GITHUB = "https://github.com/RomarioKavin1/hearsay";
