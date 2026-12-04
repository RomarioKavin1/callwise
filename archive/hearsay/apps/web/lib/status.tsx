"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { API, POLL_MS } from "./config";
import { parseRecord, type DecisionRecord } from "./record";

export type InFlight = { label: string; fullName: string; guest: string; hash: string; expiry: number; status: string; error?: string; at: number };

export type Status = {
  ens: string | null;
  topicId: string | null;
  cycle: number | null;
  paused: boolean;
  pausedBy: string | null;
  pausedLeftS: number;
  cooldownLeftS: number;
  queued: number;
  inflight: InFlight | null;
  last: DecisionRecord | null;
  now: number;
};

type Ctx = {
  status: Status | null;
  error: string | null;
  /** Local wall-clock ms when the status was received; countdowns tick from it. */
  receivedAt: number;
  refresh: () => void;
};

const StatusCtx = createContext<Ctx>({ status: null, error: null, receivedAt: 0, refresh: () => {} });

function toStatus(raw: Record<string, unknown>): Status {
  const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
  const inf = raw.inflight && typeof raw.inflight === "object" ? (raw.inflight as InFlight) : null;
  return {
    ens: typeof raw.ens === "string" ? raw.ens : null,
    topicId: typeof raw.topicId === "string" ? raw.topicId : null,
    cycle: typeof raw.cycle === "number" ? raw.cycle : null,
    paused: raw.paused === true,
    pausedBy: typeof raw.pausedBy === "string" ? raw.pausedBy : null,
    pausedLeftS: n(raw.pausedLeftS),
    cooldownLeftS: n(raw.cooldownLeftS),
    queued: n(raw.queued),
    inflight: inf,
    last: parseRecord(raw.last),
    now: n(raw.now),
  };
}

export function StatusProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [receivedAt, setReceivedAt] = useState(0);
  const kick = useRef<() => void>(() => {});

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const poll = async () => {
      if (timer) clearTimeout(timer);
      if (!API) {
        setError("NEXT_PUBLIC_HEARSAY_API is not set");
        return;
      }
      try {
        const res = await fetch(`${API}/status`, { cache: "no-store" });
        if (!res.ok) throw new Error(`status ${res.status}`);
        const body = (await res.json()) as Record<string, unknown>;
        if (stopped) return;
        setStatus(toStatus(body));
        setReceivedAt(Date.now());
        setError(null);
      } catch (e) {
        if (!stopped) setError(e instanceof Error ? e.message : "unreachable");
      } finally {
        if (timer) clearTimeout(timer);
        if (!stopped) timer = setTimeout(poll, POLL_MS);
      }
    };
    kick.current = () => void poll();
    timer = setTimeout(poll, 0);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, []);

  const refresh = useCallback(() => kick.current(), []);

  return <StatusCtx.Provider value={{ status, error, receivedAt, refresh }}>{children}</StatusCtx.Provider>;
}

export const useStatus = () => useContext(StatusCtx);

/** Seconds left on a server countdown, ticking locally between polls. */
export function useCountdown(seconds: number, receivedAt: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);
  if (!receivedAt) return seconds;
  return Math.max(0, Math.ceil(seconds - (now - receivedAt) / 1000));
}

export const fmtClock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
