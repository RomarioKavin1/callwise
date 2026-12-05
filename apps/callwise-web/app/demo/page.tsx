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

export default async function Demo({ searchParams }: { searchParams: Promise<{ call?: string; all?: string }> }) {
  const sp = await searchParams;
  const id = (sp.call ?? "").replace(/\D/g, "");
  const base = await apiBase();
  let call: DemoData["call"] | null = null;
  if (id && base) {
    const r = await fetch(`${base.url}/calls/${id}`, { cache: "no-store", signal: AbortSignal.timeout(8000) }).catch(() => null);
    if (r?.ok) call = (await r.json()) as DemoData["call"];
  }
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
