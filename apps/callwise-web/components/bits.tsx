import type { ReactNode } from "react";
import { content } from "@/lib/content";
import type { Source } from "@/lib/types";

/** External link with a drawn arrow; always opens in a new tab. */
export function Ext({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" className={`ext ${className ?? ""}`}>
      {children}
      <svg className="ext-arrow" viewBox="0 0 12 12" aria-hidden="true">
        <path d="M3.5 8.5 8.5 3.5M4.5 3.5h4v4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </a>
  );
}

/** Says where a block's numbers came from. Demo data is always labelled. */
export function SourceTag({ source }: { source: Source }) {
  return source === "live" ? (
    <span className="src src--live">
      <span className="lamp-dot" aria-hidden="true" />
      {content.demo.live}
    </span>
  ) : (
    <span className="src src--demo" title={content.demo.hint}>
      {content.demo.badge}
    </span>
  );
}

export const usd = (x: number) =>
  `$${x.toLocaleString("en-US", { minimumFractionDigits: x < 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
export const pct = (x: number) => `${Math.round(x * 100)}%`;
/** HBAR amount, trimmed: 1.6 ℏ, 0.0502 ℏ. */
export const hbar = (x: number) => `${x < 0 ? "−" : ""}${Number(Math.abs(x).toFixed(x !== 0 && Math.abs(x) < 0.1 ? 4 : 2))} ℏ`;
