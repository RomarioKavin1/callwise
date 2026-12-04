// The life of one call as a timeline: the 15 min buy window, the 1 h expiry and the 30 min reveal window,
// drawn to scale. Horizontal on wide screens, vertical on narrow ones. A dot travels along the track.
import type { CSSProperties } from "react";
import { how } from "@/lib/explain";

const c = how.life;

export function Timeline() {
  return (
    <div className="tl-wrap tile">
      <p className="sr-only">{c.aria}</p>
      <ol className="tl">
        {c.segs.map((s) => (
          <li key={s.ev} className="tl-seg" style={{ "--w": s.w } as CSSProperties}>
            <span className="tl-at">{s.at}</span>
            <span className="tl-pt" aria-hidden="true" />
            <strong className="tl-ev">{s.ev}</strong>
            <span className="tl-what">{s.what}</span>
            <span className={`tl-band tl-band--${s.tone}`}>{s.band}</span>
          </li>
        ))}
        <li className="tl-seg tl-seg--end">
          <span className="tl-at">{c.end.at}</span>
          <span className="tl-pt" aria-hidden="true" />
          <strong className="tl-ev">{c.end.ev}</strong>
          <span className="tl-what tl-what--miss">{c.end.what}</span>
        </li>
      </ol>
    </div>
  );
}
