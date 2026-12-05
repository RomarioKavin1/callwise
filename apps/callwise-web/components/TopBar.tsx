import Link from "next/link";
import { ensProfile } from "@/lib/config";
import { content } from "@/lib/content";
import type { Source } from "@/lib/types";
import { SourceTag } from "./bits";

type Page = "home" | "how" | "pitch" | "demo";

// A floating row of dark glass pills: logo, sections and pages, the ENS root as a "search" pill, live state.
// On the home page the section links are in-page anchors; elsewhere they lead back to it.
export function TopBar({ source, root, page = "home", over }: { source?: Source; root: string; page?: Page; over?: boolean }) {
  const at = (id: string) => (page === "home" ? `#${id}` : `/#${id}`);
  const n = content.nav;
  return (
    <header className={`topbar${over ? " topbar--over" : ""}`}>
      {page === "home" ? (
        <a href="#top" className="pill pill--logo wordmark" aria-label="Callwise, back to top">
          callwise
        </a>
      ) : (
        <Link href="/" className="pill pill--logo wordmark" aria-label="Callwise, home">
          callwise
        </Link>
      )}
      <nav className="pill pill--nav" aria-label="Sections and pages">
        <a href={at("board")} className="nav-sec">
          {n.board}
        </a>
        <span aria-hidden="true" className="nav-sec">
          ✦
        </span>
        <Link href="/how" aria-current={page === "how" ? "page" : undefined}>
          {n.how.split(" ")[0]}
          <span className="nav-long"> {n.how.split(" ").slice(1).join(" ")}</span>
        </Link>
        <span aria-hidden="true">✦</span>
        <Link href="/pitch" aria-current={page === "pitch" ? "page" : undefined}>
          {n.pitch}
        </Link>
        <span aria-hidden="true">✦</span>
        <Link href="/demo" aria-current={page === "demo" ? "page" : undefined}>
          Demo
        </Link>
        <span aria-hidden="true" className="nav-sec">
          ✦
        </span>
        <a href={at("proof")} className="nav-sec">
          {n.proof}
        </a>
        <span aria-hidden="true" className="nav-sec">
          ✦
        </span>
        <a href={at("builders")} className="nav-sec">
          {n.builders}
        </a>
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
      {source && <SourceTag source={source} />}
    </header>
  );
}
