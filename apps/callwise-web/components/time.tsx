"use client";
// Clock-dependent text renders only on the client. The server snapshot is null, so the server
// HTML and the first client render match (no hydration mismatch); then the client ticks.
import { useSyncExternalStore } from "react";

let now = Date.now();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

function subscribe(cb: () => void) {
  listeners.add(cb);
  if (!timer) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      listeners.forEach((l) => l());
    }, 1000);
  }
  return () => {
    listeners.delete(cb);
    if (!listeners.size && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

function useNow(): number | null {
  return useSyncExternalStore(
    subscribe,
    () => now,
    () => null,
  );
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Time left until `iso`, as h:mm:ss / m:ss. Shows `due` once it has passed. */
export function Countdown({ iso, due }: { iso: string; due: string }) {
  const t = useNow();
  const target = Date.parse(iso);
  if (t === null || Number.isNaN(target)) return <time dateTime={iso} className="cd">--:--</time>;
  const left = Math.max(0, Math.round((target - t) / 1000));
  if (left === 0) return <span className="cd cd--due">{due}</span>;
  const h = Math.floor(left / 3600);
  const m = Math.floor((left % 3600) / 60);
  const s = left % 60;
  return (
    <time dateTime={iso} className="cd">
      {h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`}
    </time>
  );
}

/** "3 min ago", relative to the visitor's clock. */
export function Ago({ iso }: { iso: string }) {
  const t = useNow();
  const at = Date.parse(iso);
  let text = "";
  if (t !== null && !Number.isNaN(at)) {
    const s = Math.max(0, Math.round((t - at) / 1000));
    text = s < 60 ? "just now" : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`;
  }
  return (
    <time dateTime={iso} className="ago">
      {text || " "}
    </time>
  );
}
