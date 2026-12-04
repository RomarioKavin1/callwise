// "Can I be cheated?": each way it could go wrong, the short answer, and what enforces it. The one real trust
// assumption (the market holds the secrets) is stated, not hidden.
import { content } from "@/lib/content";
import { Deco } from "./Deco";

const c = content.trust;

export function Trust() {
  return (
    <section className="trust" id="trust" aria-labelledby="trust-title">
      <div className="title-row">
        <h2 id="trust-title" className="section-title">
          {c.title}
        </h2>
        <Deco kind="hexring" />
      </div>
      <p className="builders-sub">{c.sub}</p>
      <ul className="trust-list">
        {c.rows.map((r) => (
          <li key={r.q} className={`trust-row trust-row--${r.by}`}>
            <span className="trust-q">{r.q}</span>
            <span className="trust-a">{r.a}</span>
            <span className={`trust-by trust-by--${r.by}`}>{c.by[r.by]}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
