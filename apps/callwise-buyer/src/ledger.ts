// Decision log: always a local JSONL file, plus the buyer's own `callwise-decisions` HCS topic. The buyer creates
// that topic once with its own submit key (the market's `callwise-ledger` topic is submit-keyed to the market),
// and keeps the id in `<stateDir>/topic.json`. CALLWISE_DECISIONS_TOPIC overrides it.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client, PrivateKey, TopicCreateTransaction, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import { CFG, type Account } from "./config.ts";

const topicFile = () => join(CFG.stateDir, "topic.json");

export function decisionsTopic(): string | null {
  if (process.env.CALLWISE_DECISIONS_TOPIC) return process.env.CALLWISE_DECISIONS_TOPIC;
  try {
    return existsSync(topicFile()) ? ((JSON.parse(readFileSync(topicFile(), "utf8")) as { decisions?: string }).decisions ?? null) : null;
  } catch {
    return null;
  }
}

async function ensureTopic(client: Client, key: PrivateKey): Promise<string> {
  const existing = decisionsTopic();
  if (existing) return existing;
  const tx = await new TopicCreateTransaction().setTopicMemo("callwise-decisions (house buyer)").setSubmitKey(key.publicKey).execute(client);
  const id = (await tx.getReceipt(client)).topicId!.toString();
  writeFileSync(topicFile(), JSON.stringify({ decisions: id }, null, 2) + "\n");
  return id;
}

/**
 * The fields every decision record starts with. `budgetHbar` is the lifetime budget and `spentHbar` what the buyer
 * has spent against it so far (call prices plus HBAR sold in swaps); `runCycle` sets `spentHbar` again when it
 * logs, so a record that bought shows the figure after that buy.
 */
export function decisionBase(o: { ts: number; root: string; tradeEdge: number; budgetHbar: number; spentHbar: number; sellers: unknown[]; dryRun?: boolean }): Record<string, any> {
  return { kind: "decision", agent: "callwise-buyer", ts: o.ts, root: o.root, te: o.tradeEdge, budgetHbar: o.budgetHbar, spentHbar: o.spentHbar, s: o.sellers, ...(o.dryRun ? { dry: true } : {}) };
}

/** HCS messages are ≤ 1024 B: trim the per-seller list first, then fail loudly. */
export function compact(rec: Record<string, unknown>): string {
  let s = JSON.stringify(rec);
  if (Buffer.byteLength(s) <= 1024) return s;
  s = JSON.stringify({ ...rec, s: undefined, sN: Array.isArray(rec.s) ? rec.s.length : undefined });
  if (Buffer.byteLength(s) <= 1024) return s;
  throw new Error(`decision record too large (${Buffer.byteLength(s)} B)`);
}

export type LogResult = { file: string; topic: string | null; seq?: string; topicError?: string };

export async function logDecision(rec: Record<string, unknown>, acct: Account | null, opts: { dryRun: boolean }): Promise<LogResult> {
  mkdirSync(CFG.stateDir, { recursive: true });
  const line = compact(rec);
  const file = join(CFG.stateDir, "decisions.jsonl");
  appendFileSync(file, line + "\n");
  if (opts.dryRun || !acct) return { file, topic: null, topicError: opts.dryRun ? "dry run" : "no account" };
  const key = PrivateKey.fromStringECDSA(acct.key);
  const client = Client.forTestnet().setOperator(acct.id, key);
  try {
    const topic = await ensureTopic(client, key);
    const tx = await new TopicMessageSubmitTransaction().setTopicId(topic).setMessage(line).execute(client);
    const rc = await tx.getReceipt(client);
    return { file, topic, seq: rc.topicSequenceNumber?.toString() };
  } catch (e) {
    return { file, topic: null, topicError: (e as Error).message.slice(0, 160) };
  } finally {
    client.close();
  }
}
