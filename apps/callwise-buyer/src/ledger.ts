// Decision log: always a local JSONL file; also the market's `callwise-ledger` HCS topic when it exists and
// this account is allowed to submit to it (the market creates it with its own submit key).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client, PrivateKey, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import { CFG, TESTNET, type Account } from "./config.ts";

export function ledgerTopic(path = CFG.marketState): string | null {
  try {
    if (!existsSync(path)) return null;
    const s = JSON.parse(readFileSync(path, "utf8")) as { topics?: { ledger?: string } };
    return s.topics?.ledger ?? null;
  } catch {
    return null;
  }
}

/** HCS messages are ≤ 1024 B: trim the per-seller list first, then fail loudly. */
export function compact(rec: Record<string, unknown>): string {
  let s = JSON.stringify(rec);
  if (Buffer.byteLength(s) <= 1024) return s;
  s = JSON.stringify({ ...rec, s: undefined, sN: Array.isArray(rec.s) ? rec.s.length : undefined });
  if (Buffer.byteLength(s) <= 1024) return s;
  throw new Error(`decision record too large (${Buffer.byteLength(s)} B)`);
}

async function canSubmit(topic: string, acct: Account): Promise<string | null> {
  const r = await fetch(`${TESTNET.mirror}/topics/${topic}`);
  if (!r.ok) return `topic ${topic} not found on the mirror`;
  const t = (await r.json()) as { submit_key?: { key?: string } | null };
  if (!t.submit_key?.key) return null;
  const mine = PrivateKey.fromStringECDSA(acct.key).publicKey.toStringRaw().toLowerCase();
  return t.submit_key.key.toLowerCase().endsWith(mine) ? null : `topic ${topic} is submit-keyed to the market`;
}

export type LogResult = { file: string; topic: string | null; seq?: string; topicError?: string };

export async function logDecision(rec: Record<string, unknown>, acct: Account | null, opts: { dryRun: boolean }): Promise<LogResult> {
  mkdirSync(CFG.stateDir, { recursive: true });
  const line = compact(rec);
  const file = join(CFG.stateDir, "decisions.jsonl");
  appendFileSync(file, line + "\n");
  const topic = ledgerTopic();
  if (!topic || opts.dryRun || !acct) return { file, topic: null, ...(topic ? { topicError: opts.dryRun ? "dry run" : undefined } : { topicError: "no callwise-ledger topic yet" }) };
  const why = await canSubmit(topic, acct).catch((e) => `mirror: ${(e as Error).message}`);
  if (why) return { file, topic: null, topicError: why };
  const client = Client.forTestnet().setOperator(acct.id, PrivateKey.fromStringECDSA(acct.key));
  try {
    const tx = await new TopicMessageSubmitTransaction().setTopicId(topic).setMessage(line).execute(client);
    const rc = await tx.getReceipt(client);
    return { file, topic, seq: rc.topicSequenceNumber?.toString() };
  } catch (e) {
    return { file, topic: null, topicError: (e as Error).message.slice(0, 160) };
  } finally {
    client.close();
  }
}
