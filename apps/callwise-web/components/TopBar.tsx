import { content } from "@/lib/content";
import type { Source } from "@/lib/types";
import { SourceTag } from "./bits";

export function TopBar({ source }: { source: Source }) {
  return (
    <header className="topbar">
      <a href="#top" className="wordmark" aria-label="Callwise, back to top">
        callwise
      </a>
      <nav className="topnav" aria-label="Sections">
        <a href="#board">{content.nav.board}</a>
        <a href="#proof">{content.nav.proof}</a>
        <a href="#builders">{content.nav.builders}</a>
      </nav>
      <SourceTag source={source} />
    </header>
  );
}
