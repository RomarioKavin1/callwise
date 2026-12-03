import type { ReactNode } from "react";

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

/** Controller's pen tick: chain link verified. */
export function Tick({ label = "verified" }: { label?: string }) {
  return (
    <svg className="mark mark--tick" viewBox="0 0 20 20" role="img" aria-label={label}>
      <path d="M3.5 10.8c1.6 1.2 3 2.6 4.2 4.4C9.9 10.3 12.8 6.4 16.8 3.6" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Controller's pen cross: chain link broken. */
export function Cross({ label = "broken" }: { label?: string }) {
  return (
    <svg className="mark mark--cross" viewBox="0 0 20 20" role="img" aria-label={label}>
      <path d="M4.5 4.2c3.8 3.6 7.4 7.6 11 11.8M15.6 4.4C11.6 8 8 11.8 4.3 15.8" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

export const short = (h: string | null | undefined, n = 8) => (h ? `${h.slice(0, n)}…` : "—");

export const fmtNum = (x: number | null | undefined, dp = 2) => (x === null || x === undefined ? "—" : x.toLocaleString("en-US", { maximumFractionDigits: dp, minimumFractionDigits: 0 }));

export const fmtTime = (unix: number | null | undefined) =>
  unix ? new Date(unix * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) : "—";

export const fmtDate = (unix: number | null | undefined) =>
  unix ? new Date(unix * 1000).toLocaleDateString("en-GB", { day: "2-digit", month: "short" }) : "";

export const fmtDur = (s: number | null | undefined) => {
  if (s === null || s === undefined) return "—";
  if (s < 90) return `${Math.round(s)} s`;
  if (s < 3600 * 2) return `${Math.round(s / 60)} min`;
  return `${(s / 3600).toFixed(1)} h`;
};
