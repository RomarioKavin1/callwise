// "Who can cheat, and what stops them": one tile per actor. Each row is an attempt, struck through, and the
// thing that stops it. The single real trust assumption is the ember row.
import { how } from "@/lib/explain";
import { Ext } from "../bits";
import { Pixel } from "../Pixel";

const c = how.trust;

export function TrustMap() {
  return (
    <ul className="guards">
      {c.actors.map((a) => (
        <li key={a.who} className="guard tile">
          <div className="guard-head">
            <span className="guard-icon">
              <Pixel name={a.icon} />
            </span>
            <h3 className="guard-who">{a.who}</h3>
          </div>
          <ul className="guard-rows">
            {a.rows.map((r) => (
              <li key={r.try} className={`guard-row guard-row--${r.by}`}>
                <span className="guard-try">
                  <span className="sr-only">Tries to: </span>
                  {r.try}
                </span>
                <span className="guard-stop">
                  <span className="sr-only">Stopped by: </span>
                  {r.stop}
                </span>
                <span className="guard-by">
                  <span className={`trust-by trust-by--${r.by}`}>{c.by[r.by]}</span>
                  {r.href && (
                    <Ext href={r.href} className="guard-tx">
                      {c.tx}
                    </Ext>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}
