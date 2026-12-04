// The hero: the newest live sealed call as a glass ticket (its direction is blurred: nobody can read it
// before the reveal), floating in a cluster of chrome elements from the Y2K pack. The two outcome chips
// under it are the whole product: a hit pays the seller, a miss pays you.
import { content } from "@/lib/content";
import type { Call } from "@/lib/types";
import { hbar } from "./bits";
import { Deco } from "./Deco";
import { Countdown } from "./time";

const t = content.ticket;

export function HeroArt({ call }: { call: Call | null }) {
  const back = call ? call.coverHbar + call.bondHbar : 1.2;
  return (
    <div className="art">
      <Deco kind="globe" className="art-el art-globe" motion="none" />
      <Deco kind="atom" className="art-el art-atom" motion="float" />
      <Deco kind="sparkle-trio" className="art-el art-sparkle" motion="twinkle" />
      <Deco kind="comet" className="art-el art-comet" motion="float" />
      <Deco kind="flower" className="art-el art-flower" motion="spin" />
      <Deco kind="stars" className="art-el art-stars" motion="twinkle" />

      <figure className="ticket" aria-label={t.label}>
        <div className="ticket-top">
          <span className="ticket-tag">{t.sealed}</span>
          <span className="ticket-id">{call ? `#${call.id}` : t.sample}</span>
        </div>
        <p className="ticket-market">{call?.market ?? "HBAR / USD · 1 h"}</p>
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
  );
}
