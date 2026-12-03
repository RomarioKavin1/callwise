"use client";
import { hashscan } from "@/lib/config";
import { actionLabel } from "@/lib/record";
import { Cross, Ext, Tick, fmtDate, fmtNum, fmtTime, short } from "./bits";
import { useFeed } from "./FeedProvider";

export function Feed() {
  const { items, error, topicId } = useFeed();
  const checked = (items ?? []).filter((i) => i.chainOk !== null);
  const good = checked.filter((i) => i.chainOk).length;

  return (
    <section className="feed" aria-labelledby="feed-title">
      <div className="section-head">
        <h2 id="feed-title">Every decision, on HCS</h2>
        <p>
          The last 25 records on topic <Ext href={hashscan.topic(topicId)}>{topicId}</Ext>, read from the Hedera mirror node. Each record carries the sha256 of the previous record&rsquo;s exact bytes. Your browser recomputes every link.
        </p>
      </div>

      {items && (
        <p className={`chain-sum ${good === checked.length ? "" : "is-bad"}`}>
          {good === checked.length ? <Tick /> : <Cross />}
          Chain check: {good} of {checked.length} links verified in this browser
          {checked.length < items.length ? " (the oldest record's parent is outside the window)" : ""}.
        </p>
      )}
      {!items && (
        <ol className="log" aria-live="polite">
          {[0, 1, 2, 3].map((i) => (
            <li key={i} className="log-strip log-strip--ghost">
              <span className="log-seq">#</span>
              <span className="log-ghost-text">{i === 0 ? (error ? `The mirror node did not answer (${error}). Retrying every 15 seconds.` : "Reading the topic from the mirror node…") : ""}</span>
            </li>
          ))}
        </ol>
      )}

      {items && (
        <ol className="log">
          {items.map((it) => {
            const r = it.record;
            const act = r?.decision?.action;
            return (
              <li key={it.seq} className={`log-strip log-strip--${act === "hold" ? "hold" : act ? "trade" : "unknown"} ${r?.pause ? "log-strip--paused" : ""}`}>
                <span className="log-seq" aria-label={`Sequence ${it.seq}`}>
                  {it.seq}
                </span>
                <span className="log-time">
                  {fmtTime(r?.ts)}
                  <span className="log-date">{fmtDate(r?.ts)}</span>
                </span>
                <span className="log-band">
                  {r?.band ? `${r.band[0]}–${r.band[1]}%` : r ? "no band" : "—"}
                  <span className="log-src">{r?.bandSrc ?? ""}</span>
                </span>
                <span className="log-decision">
                  <strong>
                    {actionLabel(act)}
                    {r?.decision?.amountHbar ? ` ${fmtNum(r.decision.amountHbar)} HBAR` : ""}
                  </strong>
                  <span className="log-reason">{r?.decision?.reason ?? (r ? "" : "unreadable record")}</span>
                  {r?.swapTx && (
                    <Ext href={hashscan.tx(r.swapTx)} className="log-swap">
                      swap {r.swapStatus?.toLowerCase() ?? ""}
                    </Ext>
                  )}
                </span>
                <span className="log-brake">
                  {r?.pause && (
                    <span className="brake-chip">
                      paused by {r.pause.label}
                      {r.pause.left !== null ? ` · ${r.pause.left} s` : ""}
                    </span>
                  )}
                  {r?.brakes
                    .filter((b) => !(r.pause && b.ok && b.label === r.pause.label))
                    .map((b) => (
                      <span key={b.label + b.ttl} className={`brake-chip ${b.ok ? "" : "brake-chip--no"}`}>
                        {b.label} {b.ok ? "honoured" : `refused: ${b.reason ?? "invalid"}`}
                      </span>
                    ))}
                </span>
                <span className="log-chain" title={it.expectedPrev ? `prevHash ${r?.prevHash}\nsha256(#${it.seq - 1}) ${it.expectedPrev}` : "previous record not in this window"}>
                  {it.chainOk === null ? <span className="log-chain-na">—</span> : it.chainOk ? <Tick label={`links to #${it.seq - 1}`} /> : <Cross label={`does not link to #${it.seq - 1}`} />}
                  <span className="log-hash">{short(r?.prevHash, 7)}</span>
                </span>
                <Ext href={hashscan.message(it.consensusTs)} className="log-link">
                  HashScan
                </Ext>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
