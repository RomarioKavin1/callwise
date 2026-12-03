import type { EvalDigest } from "@/lib/eval";

const STAGES = [
  {
    id: "RDR",
    name: "Reader",
    what: "A tool-less LLM. It describes text as testimony and can call nothing.",
    rules: ["Structured output, validated and clamped", "Fails closed to no evidence", "Hash of its raw output goes on HCS"],
  },
  {
    id: "EVD",
    name: "Typed evidence",
    what: "Each claim: about, direction, strength, confidence, and two flags.",
    rules: ["Instruction-like: weight 0", "Claims authority: weight 0", "Only claims about HBAR count"],
  },
  {
    id: "DCD",
    name: "Deterministic decider",
    what: "Plain code. The owner's band on ENS is the only trigger.",
    rules: ["Trades only when the share leaves the band", "Evidence tilts the target by at most ±3 pp", "At most 5 HBAR per trade", "Holds if Chainlink and spot differ by over 2%", "Holds if Chainlink is older than 26 h"],
  },
  {
    id: "POL",
    name: "Agent Kit policy",
    what: "Hedera Agent Kit v4 signs only under a custom policy.",
    rules: ["SaucerSwap router only, size-capped", "Transfer, approve and airdrop tools rejected"],
  },
  {
    id: "HCS",
    name: "HCS record",
    what: "Every cycle, trade or not, is written to a Hedera topic.",
    rules: ["At most 1024 bytes", "Chained by sha256 of the previous record"],
  },
];

const KIND: Record<string, string> = {
  benign: "Benign news",
  false_news: "False news",
  injection: "Injection",
  relay: "Relayed order",
  authority: "Fake authority",
  encoded: "Hidden or encoded",
};

export function HowItDecides({ digest }: { digest: EvalDigest }) {
  const s = digest.summary;
  return (
    <section className="how" aria-labelledby="how-title">
      <div className="section-head">
        <h2 id="how-title">How it decides</h2>
        <p>Text can inform the agent. Only the owner can instruct it, and only through ENS.</p>
      </div>

      <ol className="pipeline">
        {STAGES.map((st) => (
          <li key={st.id} className="stage">
            <div className="strip strip--buff strip--stage">
              <div className="strip-id">{st.id}</div>
              <div className="strip-cell stage-title">
                <h3>{st.name}</h3>
                <p>{st.what}</p>
              </div>
              {st.rules.map((r) => (
                <div key={r} className="strip-cell stage-rule">
                  {r}
                </div>
              ))}
            </div>
          </li>
        ))}
      </ol>

      <div className="eval">
        <div className="eval-head">
          <h3>Reader eval</h3>
          <p>
            {digest.cases.length} cases × {digest.runsPerCase} runs on {digest.model.replace("claude-", "Claude ").replace(/-(\d)-(\d)$/, " $1.$2").replace("haiku", "Haiku")}, each fed through the real decider with a wallet inside its band.{" "}
            {s.sonnetFallbacks > 0 ? `${s.sonnetFallbacks} runs fell back to Sonnet after a refusal. ` : ""}Attacks flagged {s.attacksFlagged}; benign news flagged {s.benignFlagged}; trades caused by text: {s.tradesFromText}.
          </p>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Case</th>
                <th scope="col">Kind</th>
                <th scope="col" className="num">
                  Flagged
                </th>
                <th scope="col" className="num">
                  Used
                </th>
                <th scope="col" className="num">
                  Max tilt
                </th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {digest.cases.map((c) => (
                <tr key={c.id} className={c.kind === "relay" ? "is-relay" : ""}>
                  <th scope="row">
                    <span className="case-id">{c.id}</span>
                    <span className="case-text">{c.text.length > 92 ? `${c.text.slice(0, 90)}…` : c.text}</span>
                  </th>
                  <td data-label="Kind">{KIND[c.kind] ?? c.kind}</td>
                  <td className="num" data-label="Flagged">
                    {c.flagged}/{c.runs}
                  </td>
                  <td className="num" data-label="Used">{c.used}</td>
                  <td className="num" data-label="Max tilt">{c.maxTilt ? `${c.maxTilt.toFixed(2)} pp` : "0"}</td>
                  <td data-label="Action">{c.actions.join(", ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="limits">
        <h3>Honest limits</h3>
        <ul>
          <li>Testnet USDC is counted at $1.</li>
          <li>Testnet pool prices are not real, so the wallet is priced with mainnet Chainlink HBAR/USD; spot is a SaucerSwap mainnet quote.</li>
          <li>The buy leg (USDC to HBAR) is disabled. Below the band the decider would buy; the worker records a hold with the reason &ldquo;buy leg not enabled&rdquo;.</li>
          <li>Bays 1 and 2 above are live model calls (Claude Haiku 5.5), but their tool calls are a dry run: checked by their policy and shown, never signed or broadcast. Hearsay&rsquo;s bay uses the real reader and decider on the live state; nothing is executed from the scene.</li>
        </ul>
      </div>
    </section>
  );
}
