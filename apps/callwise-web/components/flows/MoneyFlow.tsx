// Where the HBAR goes. "In": buyer → market → escrow ← seller. "Out": one card per outcome with the transfers
// and each party's net, drawn as bars around a zero line.
import { Fragment } from "react";
import { how } from "@/lib/explain";
import { FlowLink } from "./StepStrip";

const c = how.money;
const signed = (v: number) => (v === 0 ? "0" : `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(1)}`);

function Net({ who, v }: { who: string; v: number }) {
  return (
    <div className="net-row">
      <dt>{who}</dt>
      <dd>
        <span className="net-bar" aria-hidden="true">
          <i className={v < 0 ? "is-neg" : v > 0 ? "is-pos" : ""} style={{ width: `${Math.abs(v) * 50}%` }} />
        </span>
        <span className="net-v">{signed(v)} ℏ</span>
      </dd>
    </div>
  );
}

export function MoneyFlow() {
  return (
    <div className="money">
      <div className="money-in tile">
        <span className="micro">{c.inLabel}</span>
        <ol className="fx fx--money" aria-label="Money going in, per buyer">
          {c.in.map((n, i) =>
            "who" in n ? (
              <li key={i} className="fx-node fx-node--party">
                <strong className="fx-word">{n.who}</strong>
                <span className="fx-hint">{n.note}</span>
              </li>
            ) : (
              <FlowLink key={i} amt={n.amt} via={n.via} rev={"rev" in n && n.rev} />
            ),
          )}
        </ol>
      </div>

      <span className="micro money-out-label">{c.outLabel}</span>
      <ul className="pays">
        {c.out.map((o) => (
          <li key={o.kind} className={`pay tile pay--${o.kind}`}>
            <div className="pay-head">
              <span className={`chip chip--${o.kind}`}>{o.word}</span>
              <span className="micro">{o.when}</span>
            </div>
            <ul className="pay-flows">
              {o.flows.map((f) => (
                <li key={f.from + f.to + f.amt}>
                  <span className="pay-from">{f.from}</span>
                  <span className="pay-arrow" aria-hidden="true" />
                  <span className="sr-only">pays</span>
                  <span className="pay-to">{f.to}</span>
                  <strong className="pay-amt">{f.amt}</strong>
                  <span className="pay-note">{f.note}</span>
                </li>
              ))}
            </ul>
            <dl className="net" aria-label={`Net result on a ${o.word.toLowerCase()}`}>
              {o.net.map((n) => (
                <Fragment key={n.who}>
                  <Net who={n.who} v={n.v} />
                </Fragment>
              ))}
            </dl>
          </li>
        ))}
      </ul>
      <p className="xp-foot">{c.foot}</p>
    </div>
  );
}
