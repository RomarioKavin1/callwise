import Link from "next/link";
import { content } from "@/lib/content";
import { Deco } from "./Deco";
import { Pixel } from "./Pixel";

const c = content.how;

export function HowItWorks() {
  return (
    <section className="how" id="how" aria-labelledby="how-title">
      <div className="title-row">
        <h2 id="how-title" className="section-title">
          {c.title}
        </h2>
        <Deco kind="sparkle-twin" motion="twinkle" />
        <Link href="/how" className="btn btn--pill btn--text title-more">
          {c.more} →
        </Link>
      </div>
      <ol className="flow">
        {c.steps.map((s, i) => (
          <li key={s.word} className="flow-step">
            <span className="flow-icon">
              <Pixel name={s.icon} />
            </span>
            <span className="flow-word">{s.word}</span>
            <span className="flow-hint">{s.hint}</span>
            {i < c.steps.length - 1 && <Pixel name="arrow" className="flow-arrow" />}
          </li>
        ))}
      </ol>
    </section>
  );
}
