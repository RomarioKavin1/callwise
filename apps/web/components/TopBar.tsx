"use client";
import { fmtClock, useCountdown, useStatus } from "@/lib/status";

export function TopBar() {
  const { status, error, receivedAt } = useStatus();
  const left = useCountdown(status?.pausedLeftS ?? 0, receivedAt);
  const paused = !!status?.paused && left > 0;
  const state = !status ? (error ? "offline" : "connecting") : paused ? "paused" : "live";
  return (
    <header className="topbar">
      <a href="#top" className="wordmark" aria-label="Hearsay, back to top">
        hearsay
      </a>
      <span className={`lamp lamp--${state}`} role="status" aria-live="polite">
        <span className="lamp-dot" aria-hidden="true" />
        {state === "live" && <>Agent live</>}
        {state === "paused" && <>Paused · {fmtClock(left)}</>}
        {state === "connecting" && <>Connecting…</>}
        {state === "offline" && <>Agent offline</>}
      </span>
      <a href="#brake" className="btn btn--pink btn--small">
        Hit the brake
      </a>
    </header>
  );
}
