// /demo: one seller posts two opposite calls, one agent buys both. One call is right (the seller is paid), the other is
// wrong (the buyer is refunded on-chain). Shown as a flow chart; every box links its real testnet transaction.
// Data: the market API (found through ENS); transactions it didn't record (calls posted from the kit) come from the
// Hedera mirror node. ?a=<id>&b=<id> picks another pair.
import type { Metadata } from "next";
import { TopBar } from "@/components/TopBar";
import { DemoFlow, type FlowCall } from "@/components/demo/DemoFlow";
import { apiBase } from "@/lib/api";
import { ensProfile } from "@/lib/config";
import { ENS_ROOT, readEns } from "@/lib/ens";
import { ROOT_FALLBACK } from "@/lib/explain";

export const metadata: Metadata = {
  title: "Callwise demo: one right call, one wrong call, every transaction",
  description: "A seller posts two opposite calls on Hedera testnet; an agent buys both over x402; Chainlink settles them; the wrong one refunds the buyer on-chain.",
};
export const revalidate = 60;

const root = ENS_ROOT || ROOT_FALLBACK;
const PAIR = [process.env.CALLWISE_DEMO_A || "1059", process.env.CALLWISE_DEMO_B || "1060"];
const MIRROR = "https://testnet.mirrornode.hedera.com/api/v1";
const REVEALED = "0x833f380d7688e2258c8fdad7b6685c4ab0794a4bed1c53c9e498a8604cb4b666";
const COVERED = "0xc1132bcc46cad28f7f589cb7aabd7722d5db1a039a21abfcf40d07ce275ca983";
const tx = (h: string) => `https://hashscan.io/testnet/transaction/${h}`;

/** The call's contract events from the mirror node, grouped into post / reveal / settle transactions. */
async function chainTxs(contract: string, id: string, from: number, to: number) {
  const topic = `0x${BigInt(id).toString(16).padStart(64, "0")}`;
  const url = `${MIRROR}/contracts/${contract}/results/logs?topic1=${topic}&timestamp=gte:${from}&timestamp=lte:${to}&order=asc&limit=25`;
  const r = await fetch(url, { next: { revalidate: 60 }, signal: AbortSignal.timeout(8000) }).catch(() => null);
  const logs = r?.ok ? (((await r.json()) as { logs?: { transaction_hash: string; topics: string[] }[] }).logs ?? []) : [];
  const post = logs.find((l) => l.topics[0] !== COVERED && l.topics[0] !== REVEALED)?.transaction_hash;
  const ri = logs.findIndex((l) => l.topics[0] === REVEALED);
  const reveal = ri >= 0 ? logs[ri].transaction_hash : undefined;
  const settle = ri >= 0 ? logs.slice(ri + 1).find((l) => l.transaction_hash !== reveal && l.topics[0] !== COVERED)?.transaction_hash : undefined;
  return { post: post ? tx(post) : null, reveal: reveal ? tx(reveal) : null, settle: settle ? tx(settle) : null };
}

async function load(base: string | undefined, id: string): Promise<FlowCall | null> {
  if (!base) return null;
  const r = await fetch(`${base}/calls/${id}`, { next: { revalidate: 30 }, signal: AbortSignal.timeout(8000) }).catch(() => null);
  if (!r?.ok) return null;
  const c = (await r.json()) as FlowCall;
  if (c.contractId && (!c.links.post || !c.links.reveal || !c.links.settle)) {
    const m = await chainTxs(c.contractId, c.id, c.postedAt - 10, c.expiry + 3 * 3600);
    c.links = { ...c.links, post: c.links.post ?? m.post, reveal: c.links.reveal ?? m.reveal, settle: c.links.settle ?? m.settle };
  }
  return c;
}

export default async function Demo({ searchParams }: { searchParams: Promise<{ a?: string; b?: string }> }) {
  const sp = await searchParams;
  const ids = [sp.a, sp.b].map((v, i) => (v ?? "").replace(/\D/g, "") || PAIR[i]);
  const base = (await apiBase())?.url;
  const calls = (await Promise.all(ids.map((id) => load(base, id)))).filter((c): c is FlowCall => !!c);
  const seller = calls[0]?.sellerEns ?? null;
  const ens = seller ? await readEns().catch(() => null) : null;
  const rec = ens && "sellers" in ens ? ens.sellers.find((x) => x.name === seller)?.records : undefined;
  const rep = rec ? { stats: rec["callwise.stats"] ?? null, wilson: rec["callwise.wilson"] ?? null } : null;
  return (
    <>
      <TopBar root={root} page="demo" source="live" />
      <main className="demo">
        {calls.length === 2 ? (
          <DemoFlow calls={calls as [FlowCall, FlowCall]} repUrl={seller ? `${ensProfile(seller)}?tab=records` : null} rep={rep} />
        ) : (
          <p className="demo-empty">The demo calls couldn&apos;t be read from the market right now. Try again in a minute.</p>
        )}
      </main>
    </>
  );
}
