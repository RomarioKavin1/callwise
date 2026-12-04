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

/**
 * How to run the kit, for the hints it prints: `callwise` when it was started through the `callwise` bin (after
 * `npm link`), else `npx tsx cli.ts` from the kit folder, as the README shows.
 */
export const RUN = /(?:^|[\\/])callwise$/.test(process.argv[1] ?? "") ? "callwise" : "npx tsx cli.ts";

/** `~/…` for paths under HOME (for printing). */
export const tildePath = (p: string) => (process.env.HOME && p.startsWith(process.env.HOME) ? "~" + p.slice(process.env.HOME.length) : p);

/**
 * The posting cadence, as the market runs it (apps/callwise-market config POST_INTERVAL_S, default 3600): each house
 * seller posts once an hour, the two staggered by half an hour.
 */
export const CADENCE = "each house seller posts once an hour, staggered, so a new call opens about every 30 min; a call can be bought only in its first 15 min";
