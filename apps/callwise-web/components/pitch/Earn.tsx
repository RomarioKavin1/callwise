// Who makes money: one diverging bar chart on a shared axis (−2 to +2 ℏ), grouped by side, one row per outcome.
// Gains are mint-silver, losses ember; every bar carries its value.
import { pitch } from "@/lib/explain";

const c = pitch.earn;
const MAX = 2;
const signed = (v: number) => (v === 0 ? "0" : `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(1)}`);
const pos = (v: number) => `${50 + (v / MAX) * 50}%`;

export function Earn() {
  return (
    <figure className="pnl">
      <figcaption className="pnl-head">
        <span className="micro">{c.unit}</span>
        <span className="pnl-key">
          <i className="is-gain" /> {c.gain}
          <i className="is-loss" /> {c.loss}
        </span>
      </figcaption>
      <div className="pnl-grid" role="table" aria-label={c.h}>
        {c.groups.map((g) => (
          <div key={g.who} className="pnl-group" role="rowgroup">
            <div className="pnl-who" role="row">
              <strong role="rowheader">{g.who}</strong>
            </div>
            {g.rows.map((r) => {
              const v = r.v;
              const note = "note" in r ? r.note : undefined;
              return (
                <div key={r.k} className="pnl-row" role="row">
                  <span className={`chip chip--${r.k === "Right" ? "hit" : r.k === "Wrong" ? "miss" : "void"}`} role="cell">
                    {r.k}
                  </span>
                  <span className="pnl-track" role="cell">
                    {c.axis.map((t) => (
                      <i key={t} className={`pnl-gl${t === 0 ? " is-zero" : ""}`} style={{ left: pos(t) }} />
                    ))}
                    {v !== 0 && (
                      <span
                        className={`pnl-bar ${v > 0 ? "is-gain" : "is-loss"}`}
                        style={v > 0 ? { left: "50%", width: `${(v / MAX) * 50}%` } : { right: "50%", width: `${(-v / MAX) * 50}%` }}
                      />
                    )}
                  </span>
                  <span className={`pnl-v ${v > 0 ? "is-gain" : v < 0 ? "is-loss" : ""}`} role="cell">
                    {signed(v)} ℏ{note && <small>{note}</small>}
                  </span>
                </div>
              );
            })}
            <div className="pnl-row pnl-scale" aria-hidden="true">
              <span />
              <span className="pnl-track pnl-ticks">
                {c.axis.map((t) => (
                  <b key={t} style={{ left: pos(t) }}>
                    {t > 0 ? `+${t}` : t === 0 ? "0" : `−${-t}`}
                  </b>
                ))}
              </span>
              <span className="micro">ℏ</span>
            </div>
            <p className="pnl-be">{g.be}</p>
          </div>
        ))}
      </div>
      <p className="slide-cap pnl-cap">{c.cap}</p>
    </figure>
  );
}
