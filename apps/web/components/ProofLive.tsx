"use client";
import { useCallback, useEffect, useState } from "react";
import { ENS_FALLBACK, etherscanAddr, hashscan } from "@/lib/config";
import { readEns, type EnsRead } from "@/lib/ens";
import { actionLabel } from "@/lib/record";
import { useStatus } from "@/lib/status";
import { Cross, Ext, Tick, fmtNum, fmtTime, short } from "./bits";
import { useFeed } from "./FeedProvider";
import { Pixel } from "./Pixel";

/** The HCS hash chain, recomputed in this browser; the record list folds away. */
export function ChainCheck() {
  const { items, error, topicId } = useFeed();
  const checked = (items ?? []).filter((i) => i.chainOk !== null);
  const good = checked.filter((i) => i.chainOk).length;
  const ok = items !== null && good === checked.length;
  return (
    <div className={`check ${items ? (ok ? "is-ok" : "is-bad") : ""}`}>
      <p className="check-head">
        <span className="check-mark">{items ? ok ? <Tick label="chain verified" /> : <Cross label="chain broken" /> : <Pixel name="gear" className="spin" />}</span>
        <span>
          <strong>Decision log on Hedera</strong>
          {items ? `${good}/${checked.length} hash links verified in your browser` : error ? `mirror node didn't answer (${error}); retrying` : "checking…"}
        </span>
      </p>
      {items && (
        <details className="check-more">
          <summary>See the last {items.length} decisions</summary>
          <ol className="log">
            {items.map((it) => {
              const r = it.record;
              const act = r?.decision?.action;
              return (
                <li key={it.seq}>
                  <span className="log-seq">#{it.seq}</span>
                  <span className="log-time">{fmtTime(r?.ts)}</span>
                  <span className={`log-act ${act && act !== "hold" ? "is-trade" : ""}`}>
                    {actionLabel(act)}
                    {r?.decision?.amountHbar ? ` ${fmtNum(r.decision.amountHbar)}` : ""}
                  </span>
                  <span className="log-reason">
                    {r?.pause ? `paused by brake ${r.pause.label}` : (r?.decision?.reason ?? "unreadable record")}
                    {r?.swapTx && (
                      <>
                        {" "}
                        <Ext href={hashscan.tx(r.swapTx)}>swap</Ext>
                      </>
                    )}
                  </span>
                  <span className="log-chain">{it.chainOk === null ? "—" : it.chainOk ? <Tick label={`links to #${it.seq - 1}`} /> : <Cross label={`does not link to #${it.seq - 1}`} />}</span>
                  <Ext href={hashscan.message(it.consensusTs)} className="log-link">
                    view
                  </Ext>
                </li>
              );
            })}
          </ol>
          <p className="check-foot">
            Topic <Ext href={hashscan.topic(topicId)}>{topicId}</Ext>. Each record carries the sha256 of the one before it.
          </p>
        </details>
      )}
    </div>
  );
}

/** ENS text records, read now through the Universal Resolver on Sepolia. Nothing here is typed into the page. */
export function EnsLive({ ensAppBase }: { ensAppBase: string }) {
  const { status } = useStatus();
  const name = status?.ens ?? ENS_FALLBACK;
  const [read, setRead] = useState<EnsRead | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async (n: string) => {
    try {
      setRead(await readEns(n));
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message.slice(0, 120) : "read failed");
    }
  }, []);

  useEffect(() => {
    if (!name) return;
    const t = setTimeout(() => load(name), 0);
    return () => clearTimeout(t);
  }, [name, load]);

  const band = read?.records.find((r) => r.key === "hearsay.band");
  const ok = !!band?.value;
  return (
    <div className={`check ${read ? (ok ? "is-ok" : "is-bad") : ""}`}>
      <p className="check-head">
        <span className="check-mark">{read ? ok ? <Tick label="read" /> : <Cross label="not readable" /> : <Pixel name="gear" className="spin" />}</span>
        <span>
          <strong>Your rules on ENS</strong>
          {read ? (
            ok ? (
              <>
                <code>hearsay.band</code> = <code>{band?.value}</code> on {name}, read live
              </>
            ) : (
              "the band record is not readable, so the agent holds"
            )
          ) : err ? (
            `couldn't read ENS (${err})`
          ) : name ? (
            `reading ${name} from Sepolia…`
          ) : (
            "waiting for the agent's name…"
          )}
        </span>
      </p>
      {read && (
        <details className="check-more">
          <summary>See all records</summary>
          <dl className="records">
            {read.records.map((r) => (
              <div key={r.key}>
                <dt>{r.key}</dt>
                <dd>{r.value === null ? <span className="is-bad">unreadable</span> : r.value === "" ? <span className="quiet">not set</span> : r.value}</dd>
              </div>
            ))}
          </dl>
          <p className="check-foot">
            Read at {new Date(read.at).toLocaleTimeString("en-GB", { hour12: false })} via resolver {read.resolver ? <Ext href={etherscanAddr(read.resolver)}>{short(read.resolver, 10)}</Ext> : "—"} ·{" "}
            {name && <Ext href={`${ensAppBase}/${name}`}>open in the ENS app</Ext>}
          </p>
        </details>
      )}
    </div>
  );
}
