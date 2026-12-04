// The call board. Seller cards on the left (ENS name, pitch, on-chain right/wrong record, recent streak, price),
// the sealed calls on the right (buy window or reveal countdown). Countdowns tick on the client only.
import { ensProfile } from "@/lib/config";
import { content } from "@/lib/content";
import type { Call, Seller, Source, Sourced } from "@/lib/types";
import { Ext, SourceTag, hbar, usd } from "./bits";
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
      <p className="seller-rate" title={c.recordHint}>
        <strong>{r && r.hits + r.misses > 0 ? `${Math.round((100 * r.hits) / (r.hits + r.misses))}%` : "–"}</strong>{" "}
        <span>{r ? c.ofRight(r.hits, r.hits + r.misses) : c.noRecord}</span>
        {s.house && (
          <span className="seller-house" title={c.houseHint}>
            {c.house}
          </span>
        )}
      </p>
      {s.strategy && <p className="seller-pitch">{s.strategy.length > 110 ? `${s.strategy.slice(0, 108)}…` : s.strategy}</p>}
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
      </dl>
    </li>
  );
}

function CallRow({ call, now }: { call: Call; now: number }) {
  const buyOpen = call.status === "open" && call.buyable !== false && call.buyers < call.maxBuyers && call.buyDeadline * 1000 > now;
  const until = buyOpen ? new Date(call.buyDeadline * 1000).toISOString() : call.revealAt;
  return (
    <li className="call">
      <span className="call-lock" aria-hidden="true">
        <Pixel name="lock" />
      </span>
      <span className="call-main">
        <span className="call-market">{call.market}</span>
        <span className="call-seller">{call.sellerEns ?? call.seller}</span>
        <span className="call-sealed">
          {c.buyers(call.buyers, call.maxBuyers)} ·{" "}
          {buyOpen ? (
            <a href="#builders" className="call-open">
              {c.howToBuy}
            </a>
          ) : (
            <span className="quiet">{c.closed}</span>
          )}
        </span>
      </span>
      <span className="call-price">{hbar(call.priceHbar)}</span>
      <span className="call-time">
        <span className="call-when">{buyOpen ? c.buyCloses : c.reveals}</span>
        {call.links.post ? (
          <a href={call.links.post} target="_blank" rel="noreferrer noopener" className="cd-link" aria-label={`Sealed call ${call.id} on HashScan`}>
            <Countdown iso={until} due={buyOpen ? c.closed : c.due} />
          </a>
        ) : (
          <Countdown iso={until} due={buyOpen ? c.closed : c.due} />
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
