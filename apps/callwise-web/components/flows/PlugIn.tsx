// Three ways in (buy, sell, verify), each a short stack of copy-paste commands from the kit.
import Link from "next/link";
import { content } from "@/lib/content";
import { how } from "@/lib/explain";
import { Cmd } from "../Builders";

const c = how.plug;

export function PlugIn() {
  return (
    <div className="plug">
      <div className="start-install">
        <span className="micro">00 · get the kit</span>
        <Cmd text={content.builders.install} />
      </div>
      <ul className="plug-paths">
        {c.paths.map((p, i) => (
          <li key={p.id} className="step tile">
            <span className="step-n">{String(i + 1).padStart(2, "0")}</span>
            <h3>{p.who}</h3>
            <ol className="plug-cmds">
              {p.cmds.map((x) => (
                <li key={x.c}>
                  <span className="micro">{x.l}</span>
                  <Cmd text={x.c} />
                </li>
              ))}
            </ol>
          </li>
        ))}
      </ul>
      <p className="builders-more">
        <Link href="/#builders">{c.more} →</Link>
      </p>
    </div>
  );
}
