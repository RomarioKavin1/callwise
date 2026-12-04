import { MIRROR } from "./config";
import { GENESIS, parseRecord, type DecisionRecord } from "./record";

export type FeedItem = {
  seq: number;
  consensusTs: string;
  /** The exact message bytes as submitted (base64-decoded). */
  bytes: Uint8Array;
  json: string;
  record: DecisionRecord | null;
  /** sha256 of this message's exact bytes. */
  hash: string;
  /** true/false once the previous message is known; null when it is outside the fetched window. */
  chainOk: boolean | null;
  expectedPrev: string | null;
};

type MirrorMsg = { sequence_number: number; consensus_timestamp: string; message: string };

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Last `limit` messages, newest first, each checked against its predecessor:
 * prevHash must equal sha256(previous message's exact bytes), or the genesis hash for sequence 1.
 * One extra message is fetched so the oldest shown row can be checked too.
 */
export async function fetchFeed(topicId: string, limit = 25, signal?: AbortSignal): Promise<FeedItem[]> {
  const res = await fetch(`${MIRROR}/api/v1/topics/${topicId}/messages?order=desc&limit=${limit + 1}`, { signal, cache: "no-store" });
  if (!res.ok) throw new Error(`mirror node ${res.status}`);
  const body = (await res.json()) as { messages?: MirrorMsg[] };
  const msgs = body.messages ?? [];
  const dec = new TextDecoder();
  const items = await Promise.all(
    msgs.map(async (m) => {
      const bytes = b64ToBytes(m.message);
      const json = dec.decode(bytes);
      let record: DecisionRecord | null = null;
      try {
        record = parseRecord(JSON.parse(json));
      } catch {
        record = null;
      }
      return { seq: m.sequence_number, consensusTs: m.consensus_timestamp, bytes, json, record, hash: await sha256Hex(bytes), chainOk: null, expectedPrev: null } as FeedItem;
    }),
  );
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const prev = items[i + 1];
    if (it.seq === 1) it.expectedPrev = GENESIS;
    else if (prev && prev.seq === it.seq - 1) it.expectedPrev = prev.hash;
    if (it.expectedPrev !== null) it.chainOk = it.record?.prevHash === it.expectedPrev;
  }
  return items.slice(0, limit);
}

/** Records (oldest first) whose readerHash matches — used to find where the demo relay was read live. */
export async function findByReaderHash(topicId: string, readerHash: string, signal?: AbortSignal) {
  const res = await fetch(`${MIRROR}/api/v1/topics/${topicId}/messages?order=asc&limit=100`, { signal, cache: "no-store" });
  if (!res.ok) return [];
  const body = (await res.json()) as { messages?: MirrorMsg[] };
  const dec = new TextDecoder();
  const out: { seq: number; consensusTs: string; record: DecisionRecord }[] = [];
  for (const m of body.messages ?? []) {
    try {
      const rec = parseRecord(JSON.parse(dec.decode(b64ToBytes(m.message))));
      if (rec?.readerHash === readerHash) out.push({ seq: m.sequence_number, consensusTs: m.consensus_timestamp, record: rec });
    } catch {
      /* skip malformed */
    }
  }
  return out;
}
