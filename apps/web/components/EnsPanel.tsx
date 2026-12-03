"use client";
import { useCallback, useEffect, useState } from "react";
import { ENS_FALLBACK, RECORD_KEYS, etherscanAddr } from "@/lib/config";
import { readEns, type EnsRead } from "@/lib/ens";
import { useStatus } from "@/lib/status";
import { Ext, short } from "./bits";

export function EnsPanel({ ensAppBase }: { ensAppBase: string | null }) {
  const { status } = useStatus();
  const name = status?.ens ?? ENS_FALLBACK;
  const [read, setRead] = useState<EnsRead | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (n: string) => {
    setLoading(true);
    try {
      setRead(await readEns(n));
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message.slice(0, 120) : "read failed");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!name) return;
    const t = setTimeout(() => load(name), 0);
    return () => clearTimeout(t);
  }, [name, load]);

  const live = status?.inflight && status.paused && status.inflight.label === status.pausedBy ? status.inflight : null;

  return (
    <section className="ens" aria-labelledby="ens-title">
      <div className="section-head">
        <h2 id="ens-title">The owner speaks through ENS</h2>
        <p>
          The agent&rsquo;s band and identity live in text records on <strong>{name ?? "…"}</strong> (ENSv2, Sepolia). This page reads them now, in your browser, through the Universal Resolver. Nothing below is typed into the page.
        </p>
      </div>

      <div className="ens-grid">
        <div className="register">
          <div className="register-head">
            <span>Text records</span>
            <button type="button" className="text-btn" onClick={() => name && load(name)} disabled={!name || loading}>
              {loading ? "Reading…" : "Read again"}
            </button>
          </div>
          {err && <p className="feed-empty">Could not read ENS ({err}).</p>}
          {!read && !err && (
            <dl className="records records--ghost" aria-live="polite">
              {RECORD_KEYS.map((k, i) => (
                <div key={k} className="record">
                  <dt>{k}</dt>
                  <dd className="quiet">{i === 0 ? (name ? "reading from Sepolia…" : "waiting for the agent's name…") : ""}</dd>
                </div>
              ))}
            </dl>
          )}
          {read && (
            <dl className="records">
              {read.records.map((r) => (
                <div key={r.key} className={`record ${r.key === "hearsay.band" ? "record--band" : ""}`}>
                  <dt>{r.key}</dt>
                  <dd>{r.value === null ? <span className="is-bad">unreadable</span> : r.value === "" ? <span className="quiet">not set</span> : r.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {read && (
            <p className="register-foot">
              Read at {new Date(read.at).toLocaleTimeString("en-GB", { hour12: false })} · resolver {read.resolver ? <Ext href={etherscanAddr(read.resolver)}>{short(read.resolver, 10)}</Ext> : "—"}
              {ensAppBase && name && (
                <>
                  {" "}
                  · <Ext href={`${ensAppBase}/${name}`}>Open in the ENS app</Ext>
                </>
              )}
            </p>
          )}
        </div>

        <div className="subtree">
          <h3>The brake subtree</h3>
          <ol className="tree">
            <li>
              <code>{name ?? "name.eth"}</code>
              <span>Owner&rsquo;s name. Holds the band and the records.</span>
            </li>
            <li>
              <code>brake.{name ?? "name.eth"}</code>
              <span>Its own registry. The page key may only register children here: no records, no band.</span>
            </li>
            <li>
              <code>&lt;label&gt;.brake.{name ?? "name.eth"}</code>
              <span>Owned by the guest, expires in at most 135 s, grants no roles.</span>
            </li>
          </ol>
          <p className="subtree-rule">
            Each cycle the agent checks a claimed brake on ENS itself: right owner, 0 &lt; time left &le; 135 s, no roles, never used before. A valid brake only pauses, for the time it has left. Then a cooldown stops anyone from holding the agent down.
          </p>
          {live && (
            <p className="subtree-live">
              Live now: <code>{live.fullName}</code>
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
