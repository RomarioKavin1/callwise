// Who makes money, per outcome: seller (per call, 3 buyers), buyer (per call bought), market (per buy).
// Bars are drawn around a zero line, scaled to the largest value on the slide.
import { pitch } from "@/lib/explain";

const c = pitch.earn;
const MAX = 2;
const signed = (v: number) => (v === 0 ? "0" : `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(1)}`);

function Row({ k, v, note }: { k: string; v: number | null; note?: string }) {
  return (
    <div className="net-row">
      <dt>{k}</dt>
      <dd>
        <span className="net-bar" aria-hidden="true">
          {v !== null && (
            <i className={v < 0 ? "is-neg" : v > 0 ? "is-pos" : ""} style={{ width: `${(Math.min(Math.abs(v), MAX) / MAX) * 50}%` }} />
          )}
        </span>
        <span className="net-v">{note ?? `${signed(v ?? 0)} ℏ`}</span>
      </dd>
    </div>
  );
}

export function Earn() {
  return (
    <div className="earn">
      <ul className="rails earn-cols">
        {c.sides.map((s) => (
          <li key={s.who} className="tile rail earn-col">
            <span className="micro">{s.unit}</span>
            <strong className="fx-word">{s.who}</strong>
            <p className="earn-how">{s.how}</p>
            <dl className="net">
              {s.rows.map((r) => (
                <Row key={r.k} k={r.k} v={r.v} note={"note" in r ? r.note : undefined} />
              ))}
            </dl>
            <p className="earn-be">
              <span className="chip chip--void">{c.beLabel}</span> {s.be}
            </p>
          </li>
        ))}
      </ul>
      <p className="slide-cap">{c.cap}</p>
    </div>
  );
}
