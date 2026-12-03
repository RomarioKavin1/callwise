import { content } from "@/lib/content";
import { Deco } from "./Deco";

const c = content.builders;

export function Builders() {
  return (
    <section className="builders" id="builders" aria-labelledby="builders-title">
      <div className="builders-copy">
        <div className="title-row">
          <h2 id="builders-title" className="section-title">
            {c.title}
          </h2>
          <Deco kind="blob" id="builders" />
        </div>
        <p className="builders-sub">{c.sub}</p>
      </div>
      <figure className="win win--code">
        <div className="win-bar">
          <h3>{c.file}</h3>
          <span className="win-btns" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        </div>
        <pre className="code" tabIndex={0} aria-label={`${c.file}, example code`}>
          <code>
            {c.code.split("\n").map((line, i) => (
              <span key={i} className={line.trimStart().startsWith("//") ? "code-c" : undefined}>
                {line}
                {"\n"}
              </span>
            ))}
          </code>
        </pre>
        <figcaption className="code-note">{c.note}</figcaption>
      </figure>
    </section>
  );
}
