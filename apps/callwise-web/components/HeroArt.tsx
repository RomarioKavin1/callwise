// The hero, as a dark bento (after the "Dark Y2K madness" direction): a grainy light-leak tile with the logo
// pill, a dark liquid-chrome scene holding the newest live sealed call (its direction blurred until the reveal),
// a wide tile with the line, a one-sentence definition, a wireframe globe and the two ways in, and a strip tile
// that draws the product in three steps (seal → buy → settle) with links to the explainer and the pitch.
import Link from "next/link";
import { content } from "@/lib/content";
import type { Call } from "@/lib/types";
import { hbar } from "./bits";
import { Deco } from "./Deco";
import { StepStrip } from "./flows/StepStrip";
import LiquidChrome from "./reactbits/LiquidChrome";
import { Countdown } from "./time";

const h = content.hero;
const t = content.ticket;

export function Hero({ call }: { call: Call | null }) {
  const back = call ? call.coverHbar + call.bondHbar : 1.2;
  return (
    <section className="hero" aria-labelledby="hero-title">
      <div className="tile tile--leak">
        {/* The pill threads through the ring: one ring behind it, and the ring's left half again in front. */}
        <div className="logo">
          <span className="logo-ring logo-ring--back" aria-hidden="true">
            <Deco kind="orbit" motion="none" className="logo-orbit" />
          </span>
          <div className="logo-pill">
            <span className="logo-word">callwise</span>
            <span className="logo-sub">{h.kicker}</span>
          </div>
          <span className="logo-ring logo-ring--front" aria-hidden="true">
            <Deco kind="orbit" motion="none" className="logo-orbit" />
          </span>
        </div>
        <ul className="micro-list">
          {h.proof.map((p) => (
            <li key={p.text}>{p.text}</li>
          ))}
        </ul>
      </div>

      <div className="tile tile--scene">
        <div className="scene-bg" aria-hidden="true">
          <LiquidChrome color="#a9c9bf" speed={0.16} amplitude={0.34} exposure={0.62} rippleStrength={1.1} />
        </div>
        <div className="scene-top">
          <span className="micro">{t.label}</span>
          <a href="#builders" className="btn btn--pill">
            <Deco kind="globe" motion="none" className="btn-orb" />
            {h.ctaSecondary}
          </a>
        </div>
        <Deco kind="sparkle-duo" motion="twinkle" className="scene-el scene-el--a" />
        <Deco kind="stars" motion="float" className="scene-el scene-el--b" />

        <figure className="ticket" aria-label={t.label}>
          <div className="ticket-top">
            <span className="ticket-tag">{t.sealed}</span>
            <span className="ticket-id">{call ? `#${call.id}` : t.sample}</span>
          </div>
          <p className="ticket-market">{call?.market ?? "HBAR/USD"}</p>
          <p className="ticket-dir" aria-hidden="true">
            <span>▲ UP</span>
            <span>▼ DOWN</span>
          </p>
          <span className="sr-only">{t.hidden}</span>
          <dl className="ticket-meta">
            <div>
              <dt>{t.seller}</dt>
              <dd>{call?.sellerEns ?? "momo.callwise.eth"}</dd>
            </div>
            <div>
              <dt>{t.price}</dt>
              <dd>{hbar(call?.priceHbar ?? 1)}</dd>
            </div>
            <div>
              <dt>{t.reveal}</dt>
              <dd>{call ? <Countdown iso={call.revealAt} due={content.board.due} /> : "1 h"}</dd>
            </div>
          </dl>
          <figcaption className="ticket-out">
            <span className="chip chip--hit">{t.hit}</span>
            <span className="chip chip--miss">{t.miss(hbar(back))}</span>
          </figcaption>
        </figure>
      </div>

      <div className="tile tile--wide">
        <div className="wide-art" aria-hidden="true">
          <Deco kind="globe" motion="none" />
        </div>
        <div className="wide-copy">
          <h1 id="hero-title">
            {h.title} <span className="hero-dot">•</span> <em>{h.titleEm}</em>
          </h1>
          <p className="hero-sub">{h.sub}</p>
        </div>
        <div className="wide-actions">
          <a href="#board" className="orb-btn">
            <Deco kind="globe" motion="spin" className="orb-btn-globe" />
            <span>{h.ctaPrimary}</span>
          </a>
          <a href="#builders" className="sq-btn" aria-label={h.ctaSecondary}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M7 17 17 7M9 7h8v8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </a>
        </div>
      </div>

      <div className="tile tile--strip">
        <div className="strip-head">
          <span className="micro">{h.stripLabel}</span>
          <span className="strip-links">
            <Link href="/how" className="btn btn--pill btn--text">
              {h.how} →
            </Link>
            <Link href="/pitch" className="btn btn--pill btn--text">
              {h.pitch} →
            </Link>
          </span>
        </div>
        <StepStrip count={3} label={h.stripLabel} />
      </div>
    </section>
  );
}
