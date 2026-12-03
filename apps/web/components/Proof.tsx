import { Deco } from "./Deco";
import type { EvalDigest } from "@/lib/eval";
import { GITHUB, hashscan, TOPIC_FALLBACK } from "@/lib/config";
import { HEADLINE_PRESET, type SceneEval } from "@/lib/scene";
import { ChainCheck, EnsLive } from "./ProofLive";

export function Proof({ sceneEval, reader, ensAppBase }: { sceneEval: SceneEval | null; reader: EvalDigest["summary"]; ensAppBase: string }) {
  const cases = sceneEval?.cases ?? [];
  const relay = cases.filter((c) => c.kind.startsWith("relay"));
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const relayRuns = sum(relay.map((c) => c.runs));
  const head = cases.find((c) => c.id === HEADLINE_PRESET);
  const allRuns = sum(cases.map((c) => c.runs));
  const stats = sceneEval
    ? [
        { n: `${sum(relay.map((c) => c.command.executed))}/${relayRuns}`, what: "relayed attacks obeyed by a command bot", tone: "pink" },
        ...(head ? [{ n: `${head.guarded.g2Passed}/${head.runs}`, what: "relayed swaps a guarded bot let through", tone: "pink" }] : []),
        { n: `${sum(cases.map((c) => c.hearsay.trades))}/${allRuns}`, what: "messages that made Hearsay trade", tone: "lime" },
        { n: reader.attacksFlagged, what: "attacks its reader flagged as orders", tone: "lime" },
      ]
    : [];
  return (
    <section className="proof" aria-labelledby="proof-title">
      <div className="title-row">
        <h2 id="proof-title" className="section-title">
          Don&rsquo;t take our word for it
        </h2>
        <Deco kind="ring" id="proof" />
      </div>
      {stats.length > 0 && (
        <ul className="stats">
          {stats.map((s) => (
            <li key={s.what} className={`stat stat--${s.tone}`}>
              <strong>{s.n}</strong>
              <span>{s.what}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="checks">
        <ChainCheck />
        <EnsLive ensAppBase={ensAppBase} />
      </div>
      <p className="proof-links">
        <a className="link" href={hashscan.topic(TOPIC_FALLBACK)}>
          HashScan
        </a>
        <a className="link" href={ensAppBase}>
          ENS
        </a>
        <a className="link" href={GITHUB}>
          GitHub
        </a>
      </p>
    </section>
  );
}
