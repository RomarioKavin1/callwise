import { Books } from "@/components/Books";
import { Builders } from "@/components/Builders";
import { CallBoard } from "@/components/CallBoard";
import { EnsPanel } from "@/components/EnsPanel";
import { HeroArt } from "@/components/HeroArt";
import { HowItWorks } from "@/components/HowItWorks";
import LiquidChrome from "@/components/reactbits/LiquidChrome";
import { Pixel } from "@/components/Pixel";
import { Proof } from "@/components/Proof";
import { Receipts } from "@/components/Receipts";
import { TopBar } from "@/components/TopBar";
import { getBoard } from "@/lib/api";
import { ENS_APP, GITHUB, TOPIC, hashscan } from "@/lib/config";
import { content } from "@/lib/content";
import { readEns } from "@/lib/ens";

// Re-fetch the API at most every 15 s (ENS reads are cached separately for 60 s).
export const revalidate = 15;

const h = content.hero;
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
      <TopBar source={anyDemo ? "demo" : "live"} />
      <main id="top">
        <div className="stage">
          <div className="stage-bg" aria-hidden="true">
            <LiquidChrome
              color="#cdd5ff"
              speed={0.18}
              amplitude={0.32}
              exposure={1.05}
              rippleStrength={1.2}
            />
          </div>
          <section className="hero" aria-labelledby="hero-title">
            <div className="hero-copy">
              <h1 id="hero-title">
                {h.title} <em>{h.titleEm}</em>
              </h1>
              <p className="hero-sub">{h.sub}</p>
              <div className="hero-ctas">
                <a href="#board" className="btn btn--lime">
                  {h.ctaPrimary}
                </a>
                <a href="#builders" className="btn btn--ink">
                  {h.ctaSecondary}
                </a>
              </div>
              <ul className="hero-proof">
                {h.proof.map((p) => (
                  <li key={p.text}>
                    <span className="hero-proof-icon" aria-hidden="true">
                      <Pixel name={p.icon} />
                    </span>
                    {p.text}
                  </li>
                ))}
              </ul>
            </div>
            <HeroArt call={heroCall} />
          </section>
        </div>

        <CallBoard
          sellers={board.sellers}
          calls={board.calls}
          now={board.now}
        />
        <EnsPanel ens={ens} />
        <HowItWorks />
        <Receipts settlements={board.settlements} />
        <Books stats={board.stats} ledgerTopic={board.topics?.ledger ?? null} />
        <Proof />
        <Builders />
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
