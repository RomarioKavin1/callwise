import { Deco } from "./Deco";
import { GITHUB } from "@/lib/config";
import { Pixel, type PixelName } from "./Pixel";

const STEPS: { icon: PixelName; word: string; hint: string }[] = [
  { icon: "bubble", word: "Message", hint: "Anything anyone says" },
  { icon: "eye", word: "Reader", hint: "An AI with no tools: it can only describe" },
  { icon: "gear", word: "Decider", hint: "Plain code: trades only toward your ENS target" },
  { icon: "shield", word: "Policy", hint: "Signs only small swaps on one router" },
  { icon: "ledger", word: "Log", hint: "Written to Hedera, hash-chained" },
];

export function HowItWorks() {
  return (
    <section className="how" aria-labelledby="how-title">
      <div className="title-row">
        <h2 id="how-title" className="section-title">
          How it works
        </h2>
        <Deco kind="sparkles" id="how" />
      </div>
      <ol className="flow">
        {STEPS.map((s, i) => (
          <li key={s.word} className="flow-step">
            <span className="flow-icon" title={s.hint}>
              <Pixel name={s.icon} />
            </span>
            <span className="flow-word">{s.word}</span>
            <span className="sr-only">{s.hint}</span>
            {i < STEPS.length - 1 && <Pixel name="arrow" className="flow-arrow" />}
          </li>
        ))}
      </ol>
      <p className="how-more">
        <a href={`${GITHUB}#readme`} className="link">
          The full design is in the README
        </a>
      </p>
    </section>
  );
}
