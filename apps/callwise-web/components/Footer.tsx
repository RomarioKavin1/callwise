// The page footer, for the explainer and pitch pages (the home page carries its own, with the live topic link).
import Link from "next/link";
import { ENS_APP, GITHUB, hashscan } from "@/lib/config";
import { content } from "@/lib/content";

const f = content.footer;

export function Footer() {
  return (
    <footer className="foot">
      <div className="foot-row">
        <Link href="/" className="wordmark wordmark--small">
          callwise
        </Link>
        <nav className="foot-links" aria-label="Links">
          <Link href="/how">{content.nav.how}</Link>
          <Link href="/pitch">{content.nav.pitch}</Link>
          <a href={GITHUB} target="_blank" rel="noreferrer noopener">
            {f.github}
          </a>
          <a href={hashscan.home} target="_blank" rel="noreferrer noopener">
            HashScan
          </a>
          <a href={ENS_APP} target="_blank" rel="noreferrer noopener">
            {f.ens}
          </a>
        </nav>
      </div>
      <p className="foot-line">{f.line}</p>
      <p className="foot-credit">
        {f.credit}{" "}
        <a href={f.creditUrl} target="_blank" rel="noreferrer noopener">
          {f.creditName}
        </a>
      </p>
    </footer>
  );
}
