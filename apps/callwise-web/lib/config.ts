// Public configuration: endpoints and ids only.
export const API = (process.env.NEXT_PUBLIC_CALLWISE_API ?? "").replace(/\/+$/, "");
export const TOPIC = process.env.NEXT_PUBLIC_CALLWISE_TOPIC || "";
export const GITHUB = process.env.NEXT_PUBLIC_CALLWISE_GITHUB || "https://github.com/RomarioKavin1/callwise";
export const ENS_APP = (process.env.NEXT_PUBLIC_ENS_APP_BASE || "https://sepolia.app.ens.domains").replace(/\/+$/, "");

export const hashscan = {
  home: "https://hashscan.io/testnet",
  topic: (id: string) => `https://hashscan.io/testnet/topic/${id}`,
  /** Hedera tx id "0.0.x@sec.nanos" -> HashScan's "0.0.x-sec-nanos" form. */
  tx: (txId: string) => `https://hashscan.io/testnet/transaction/${txId.replace("@", "-").replace(/\.(\d+)$/, "-$1")}`,
};

export const ensProfile = (name: string) => `${ENS_APP}/${name}`;
