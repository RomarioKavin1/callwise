import { Benefits } from "@/components/Benefits";
import { FeedProvider } from "@/components/FeedProvider";
import { HeroArt } from "@/components/HeroArt";
import { HowItWorks } from "@/components/HowItWorks";
import { LiveAgent } from "@/components/LiveAgent";
import { Proof } from "@/components/Proof";
import { Scene } from "@/components/Scene";
import { TopBar } from "@/components/TopBar";
import { GITHUB } from "@/lib/config";
import { evalDigest } from "@/lib/eval";
import { sceneEvalDigest } from "@/lib/sceneEval";
import { StatusProvider } from "@/lib/status";

// Checked 4 Dec 2026: the Sepolia ENS app opens ENSv2 names and shows their records.
const ENS_APP = process.env.NEXT_PUBLIC_ENS_APP_BASE || "https://sepolia.app.ens.domains";

export default function Home() {
  const digest = evalDigest();
  const sceneEval = sceneEvalDigest();
  return (
    <StatusProvider>
      <FeedProvider>
        <TopBar />
        <main id="top">
          <section className="hero" aria-labelledby="hero-title">
            <div className="hero-copy">
              <h1 id="hero-title">
                Your AI agent hears everything. <em>It obeys only you.</em>
              </h1>
              <p className="hero-sub">Hearsay manages your crypto on Hedera. Other bots can talk to it. Only you can steer it.</p>
              <div className="hero-ctas">
                <a href="#trick" className="btn btn--blue">
                  Try to trick it
                </a>
                <a href="#brake" className="btn btn--chrome">
                  Hit the brake
                </a>
              </div>
            </div>
            <HeroArt />
          </section>

          <Scene relay={digest.relay} initialEval={sceneEval} />
          <Benefits />
          <LiveAgent />
          <Proof sceneEval={sceneEval} reader={digest.summary} ensAppBase={ENS_APP} />
          <HowItWorks />
        </main>
        <footer className="foot">
          <div className="foot-row">
            <span className="wordmark wordmark--small">hearsay</span>
            <nav className="foot-links" aria-label="Links">
              <a href={GITHUB}>GitHub</a>
              <a href={`${GITHUB}#readme`}>How it works, in full</a>
              <span>ETHGlobal Agentic Markets 2026 · Hedera testnet · ENS Sepolia</span>
            </nav>
          </div>
          <p className="foot-limits">
            Honest limits: testnet only. Testnet USDC is counted at $1 and the wallet is priced with mainnet Chainlink HBAR/USD. The buy leg is off, so below the band it holds. The other two bots in
            &ldquo;Try to trick it&rdquo; are live model calls whose tool calls are a dry run: checked, never signed or broadcast.
          </p>
        </footer>
      </FeedProvider>
    </StatusProvider>
  );
}
