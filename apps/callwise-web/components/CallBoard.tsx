// The call board: the page's one blue "desktop". Seller windows on the left, the open
// (sealed) calls window on the right. Countdowns tick on the client only.
import { ensProfile } from "@/lib/config";
import { content } from "@/lib/content";
import type { Call, Seller, Source, Sourced } from "@/lib/types";
import { Ext, SourceTag, pct, usd } from "./bits";
import { Deco } from "./Deco";
import { Pixel } from "./Pixel";
import { Countdown } from "./time";

const c = content.board;

/** A stable iridescent hue per seller, for the avatar blob. */
function hue(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

function EnsName({ name, source }: { name: string; source: Source }) {
  // Demo names are not registered, so they are never linked.
  return source === "live" ? <Ext href={ensProfile(name)}>{name}</Ext> : <span>{name}</span>;
}

function SellerCard({ s, source }: { s: Seller; source: Source }) {
  const h = hue(s.ens);
  const recent = (s.recent ?? []).slice(-8);
  return (
    <li className="seller">
      <div className="seller-top">
        <span
          className="avatar"
          aria-hidden="true"
          style={{ background: `linear-gradient(135deg, hsl(${h} 95% 82%), hsl(${(h + 70) % 360} 90% 72%) 55%, hsl(${(h + 140) % 360} 85% 78%))` }}
        />
        <span className="seller-name">
          <EnsName name={s.ens} source={source} />
        </span>
      </div>
      <p className="seller-rate">
        <strong>{pct(s.hitRate)}</strong> <span>{c.hitRate}</span>
      </p>
      {recent.length > 0 && (
        <ol className="streak" aria-label={`${c.recent}: ${recent.map((o) => (o === "paid" ? "right" : "wrong")).join(", ")}`}>
          {recent.map((o, i) => (
            <li key={i} className={`streak-cell streak-cell--${o}`} />
          ))}
        </ol>
      )}
      <dl className="seller-meta">
        <div>
          <dt>{c.settled}</dt>
          <dd>{s.settled.toLocaleString("en-US")}</dd>
        </div>
        <div>
          <dt>{c.perCall}</dt>
          <dd>{usd(s.priceUsd)}</dd>
        </div>
      </dl>
    </li>
  );
}

function CallRow({ call }: { call: Call }) {
  return (
    <li className="call">
      <span className="call-lock" aria-hidden="true">
        <Pixel name="lock" />
      </span>
      <span className="call-main">
        <span className="call-market">{call.market}</span>
        <span className="call-seller">{call.seller}</span>
        <span className="call-sealed">
          {c.sealed}
          {typeof call.buyers === "number" && <> · {c.buyers(call.buyers)}</>}
        </span>
      </span>
      <span className="call-price">{usd(call.priceUsd)}</span>
      <span className="call-time">
        <span className="sr-only">{c.reveals}</span>
        <Countdown iso={call.revealAt} due={c.due} />
      </span>
    </li>
  );
}

export function CallBoard({ sellers, calls }: { sellers: Sourced<Seller[]>; calls: Sourced<Call[]> }) {
  const open = [...calls.data].sort((a, b) => Date.parse(a.revealAt) - Date.parse(b.revealAt));
  return (
    <section className="board" id="board" aria-labelledby="board-title">
      <Deco kind="star" id="board" className="board-star" />
      <div className="board-head">
        <h2 id="board-title" className="section-title">
          {c.title}
        </h2>
        <SourceTag source={sellers.source === "live" && calls.source === "live" ? "live" : "demo"} />
      </div>

      <div className="board-grid">
        <div className="win win--sellers">
          <div className="win-bar">
            <h3>{c.sellers}</h3>
            <span className="win-btns" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          </div>
          {sellers.data.length ? (
            <ul className="sellers">
              {sellers.data.map((s) => (
                <SellerCard key={s.ens} s={s} source={sellers.source} />
              ))}
            </ul>
          ) : (
            <p className="empty">{c.noSellers}</p>
          )}
        </div>

        <div className="win win--calls">
          <div className="win-bar">
            <h3>{c.open}</h3>
            <span className="win-btns" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          </div>
          {open.length ? (
            <ul className="calls">
              {open.map((call) => (
                <CallRow key={call.id} call={call} />
              ))}
            </ul>
          ) : (
            <p className="empty">{c.empty}</p>
          )}
        </div>
      </div>
    </section>
  );
}
