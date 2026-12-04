"use client";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { TOPIC_FALLBACK } from "@/lib/config";
import { fetchFeed, type FeedItem } from "@/lib/mirror";
import { useStatus } from "@/lib/status";

type FeedCtx = { topicId: string; items: FeedItem[] | null; error: string | null; at: number };
const Ctx = createContext<FeedCtx>({ topicId: TOPIC_FALLBACK, items: null, error: null, at: 0 });

const FEED_MS = 15000;

/** Polls the mirror node for the last 25 HCS records; refreshes early when the agent's cycle advances. */
export function FeedProvider({ children }: { children: ReactNode }) {
  const { status } = useStatus();
  const topicId = status?.topicId ?? TOPIC_FALLBACK;
  const cycle = status?.cycle ?? null;
  const [state, setState] = useState<FeedCtx>({ topicId, items: null, error: null, at: 0 });

  useEffect(() => {
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const items = await fetchFeed(topicId, 25, ctl.signal);
        setState({ topicId, items, error: null, at: Date.now() });
      } catch (e) {
        if (ctl.signal.aborted) return;
        setState((s) => ({ ...s, topicId, error: e instanceof Error ? e.message : "mirror node unreachable" }));
      }
      timer = setTimeout(load, FEED_MS);
    };
    // A new cycle lands on HCS a few seconds after /status reports it; give the mirror node a moment.
    timer = setTimeout(load, cycle === null ? 0 : 4000);
    return () => {
      ctl.abort();
      clearTimeout(timer);
    };
  }, [topicId, cycle]);

  return <Ctx.Provider value={state}>{children}</Ctx.Provider>;
}

export const useFeed = () => useContext(Ctx);
