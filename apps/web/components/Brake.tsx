"use client";
import { useEffect, useState, type FormEvent } from "react";
import { API, etherscanTx } from "@/lib/config";
import { fmtClock, useCountdown, useStatus } from "@/lib/status";
import { Ext } from "./bits";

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
const SLOTS = ["Brake sent", "Confirmed, agent paused", "Expired, agent resumed"] as const;
const SLOT_HINT = ["The subname registration is broadcast", "The agent verifies the subname on ENS and pauses", "The subname expires on its own"];

function refusal(code: number, body: Record<string, unknown>): { why: string; waitS: number | null } {
  const n = (x: unknown) => (typeof x === "number" ? x : null);
  const err = typeof body.error === "string" ? body.error : "";
  if (code === 429) return { why: "One brake per minute from the same address. Try again in", waitS: n(body.retryInS) };
  if (code === 409 && err === "already paused") return { why: "The agent is already paused. It resumes in", waitS: n(body.pausedLeftS) };
  if (code === 409 && err === "cooldown") return { why: "A brake was honoured recently. The next one is accepted in", waitS: n(body.cooldownLeftS) };
  if (code === 409) return { why: "Someone else's brake is being registered on Sepolia right now. Try again in a moment.", waitS: null };
  if (code === 503) return { why: "Brakes are not configured on this worker.", waitS: null };
  if (code === 400) return { why: "The request was malformed.", waitS: null };
  return { why: "Registering the brake on Sepolia failed. Nothing was paused; you can try again.", waitS: null };
}

export function Brake() {
  const { status, receivedAt, refresh } = useStatus();
  const [guest, setGuest] = useState("");
  const [phase, setPhase] = useState<Phase>({ k: "idle" });
  const pausedLeft = useCountdown(status?.pausedLeftS ?? 0, receivedAt);
  const cooldownLeft = useCountdown(status?.cooldownLeftS ?? 0, receivedAt);
  const refusedLeft = useCountdown(phase.k === "refused" ? (phase.waitS ?? 0) : 0, phase.k === "refused" ? phase.at : 0);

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

  async function pull(e: FormEvent) {
    e.preventDefault();
    if (!guestOk || busy || !API) return;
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
      setPhase({ k: "refused", why: "Could not reach the agent's API. Check your connection and try again.", waitS: null, at: Date.now() });
    }
  }

  const sent = phase.k === "sent" || phase.k === "paused" || phase.k === "expired" || phase.k === "failed" ? phase.b : null;
  const queued = phase.k === "sent" && status?.inflight?.label === phase.b.label && status.inflight.status === "queued";
  const slotAt = phase.k === "paused" ? 1 : phase.k === "expired" ? 2 : 0;
  const blocker = !busy && status ? (status.paused ? `Agent paused by ${status.pausedBy ?? "a brake"} · resumes in ${fmtClock(pausedLeft)}` : cooldownLeft > 0 ? `Cooldown · next brake accepted in ${fmtClock(cooldownLeft)}` : null) : null;

  return (
    <section id="brake" className="brake" aria-labelledby="brake-title">
      <div className="brake-copy">
        <h2 id="brake-title">Take the brake</h2>
        <p className="brake-line">A brake is a 2-minute ENS subname. It can only pause the agent — never steer it.</p>
        <p className="brake-detail">
          The worker registers <code>&lt;label&gt;.brake.{status?.ens ?? "…"}</code> to you on Sepolia. On its next cycle the agent checks the subname on ENS itself and pauses for the time left on it. It
          cannot move the band, trade, or extend itself.
        </p>
      </div>

      <form className="brake-form" onSubmit={pull} noValidate>
        <label className="field">
          <span className="field-k">Your address (optional)</span>
          <input
            type="text"
            inputMode="text"
            autoComplete="off"
            spellCheck={false}
            placeholder="0x… or leave empty for a fresh one"
            value={guest}
            onChange={(e) => setGuest(e.target.value)}
            aria-invalid={!guestOk}
            aria-describedby="guest-help"
          />
          <span id="guest-help" className={`field-help ${guestOk ? "" : "is-bad"}`}>
            {guestOk ? "The subname is owned by this address. No wallet or signature needed." : "That is not a 0x address (40 hex characters)."}
          </span>
        </label>
        <button type="submit" className="brake-handle" disabled={busy || !guestOk || !API || !!blocker}>
          <span className="brake-handle-text">{phase.k === "sending" ? "Registering on Sepolia…" : "Take the brake"}</span>
        </button>
        {blocker && <p className="brake-blocker">{blocker}</p>}
      </form>

      <ol className="brake-slots" aria-live="polite">
        {SLOTS.map((slot, i) => (
          <li key={slot} className={`slot ${slotAt === i ? "has-strip" : ""}`}>
            <span className="slot-k">{slot}</span>
            {slotAt === i ? (
              <div key={phase.k} className={`strip strip--salmon brake-strip ${sent ? "" : "is-ghost"}`}>
                <div className="strip-id">BRK</div>
                <div className="strip-cell strip-cell--grow">
                  {sent ? (
                    <>
                      <code>{sent.label}</code>
                      <span className="strip-sub">
                        {phase.k === "sent" && (queued ? "Tx confirmed · the agent is verifying it on ENS" : "Waiting for the Sepolia tx to confirm")}
                        {phase.k === "paused" && "Honoured · the agent is paused"}
                        {phase.k === "expired" && "Ran out · the agent resumed; a cooldown follows"}
                        {phase.k === "failed" && "The Sepolia tx failed"}{" "}
                        · <Ext href={sent.etherscan ?? etherscanTx(sent.hash)}>Sepolia tx</Ext>
                      </span>
                    </>
                  ) : (
                    <span className="strip-sub">{phase.k === "sending" ? "Registering the subname on Sepolia…" : "Your brake strip lands here"}</span>
                  )}
                </div>
                {phase.k === "paused" && (
                  <div className="strip-cell">
                    <span className="strip-key">Left</span>
                    <strong className="countdown">{fmtClock(pausedLeft)}</strong>
                  </div>
                )}
              </div>
            ) : (
              <span className="slot-empty">{SLOT_HINT[i]}</span>
            )}
          </li>
        ))}
      </ol>

      {phase.k === "refused" && (
        <p className="brake-msg" role="alert">
          {phase.why}
          {phase.waitS !== null && <> {fmtClock(refusedLeft)}.</>}
        </p>
      )}
      {phase.k === "failed" && (
        <p className="brake-msg" role="alert">
          The brake transaction failed on Sepolia ({phase.why}). The agent was not paused.
        </p>
      )}
    </section>
  );
}
