import { Books } from "@/components/Books";
import { Builders } from "@/components/Builders";
import { CallBoard } from "@/components/CallBoard";
import { EnsPanel } from "@/components/EnsPanel";
import { Hero } from "@/components/HeroArt";
import { HowItWorks } from "@/components/HowItWorks";
import { Proof } from "@/components/Proof";
import { Receipts } from "@/components/Receipts";
import { TopBar } from "@/components/TopBar";
import { Trust } from "@/components/Trust";
import { getBoard } from "@/lib/api";
import { ENS_APP, GITHUB, TOPIC, hashscan } from "@/lib/config";
import { content } from "@/lib/content";
import { readEns } from "@/lib/ens";

// Re-fetch the API at most every 15 s (ENS reads are cached separately for 60 s).
export const revalidate = 15;

const f = content.footer;

export default async function Home() {
  const [board, ens] = await Promise.all([getBoard(), readEns()]);
  const topic = TOPIC || board.topics?.calls || "";
  const heroCall =
    [...board.calls.data].sort((a, b) => b.expiry - a.expiry)[0] ?? null;
  const anyDemo = [
    board.sellers,
    board.calls,
    board.settlements,
    board.stats,
  ].some((s) => s.source === "demo");
  return (
    <>
      <a href="#board" className="skip">
        Skip to the call board
      </a>
      <TopBar source={anyDemo ? "demo" : "live"} root={ens.root} />
      <main id="top">
        <Hero call={heroCall} />

        <CallBoard
          sellers={board.sellers}
          calls={board.calls}
          now={board.now}
        />
        <EnsPanel ens={ens} />
        <HowItWorks />
        <Receipts settlements={board.settlements} />
        <Books stats={board.stats} ledgerTopic={board.topics?.ledger ?? null} />
        <Builders />
        <Proof />
        <Trust />
      </main>
      <footer className="foot">
        <div className="foot-row">
          <span className="wordmark wordmark--small">callwise</span>
          <nav className="foot-links" aria-label="Links">
            <a href={GITHUB} target="_blank" rel="noreferrer noopener">
              {f.github}
            </a>
            <a
              href={topic ? hashscan.topic(topic) : hashscan.home}
              target="_blank"
              rel="noreferrer noopener"
            >
              {f.topic}
            </a>
            <a href={ENS_APP} target="_blank" rel="noreferrer noopener">
              {f.ens}
            </a>
          </nav>
        </div>
        <p className="foot-line">{f.line}</p>
        <p className="foot-credit">
          {f.credit}{" "}
          <a href={f.creditUrl} target="_blank" rel="noreferrer noopener">
            {f.creditName}
          </a>
        </p>
      </footer>
    </>
  );
}
