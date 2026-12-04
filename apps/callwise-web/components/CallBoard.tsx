// The call board: the page's one blue "desktop". Seller windows on the left (ENS name, on-chain record,
// Wilson bound, implied confidence, price), the sealed calls window on the right. Countdowns tick on the client only.
import { ensProfile } from "@/lib/config";
import { content } from "@/lib/content";
import type { Call, Seller, Source, Sourced } from "@/lib/types";
import { Ext, SourceTag, hbar, pct, usd } from "./bits";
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
  const r = s.onchain;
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
      <p className="seller-rate" title={c.wilsonHint}>
        <strong>{r ? r.wilson.toFixed(2) : "–"}</strong> <span>{c.wilson}</span>
      </p>
      {r && (
        <p className="tally">
          <span className="tally-hit">
            {r.hits} {c.hits}
          </span>
          <span className="tally-miss">
            {r.misses} {c.misses}
          </span>
          <span className="tally-void">
            {r.voids} {c.voids}
          </span>
        </p>
      )}
      {recent.length > 0 && (
        <ol className="streak" aria-label={`${c.recent}: ${recent.map((o) => (o === "paid" ? "hit" : "miss")).join(", ")}`}>
          {recent.map((o, i) => (
            <li key={i} className={`streak-cell streak-cell--${o}`} />
          ))}
        </ol>
      )}
      <dl className="seller-meta">
        <div>
          <dt>{c.perCall}</dt>
          <dd>
            {hbar(s.priceHbar)}
            {s.priceUsd !== null && <span className="quiet"> ≈{usd(s.priceUsd)}</span>}
          </dd>
        </div>
        {r && (
          <div title={c.confidenceHint}>
            <dt>{c.confidence}</dt>
            <dd>{pct(r.confidence)}</dd>
          </div>
        )}
      </dl>
    </li>
  );
}

function CallRow({ call, now }: { call: Call; now: number }) {
  const buyOpen = call.status === "open" && call.buyDeadline * 1000 > now;
  return (
    <li className="call">
      <span className="call-lock" aria-hidden="true">
        <Pixel name="lock" />
      </span>
      <span className="call-main">
        <span className="call-market">{call.market}</span>
        <span className="call-seller">{call.sellerEns ?? call.seller}</span>
        <span className="call-sealed">
          {c.buyers(call.buyers, call.maxBuyers)}
          {buyOpen && <span className="call-open"> · {c.buyOpen}</span>}
        </span>
      </span>
      <span className="call-price">{hbar(call.priceHbar)}</span>
      <span className="call-time">
        <span className="sr-only">{c.reveals}</span>
        {call.links.post ? (
          <a href={call.links.post} target="_blank" rel="noreferrer noopener" className="cd-link" aria-label={`Sealed call ${call.id} on HashScan`}>
            <Countdown iso={call.revealAt} due={c.due} />
          </a>
        ) : (
          <Countdown iso={call.revealAt} due={c.due} />
        )}
      </span>
    </li>
  );
}

export function CallBoard({ sellers, calls, now }: { sellers: Sourced<Seller[]>; calls: Sourced<Call[]>; now: number }) {
  const open = [...calls.data].sort((a, b) => a.expiry - b.expiry);
  return (
    <section className="board" id="board" aria-labelledby="board-title">
      <Deco kind="stars" motion="twinkle" className="board-star" />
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
                <CallRow key={call.id} call={call} now={now} />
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
