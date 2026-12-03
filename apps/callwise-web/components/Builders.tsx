import { content } from "@/lib/content";
import { Ext } from "./bits";
import { Deco } from "./Deco";

const c = content.builders;

function CodeWin({ file, code, note, tone }: { file: string; code: string; note: string; tone: "cli" | "mcp" }) {
  return (
    <figure className={`win win--code win--${tone}`}>
      <div className="win-bar">
        <h3>{file}</h3>
        <span className="win-btns" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      </div>
      <pre className="code" tabIndex={0} aria-label={`${file}, example`}>
        <code>
          {code.split("\n").map((line, i) => (
            <span key={i} className={tone === "cli" && i === code.split("\n").length - 1 ? "code-hi" : undefined}>
              {tone === "cli" && <span className="code-c" aria-hidden="true">$ </span>}
              {line}
              {"\n"}
            </span>
          ))}
        </code>
      </pre>
      <figcaption className="code-note">{note}</figcaption>
    </figure>
  );
}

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
        <p className="builders-more">
          <Ext href={c.readmeHref}>{c.readme}</Ext>
        </p>
      </div>
      <div className="builders-wins">
        <CodeWin file={c.cliFile} code={c.cli} note={c.cliNote} tone="cli" />
        <CodeWin file={c.mcpFile} code={c.mcp} note={c.mcpNote} tone="mcp" />
      </div>
    </section>
  );
}
