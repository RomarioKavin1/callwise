"use client";
import { Deco } from "./Deco";
import { useEffect, useState, type FormEvent } from "react";
import { API, etherscanTx, hashscan } from "@/lib/config";
import { actionLabel } from "@/lib/record";
import { fmtClock, useCountdown, useStatus } from "@/lib/status";
import { Ext, fmtNum, fmtTime } from "./bits";
import { Dial } from "./Dial";
import { useFeed } from "./FeedProvider";
import { PixelPath } from "./Pixel";

type Sent = { label: string; fullName: string; guest: string; hash: string; expiry: number; etherscan?: string };
type Phase =
  | { k: "idle" }
  | { k: "sending" }
  | { k: "sent"; b: Sent }
  | { k: "paused"; b: Sent }
  | { k: "expired"; b: Sent }
  | { k: "failed"; b: Sent; why: string }
  | { k: "refused"; why: string; waitS: number | null; at: number };

const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const BRAKE_S = 120;

function refusal(code: number, body: Record<string, unknown>): { why: string; waitS: number | null } {
  const n = (x: unknown) => (typeof x === "number" ? x : null);
  const err = typeof body.error === "string" ? body.error : "";
  if (code === 429) return { why: "One brake a minute per visitor. Try again in", waitS: n(body.retryInS) };
  if (code === 409 && err === "already paused") return { why: "Someone already hit the brake. It resumes in", waitS: n(body.pausedLeftS) };
  if (code === 409 && err === "cooldown") return { why: "The brake was just used. The next one works in", waitS: n(body.cooldownLeftS) };
  if (code === 409) return { why: "Someone else's brake is being registered right now. Try again in a moment.", waitS: null };
  if (code === 503) return { why: "The brake isn't set up on this deployment.", waitS: null };
  if (code === 400) return { why: "That request was malformed.", waitS: null };
  return { why: "Registering the brake failed. Nothing was paused; you can try again.", waitS: null };
}

const octagon = Array.from({ length: 8 }, (_, i) => {
  const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
  return `${(100 + Math.cos(a) * 74).toFixed(1)},${(100 + Math.sin(a) * 74).toFixed(1)}`;
}).join(" ");

function BrakeButton({ phase, pausedLeft, onPull, disabled }: { phase: Phase["k"]; pausedLeft: number; onPull: () => void; disabled: boolean }) {
  const C = 2 * Math.PI * 92;
  const frac = phase === "paused" ? Math.min(1, pausedLeft / BRAKE_S) : phase === "sending" || phase === "sent" ? 1 : 0;
  const text = phase === "sending" ? "Sending…" : phase === "sent" ? "Confirming…" : phase === "paused" ? fmtClock(pausedLeft) : "Hit the brake";
  return (
    <button type="button" className={`brake-btn brake-btn--${phase}`} onClick={onPull} disabled={disabled} aria-describedby="brake-state">
      <svg viewBox="0 0 200 200" aria-hidden="true">
        <defs>
          <radialGradient id="brakeGloss" cx=".36" cy=".3" r=".8">
            <stop offset="0" stopColor="#ffb3e3" />
            <stop offset=".45" stopColor="#ff3da8" />
            <stop offset="1" stopColor="#9c0f6c" />
          </radialGradient>
          <linearGradient id="brakeChrome" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#ffffff" />
            <stop offset=".45" stopColor="#8a8fa4" />
            <stop offset=".55" stopColor="#2f3242" />
            <stop offset="1" stopColor="#e4e6ee" />
          </linearGradient>
        </defs>
        <circle cx="100" cy="100" r="92" className="brake-ring-track" />
        <circle cx="100" cy="100" r="92" className="brake-ring" strokeDasharray={C} strokeDashoffset={C * (1 - frac)} transform="rotate(-90 100 100)" />
        <polygon points={octagon} fill="url(#brakeGloss)" stroke="url(#brakeChrome)" strokeWidth="8" className="brake-oct" />
        <polygon points={octagon} fill="none" stroke="#14142b" strokeWidth="2.5" />
        <path d="M58 70C72 50 98 44 120 50" stroke="#fff" strokeOpacity=".7" strokeWidth="8" strokeLinecap="round" fill="none" />
        <g transform="translate(84 56) scale(2)" fill="#ffffff">
          <PixelPath name="hand" fill="inherit" />
        </g>
      </svg>
      <span className="brake-btn-text">{text}</span>
    </button>
  );
}

