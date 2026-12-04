// Fixed testnet facts and defaults for the Callwise buyer kit. Everything here can be overridden by env.
export const KIT = {
  /** The Callwise ENS root on Sepolia. Everything else (market endpoint, sellers, stats) is read from it. */
  ensRoot: process.env.CALLWISE_ENS || "callwise-a82de4.eth",
  sepoliaRpc: process.env.SEPOLIA_RPC || "https://ethereum-sepolia-rpc.publicnode.com",
  /** ENSv2 Universal Resolver on Sepolia. */
  universalResolver: "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe",
  mirror: "https://testnet.mirrornode.hedera.com/api/v1",
  hashio: process.env.CALLWISE_HEDERA_RPC || "https://testnet.hashio.io/api",
  network: "hedera:testnet" as const,
  /** The most the kit will ever sign for one call, in tinybar (the price is 1 HBAR). */
  maxPriceTinybar: BigInt(process.env.CALLWISE_MAX_PRICE_TINYBAR || 100_000_000),
};

export const ECON = { price: 1.0, cover: 0.6, bond: 0.6 };

export const hashscan = {
  /** Accepts a consensus timestamp, an EVM tx hash, or a tx id in either `0.0.N@s.n` or `0.0.N-s-n` form. */
  tx: (idOrTs: string) => `https://hashscan.io/testnet/transaction/${idOrTs.includes("@") ? idOrTs.replace("@", "-").replace(/\.(\d+)$/, "-$1") : idOrTs}`,
  account: (id: string) => `https://hashscan.io/testnet/account/${id}`,
  contract: (id: string) => `https://hashscan.io/testnet/contract/${id}`,
  topic: (id: string) => `https://hashscan.io/testnet/topic/${id}`,
};
