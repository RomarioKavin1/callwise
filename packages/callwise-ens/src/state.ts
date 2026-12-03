// Setup state: packages/callwise-ens/state.json (committed; holds names, addresses and tx hashes, never keys).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface CallwiseEnsState {
  label?: string;
  name?: string;
  registry?: string; // UserRegistry holding market / momo / newsy
  registrySalt?: string;
  /** One PermissionedResolver per name: "root", "market", "momo", "newsy". */
  resolvers?: Record<string, string>;
  resolverSalts?: Record<string, string>;
  /** Only needed between commit and register; dropped once registered. */
  commitSecret?: string;
  duration?: string;
  txs?: Record<string, string>;
}

export const STATE_FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "state.json");

export function loadState(): CallwiseEnsState {
  return existsSync(STATE_FILE) ? (JSON.parse(readFileSync(STATE_FILE, "utf8")) as CallwiseEnsState) : {};
}

export function saveState(s: CallwiseEnsState): void {
  writeFileSync(STATE_FILE, JSON.stringify(s, null, 2) + "\n");
}
