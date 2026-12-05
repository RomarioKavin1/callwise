// /demo?call=<id>: one real call walked through step by step, every step backed by its on-chain proof.
// Data is read live from the market API (found through ENS) and from the seller's ENS records. Space or → shows the
// next step (for screen recording); ?all=1 shows every step at once.
import type { Metadata } from "next";
import { TopBar } from "@/components/TopBar";
import { DemoSteps, type DemoData } from "@/components/demo/DemoSteps";
import { apiBase } from "@/lib/api";
import { ensProfile } from "@/lib/config";
import { ENS_ROOT, readEns } from "@/lib/ens";
import { ROOT_FALLBACK } from "@/lib/explain";

export const metadata: Metadata = { title: "Callwise live demo: one call, every proof", description: "One real Callwise call on Hedera testnet, from sealed post to x402 buy to Chainlink settlement and ENS record." };
export const dynamic = "force-dynamic";

const root = ENS_ROOT || ROOT_FALLBACK;

/** A call posted straight from the kit has no post link in the market API: find its first contract event on the mirror node. */
async function postTx(contract: string, id: string, postedAt: number): Promise<string | null> {
  const topic = `0x${BigInt(id).toString(16).padStart(64, "0")}`;
  const url = `https://testnet.mirrornode.hedera.com/api/v1/contracts/${contract}/results/logs?topic1=${topic}&timestamp=gte:${postedAt - 10}&timestamp=lte:${postedAt + 300}&order=asc&limit=1`;
  const r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(8000) }).catch(() => null);
  const log = r?.ok ? ((await r.json()) as { logs?: { transaction_hash?: string }[] }).logs?.[0] : undefined;
  return log?.transaction_hash ? `https://hashscan.io/testnet/transaction/${log.transaction_hash}` : null;
}

export default async function Demo({ searchParams }: { searchParams: Promise<{ call?: string; all?: string }> }) {
  const sp = await searchParams;
  const id = (sp.call ?? "").replace(/\D/g, "");
  const base = await apiBase();
  let call: DemoData["call"] | null = null;
  if (id && base) {
    const r = await fetch(`${base.url}/calls/${id}`, { cache: "no-store", signal: AbortSignal.timeout(8000) }).catch(() => null);
    if (r?.ok) call = (await r.json()) as DemoData["call"];
  }
  if (call && !call.links.post && call.contractId) call.links.post = await postTx(call.contractId, call.id, call.postedAt);
  const ens = await readEns().catch(() => null);
  const seller = call && ens && "sellers" in ens ? ens.sellers.find((s) => s.name === call!.sellerEns) ?? null : null;
  return (
    <>
      <TopBar root={root} page="how" source="live" />
      <main className="demo">
        {call ? (
          <DemoSteps
            all={sp.all === "1"}
            data={{
              call,
              root,
              market: base?.url ?? "",
              ensRecords: seller?.records ?? null,
              ensProfile: call.sellerEns ? ensProfile(call.sellerEns) : null,
            }}
          />
        ) : (
          <p className="demo-empty">Add ?call=&lt;id&gt; to walk through a call.</p>
        )}
      </main>
    </>
  );
}
