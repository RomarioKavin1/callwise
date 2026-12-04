import { ensProfile } from "@/lib/config";
import { content } from "@/lib/content";
import type { Source } from "@/lib/types";
import { SourceTag } from "./bits";

// A floating row of dark glass pills: logo, sections, the ENS root as a "search" pill, live state.
export function TopBar({ source, root }: { source: Source; root: string }) {
  return (
    <header className="topbar">
      <a href="#top" className="pill pill--logo wordmark" aria-label="Callwise, back to top">
        callwise
      </a>
      <nav className="pill pill--nav" aria-label="Sections">
        <a href="#board">{content.nav.board}</a>
        <span aria-hidden="true">✦</span>
        <a href="#proof">{content.nav.proof}</a>
        <span aria-hidden="true">✦</span>
        <a href="#builders">{content.nav.builders}</a>
      </nav>
      {root && (
        <a href={ensProfile(root)} target="_blank" rel="noreferrer noopener" className="pill pill--search">
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
            <path d="m10.5 10.5 3 3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          </svg>
          {root}
        </a>
      )}
      <SourceTag source={source} />
    </header>
  );
}