export function LiveAgent() {
  const { status, error, receivedAt, refresh } = useStatus();
  const { topicId } = useFeed();
  const [guest, setGuest] = useState("");
  const [phase, setPhase] = useState<Phase>({ k: "idle" });
  const pausedLeft = useCountdown(status?.pausedLeftS ?? 0, receivedAt);
  const cooldownLeft = useCountdown(status?.cooldownLeftS ?? 0, receivedAt);
  const refusedLeft = useCountdown(phase.k === "refused" ? (phase.waitS ?? 0) : 0, phase.k === "refused" ? phase.at : 0);
  const last = status?.last ?? null;
  const paused = !!status?.paused && pausedLeft > 0;

  // Follow our brake through /status: queued -> honoured (paused by our label) -> expired.
  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => {
      setPhase((p) => {
        if (p.k === "sent") {
          if (status.paused && status.pausedBy === p.b.label) return { k: "paused", b: p.b };
          if (status.inflight?.label === p.b.label && status.inflight.status === "failed") return { k: "failed", b: p.b, why: status.inflight.error ?? "the Sepolia transaction failed" };
        }
        if (p.k === "paused" && !status.paused) return { k: "expired", b: p.b };
        return p;
      });
    }, 0);
    return () => clearTimeout(t);
  }, [status]);

  const guestOk = guest.trim() === "" || ADDR_RE.test(guest.trim());
  const busy = phase.k === "sending" || phase.k === "sent" || phase.k === "paused";
  const blocker = !busy && status ? (status.paused ? `Already paused by ${status.pausedBy ?? "a brake"}` : cooldownLeft > 0 ? `Brake recharging · ${fmtClock(cooldownLeft)}` : null) : null;

  async function pull(e?: FormEvent) {
    e?.preventDefault();
    if (!guestOk || busy || !API || blocker) return;
    setPhase({ k: "sending" });
    try {
      const res = await fetch(`${API}/brake`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(guest.trim() ? { guest: guest.trim() } : {}),
      });
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (res.status === 202) {
        setPhase({ k: "sent", b: body as unknown as Sent });
        refresh();
      } else {
        const r = refusal(res.status, body);
        setPhase({ k: "refused", why: r.why, waitS: r.waitS, at: Date.now() });
      }
    } catch {
      setPhase({ k: "refused", why: "Couldn't reach the agent. Check your connection and try again.", waitS: null, at: Date.now() });
    }
  }

  const sent = phase.k === "sent" || phase.k === "paused" || phase.k === "expired" || phase.k === "failed" ? phase.b : null;
  const stateWord = !status ? (error ? "Offline" : "Connecting") : paused ? "Paused" : last?.decision && last.decision.action !== "hold" && last.swapTx ? "Traded" : "Watching";
  const showPhase: Phase["k"] = phase.k === "idle" || phase.k === "refused" || phase.k === "failed" || phase.k === "expired" ? (paused ? "paused" : "idle") : phase.k;
  const steps = [
    { k: "sent", label: "Sent" },
    { k: "paused", label: "Paused" },
    { k: "expired", label: "Resumed" },
  ];
  const stepAt = phase.k === "sending" || phase.k === "sent" ? 0 : phase.k === "paused" ? 1 : phase.k === "expired" ? 2 : -1;

  return (
    <section id="live" className="live" aria-labelledby="live-title">
      <div className="title-row">
        <h2 id="live-title" className="section-title">
          The agent, live
        </h2>
        <Deco kind="blob" id="live" />
      </div>
      <div className="live-grid">
        <div className="live-card">
          <div className="live-top">
            <span className={`status-pill status-pill--${stateWord.toLowerCase()}`}>
              <span className="lamp-dot" aria-hidden="true" />
              {stateWord}
            </span>
            {status?.cycle != null && <span className="live-cycle">cycle {status.cycle}</span>}
          </div>
          <Dial band={last?.band ?? null} share={last?.holdings?.sharePct ?? null} target={last?.decision?.targetPct ?? null} />
          <p className="live-big">
            <strong>{last?.holdings?.sharePct != null ? `${fmtNum(last.holdings.sharePct, 1)}%` : "—"}</strong> HBAR
            <span className="live-band">
              {last?.band ? (
                <>
                  target {last.band[0]}–{last.band[1]}%, read from your ENS name
                </>
              ) : status ? (
                "target unavailable, so it holds"
              ) : (
                "waiting for the agent"
              )}
            </span>
          </p>
          <p className="live-last">
            {last?.decision ? (
              <>
                Last decision: <strong>{actionLabel(last.decision.action)}</strong>
                {last.decision.amountHbar ? ` ${fmtNum(last.decision.amountHbar)} HBAR` : ""}, {last.decision.reason} · {fmtTime(last.ts)}{" "}
                {last.swapTx ? <Ext href={hashscan.tx(last.swapTx)}>swap</Ext> : <Ext href={hashscan.topic(topicId)}>record</Ext>}
              </>
            ) : error ? (
              "The agent's API is unreachable right now."
            ) : (
              "Connecting to the agent…"
            )}
          </p>
        </div>

        <div id="brake" className="brake-card">
          <BrakeButton phase={showPhase} pausedLeft={pausedLeft} onPull={() => void pull()} disabled={busy || !guestOk || !API || !!blocker} />
          <div className="brake-side">
            <h3>One press pauses it for 2 minutes.</h3>
            <ol className="brake-steps" aria-label="Brake progress">
              {steps.map((s, i) => (
                <li key={s.k} className={i === stepAt ? "is-now" : i < stepAt ? "is-done" : ""}>
                  {s.label}
                </li>
              ))}
            </ol>
            <p id="brake-state" className="brake-state" role="status">
              {phase.k === "idle" && !blocker && "Your brake is a short-lived ENS name on Sepolia. No wallet needed."}
              {phase.k === "idle" && blocker}
              {phase.k === "sending" && "Registering your brake name on Sepolia…"}
              {phase.k === "sent" && "Sent. The agent checks your name on ENS and pauses."}
              {phase.k === "paused" && "Paused by your brake."}
              {phase.k === "expired" && "Your brake ran out. The agent is back on."}
              {phase.k === "failed" && `The brake transaction failed (${phase.why}). Nothing was paused.`}
              {phase.k === "refused" && (
                <span className="is-bad">
                  {phase.why}
                  {phase.waitS !== null && <> {fmtClock(refusedLeft)}.</>}
                </span>
              )}
              {sent && (
                <>
                  {" "}
                  <Ext href={sent.etherscan ?? etherscanTx(sent.hash)}>Sepolia tx</Ext>
                </>
              )}
            </p>
            <details className="brake-addr">
              <summary>Own the brake name with your address</summary>
              <form onSubmit={pull} noValidate>
                <label className="sr-only" htmlFor="guest">
                  Your 0x address
                </label>
                <input
                  id="guest"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="0x…"
                  value={guest}
                  onChange={(e) => setGuest(e.target.value)}
                  aria-invalid={!guestOk}
                  aria-describedby="guest-help"
                />
                <span id="guest-help" className={guestOk ? "hint" : "hint is-bad"}>
                  {guestOk ? "Optional. Leave empty for a fresh one." : "That isn't a 0x address (40 hex characters)."}
                </span>
              </form>
            </details>
          </div>
        </div>
      </div>
    </section>
  );
}
