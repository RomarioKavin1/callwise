// Seal → buy → settle (→ record) as a row of tiles joined by flow lines. It stacks on narrow screens.
// Used in the hero (3 steps), on /how and in the pitch (4 steps).
import { Fragment } from "react";
import { outcomes, steps } from "@/lib/explain";
import { Pixel } from "../Pixel";

/** A flow line between two tiles, with a dot travelling along it. `rev` points it backwards. */
export function FlowLink({ amt, via, rev }: { amt?: string; via?: string; rev?: boolean }) {
  return (
    <li className={`fx-link${rev ? " fx-link--rev" : ""}${amt ? " fx-link--amt" : ""}`} aria-hidden={amt ? undefined : true}>
      {amt && (
        <span className="fx-amt">
          <strong>{amt}</strong>
          {via && <span>{via}</span>}
        </span>
      )}
      <span className="fx-dot" aria-hidden="true" />
    </li>
  );
}

/** HIT / MISS / VOID as three chips. The only colour on the page: mint-silver hit, ember miss. */
export function Outcomes({ className }: { className?: string }) {
  return (
    <ul className={`outs ${className ?? ""}`} aria-label="The three outcomes">
      {outcomes.map((o) => (
        <li key={o.kind}>
          <span className={`chip chip--${o.kind}`}>{o.word}</span>
          <span className="outs-line">{o.line}</span>
        </li>
      ))}
    </ul>
  );
}

export function StepStrip({ count = 4, label }: { count?: 3 | 4; label: string }) {
  const list = steps.slice(0, count);
  return (
    <ol className="fx fx--steps" aria-label={label}>
      {list.map((s, i) => (
        <Fragment key={s.word}>
          <li className="fx-node">
            <span className="fx-top">
              <span className="fx-n">{String(i + 1).padStart(2, "0")}</span>
              <span className="fx-icon">
                <Pixel name={s.icon} />
              </span>
            </span>
            <strong className="fx-word">{s.word}</strong>
            <span className="fx-hint">{s.hint}</span>
            {s.word === "Settle" && <Outcomes />}
          </li>
          {i < list.length - 1 && <FlowLink />}
        </Fragment>
      ))}
    </ol>
  );
}
