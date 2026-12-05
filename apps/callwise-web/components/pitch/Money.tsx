// Where one buy's money goes: what goes in (buyer 1 ℏ split into fee + cover, seller's 0.6 bond), what the escrow
// holds (1.2 ℏ), and who gets it per outcome. Bar widths are to scale (0.1 ℏ = one unit of 12).
import { pitch } from "@/lib/explain";

const m = pitch.money;
const w = (hbar: number) => `${(hbar / 1.2) * 100}%`;

export function Money() {
  return (
    <div className="money">
      <div className="money-in tile">
        <span className="micro">{m.inLabel}</span>
        <div className="money-row">
          <span className="money-k">
            {m.buyer.k} <b>{m.buyer.total}</b>
          </span>
          <span className="money-bar">
            <span className="seg seg--fee" style={{ width: w(0.4) }}>
              {m.buyer.fee}
            </span>
            <span className="seg seg--esc" style={{ width: w(0.6) }}>
              {m.buyer.cover}
            </span>
          </span>
        </div>
        <div className="money-row">
          <span className="money-k">
            {m.seller.k} <b>{m.seller.total}</b>
          </span>
          <span className="money-bar">
            <span className="seg seg--gap" style={{ width: w(0.4) }} aria-hidden="true" />
            <span className="seg seg--esc" style={{ width: w(0.6) }}>
              {m.seller.bond}
            </span>
          </span>
        </div>
        <div className="money-pot">
          <span className="money-k">
            {m.pot.k} <b>{m.pot.v}</b>
          </span>
          <span className="money-bar">
            <span className="seg seg--pot" style={{ width: "100%" }}>
              {m.pot.hint}
            </span>
          </span>
        </div>
      </div>
      <span className="money-arrow" aria-hidden="true">
        →
      </span>
      <div className="money-out tile">
        <span className="micro">{m.outLabel}</span>
        <ul>
          {m.outs.map((o) => (
            <li key={o.k}>
              <span className={`chip chip--${o.chip}`}>{o.k}</span>
              <strong>{o.v}</strong>
              <span>{o.n}</span>
            </li>
          ))}
        </ul>
      </div>
      <p className="slide-cap money-cap">{m.cap}</p>
    </div>
  );
}
