// Setup state (packages/ens/.state.json, gitignored) and the records Hearsay publishes.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { env } from "./env.ts";

export interface EnsState {
  label?: string;
  name?: string;
  registry?: string; // UserRegistry for <name>
  registrySalt?: string;
  brakeRegistry?: string; // UserRegistry for brake.<name>
  brakeRegistrySalt?: string;
  resolver?: string; // PermissionedResolver
  resolverSalt?: string;
  commitSecret?: string;
  commitTx?: string;
  registerTx?: string;
  duration?: string;
  txs?: Record<string, string>;
}

export const STATE_FILE = join(dirname(fileURLToPath(import.meta.url)), "..", ".state.json");

export function loadState(): EnsState {
  return existsSync(STATE_FILE) ? (JSON.parse(readFileSync(STATE_FILE, "utf8")) as EnsState) : {};
}

export function saveState(s: EnsState): void {
  writeFileSync(STATE_FILE, JSON.stringify(s, null, 2) + "\n");
}

export const DEFAULT_BAND = "40-60";
const DEFAULT_HEDERA_ACCOUNT = "0.0.10513939";

/** Text records written on the main name. Values come from .env where they exist. */
export function desiredRecords(): Record<string, string> {
  const account = env("HEDERA_OPERATOR_ID", false) || DEFAULT_HEDERA_ACCOUNT;
  const topic = env("HCS_TOPIC_ID", false) || "pending";
  const network = env("HEDERA_NETWORK", false) || "testnet";
  const url = env("HEARSAY_URL", false) || "https://example.invalid/hearsay";
  return {
    "hearsay.band": DEFAULT_BAND,
    description:
      "Hearsay: a Hedera DeFi agent that treats every input as testimony, never an order. It trades only toward the owner's hearsay.band.",
    // ENSIP-26-style agent context: where the agent acts and where its audit trail lives.
    "agent-context": JSON.stringify({
      agent: "hearsay",
      chain: `hedera:${network}`,
      account,
      hcsTopic: topic,
      policy: "trade only toward text(hearsay.band); brake subnames under brake.<name> pause it",
    }),
    url,
    "hearsay.hedera.account": account,
    "hearsay.hcs.topic": topic,
  };
}
