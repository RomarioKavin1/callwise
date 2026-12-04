// The buyer's realised P&L, rebuilt from the public HCS decisions topic (mirror node). No keys, no state file.
//   pnpm --filter callwise-buyer pnl [topicId] [--json]
// Sums every `kind: "position"` record (one per closed call; the last record wins if a call was logged twice).
import { DECISIONS_TOPIC, TESTNET } from "./config.ts";
import { decisionsTopic } from "./ledger.ts";
import { summarise, type PositionRecord } from "./pnl.ts";

/** Every `position` record in a list of raw HCS messages (base64 JSON), one per call id. */
export function positionsFrom(messages: { message: string }[]): PositionRecord[] {
  const byId = new Map<string, PositionRecord>();
  for (const m of messages) {
    try {
      const r = JSON.parse(Buffer.from(m.message, "base64").toString("utf8")) as PositionRecord;
      if (r?.kind === "position" && typeof r.id === "string" && r.call) byId.set(r.id, r);
    } catch {
      /* not JSON: skip */
    }
  }
  return [...byId.values()];
}

export const summaryFrom = (ps: PositionRecord[]) => summarise(ps.map((p) => ({ callPnlHbar: p.call.pnlHbar, swapPnlHbar: p.swap?.pnlHbar ?? 0 })));

async function readTopic(topic: string): Promise<{ message: string }[]> {
  const out: { message: string }[] = [];
  let next: string | null = `/topics/${topic}/messages?limit=100&order=asc`;
  while (next) {
    const r = await fetch(`${TESTNET.mirror}${next.replace(/^\/api\/v1/, "")}`);
    if (!r.ok) throw new Error(`mirror ${next}: HTTP ${r.status}`);
    const j = (await r.json()) as { messages: { message: string }[]; links?: { next?: string | null } };
    out.push(...j.messages);
    next = j.links?.next ?? null;
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const topic = args.find((a) => /^0\.0\.\d+$/.test(a)) ?? decisionsTopic() ?? DECISIONS_TOPIC;
  const ps = positionsFrom(await readTopic(topic));
  const sum = summaryFrom(ps);
  if (args.includes("--json")) console.log(JSON.stringify({ topic, ...sum, items: ps }, null, 2));
  else {
    console.log(`topic ${topic}: ${sum.positions} closed position(s)`);
    for (const p of ps) console.log(`  #${p.id} ${p.outcome.toUpperCase().padEnd(4)} call ${p.call.pnlHbar} swap ${p.swap?.pnlHbar ?? 0}${p.swap ? ` (${p.swap.side} ${p.swap.sizeHbar} HBAR, mark ${p.swap.markHbar}, fee ${p.swap.feeHbar})` : " (no swap)"} = ${p.pnlHbar} HBAR`);
    console.log(`swap P&L ${sum.swapPnlHbar} HBAR, call P&L ${sum.callPnlHbar} HBAR, total ${sum.totalHbar} HBAR`);
  }
}
