"use client";
// The pitch as a scroll-snapping deck. The page scrolls normally (so it works without JS and by touch);
// this adds arrow-key navigation, a slide counter and a rail of dots.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

const pad = (n: number) => String(n).padStart(2, "0");

export function Deck({ labels, children }: { labels: readonly string[]; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const [at, setAt] = useState(0);
  const total = labels.length;

  const slides = useCallback(() => Array.from(ref.current?.querySelectorAll<HTMLElement>(".slide") ?? []), []);

  const go = useCallback(
    (i: number) => {
      const list = slides();
      const to = list[Math.max(0, Math.min(list.length - 1, i))];
      if (!to) return;
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      to.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
    },
    [slides],
  );

  useEffect(() => {
    const list = slides();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setAt(list.indexOf(e.target as HTMLElement));
      },
      // A slide is "current" when it crosses the middle of the viewport.
      { rootMargin: "-50% 0px -50% 0px", threshold: 0 },
    );
    list.forEach((s) => io.observe(s));
    return () => io.disconnect();
  }, [slides]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      // Leave keys alone inside controls and scrollable code blocks.
      if (t && t.closest("input, textarea, select, pre, [contenteditable]")) return;
      const onButton = !!t?.closest("button, a");
      let to: number | null = null;
      if (e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === "PageDown") to = at + 1;
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp" || e.key === "PageUp") to = at - 1;
      else if (e.key === " " && !onButton) to = at + (e.shiftKey ? -1 : 1);
      else if (e.key === "Home") to = 0;
      else if (e.key === "End") to = total - 1;
      if (to === null) return;
      e.preventDefault();
      go(to);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [at, go, total]);

  return (
    <>
      <main id="top" className="deck" ref={ref}>
        {children}
      </main>
      <nav className="deck-nav" aria-label="Slides">
        <ol className="deck-rail">
          {labels.map((l, i) => (
            <li key={l}>
              <button type="button" className={i === at ? "is-on" : undefined} aria-current={i === at ? "step" : undefined} aria-label={`Slide ${i + 1}: ${l}`} onClick={() => go(i)} />
            </li>
          ))}
        </ol>
        <div className="pill deck-count">
          <button type="button" onClick={() => go(at - 1)} disabled={at === 0} aria-label="Previous slide">
            ←
          </button>
          <span aria-live="polite">
            <strong>{pad(at + 1)}</strong> / {pad(total)}
            <span className="deck-label">{labels[at]}</span>
          </span>
          <button type="button" onClick={() => go(at + 1)} disabled={at === total - 1} aria-label="Next slide">
            →
          </button>
        </div>
      </nav>
    </>
  );
}
