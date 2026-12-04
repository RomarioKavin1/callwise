import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client, PrivateKey, TopicCreateTransaction, TopicId, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import { assertSize } from "@hearsay/guard";
import type { BrakeState } from "./brakes.js";
import { waitForTopicMessage } from "./hedera.js";

/** Worker state, kept out of .env and out of git. */
export type WorkerState = { topicId?: string; cycle: number; lastRecordJson: string | null; brake?: BrakeState };

/** State lives in $HEARSAY_DATA_DIR when set (the deployed container mounts a volume there), else apps/worker. */
const STATE_PATH = join(process.env.HEARSAY_DATA_DIR || join(dirname(fileURLToPath(import.meta.url)), ".."), ".state.json");

export function loadState(): WorkerState {
  if (!existsSync(STATE_PATH)) return { cycle: 0, lastRecordJson: null };
  return { cycle: 0, lastRecordJson: null, ...JSON.parse(readFileSync(STATE_PATH, "utf8")) };
}

export function saveState(s: WorkerState): void {
  writeFileSync(STATE_PATH, JSON.stringify(s, null, 2) + "\n");
}

/** Use HCS_TOPIC_ID, else the topic in .state.json, else create one (submit key = the agent's key). */
export async function ensureTopic(client: Client, key: PrivateKey, state: WorkerState): Promise<{ topicId: string; created: boolean; txId?: string }> {
  const fromEnv = process.env.HCS_TOPIC_ID?.trim();
  if (fromEnv) return { topicId: fromEnv, created: false };
  if (state.topicId) return { topicId: state.topicId, created: false };
  const tx = await new TopicCreateTransaction()
    .setTopicMemo("hearsay decision records v1")
    .setSubmitKey(key.publicKey) // only the agent can write; no admin key, so the trail can't be deleted
    .execute(client);
  const receipt = await tx.getReceipt(client);
  const topicId = receipt.topicId!.toString();
  state.topicId = topicId;
  saveState(state);
  return { topicId, created: true, txId: tx.transactionId.toString() };
}

export async function submitRecord(client: Client, topicId: string, json: string) {
  assertSize(json);
  const tx = await new TopicMessageSubmitTransaction().setTopicId(TopicId.fromString(topicId)).setMessage(json).execute(client);
  const receipt = await tx.getReceipt(client);
  return { txId: tx.transactionId.toString(), seq: Number(receipt.topicSequenceNumber), status: receipt.status.toString() };
}

/** Read the message back from the mirror node and check it is byte-for-byte what we sent. */
export async function readBack(topicId: string, seq: number, expected: string) {
  const msg = await waitForTopicMessage(topicId, seq);
  return { ...msg, exact: msg.text === expected };
}
