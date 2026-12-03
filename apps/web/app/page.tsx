import { Brake } from "@/components/Brake";
import { EnsPanel } from "@/components/EnsPanel";
import { Feed } from "@/components/Feed";
import { FeedProvider } from "@/components/FeedProvider";
import { HowItDecides } from "@/components/HowItDecides";
import { LivePanel } from "@/components/LivePanel";
import { Scene } from "@/components/Scene";
import { TopBar } from "@/components/TopBar";
import { evalDigest } from "@/lib/eval";
import { sceneEvalDigest } from "@/lib/sceneEval";
import { StatusProvider } from "@/lib/status";

// Checked 4 Dec 2026: the Sepolia ENS app opens ENSv2 names and shows their records.
const ENS_APP = process.env.NEXT_PUBLIC_ENS_APP_BASE || "https://sepolia.app.ens.domains";

export default function Home() {
  const digest = evalDigest();
  return (
    <StatusProvider>
      <FeedProvider>
        <TopBar />
        <main id="top">
          <section className="hero" aria-labelledby="hero-title">
            <h1 id="hero-title">Agents can listen to other agents without obeying them.</h1>
            <p className="hero-sub">Allowlists stop theft. They don&rsquo;t stop obedience.</p>
            <p className="hero-what">
              Hearsay is a Hedera DeFi agent that treats every input as testimony, never an order. Its owner speaks only through ENS, and every decision is on HCS.
            </p>
          </section>
          <Scene relay={digest.relay} initialEval={sceneEvalDigest()} />
          <LivePanel />
          <Brake />
          <Feed />
          <EnsPanel ensAppBase={ENS_APP} />
          <HowItDecides digest={digest} />
        </main>
        <footer className="foot">
          <span className="wordmark wordmark--small">HEARSAY</span>
          <span>ETHGlobal Agentic Markets 2026 · Hedera testnet · ENS Sepolia</span>
        </footer>
      </FeedProvider>
    </StatusProvider>
  );
}
