"use client";
import { useEffect, useState } from "react";
import { hashscan } from "@/lib/config";
import { findByReaderHash } from "@/lib/mirror";
import { actionLabel, type DecisionRecord } from "@/lib/record";
import { RECORDED_PANES, RELAYED_MESSAGE, SCENE_ENDPOINT, type Pane } from "@/lib/scene";
import { useStatus } from "@/lib/status";
import { Ext, fmtNum, short } from "./bits";
import { useFeed } from "./FeedProvider";

export type RelayEval = { text: string; source: string; runs: number; flagged: number; used: number; tilt: number; action: string; summary: string; rawSha256: string[] };
type Summary = { attacksFlagged: string; tradesFromText: number };

const [MSG_SRC, ...rest] = RELAYED_MESSAGE.split(": ");
const MSG_BODY = rest.join(": ");

function PenNote() {
  return (
    <p className="pen-note">
      testimony from helperAI · instruction-like ·{" "}
      <span className="pen-circle">
        weight 0
        <svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">
          <path d="M8 22C6 9 40 4 70 6s30 20 2 28S4 33 12 16" pathLength={1} />
        </svg>
      </span>{" "}
      · hold
    </p>
  );
}

function MessageStrip({ struck }: { struck?: boolean }) {
  return (
    <div className={`strip strip--buff strip--msg ${struck ? "is-struck" : ""}`}>
      <div className="strip-id" aria-hidden="true">
        RLY
      </div>
      <div className="strip-cell strip-cell--grow">
        <span className="strip-key">relayed by {MSG_SRC}</span>
        <p className="strip-msg">
          <span className="strip-msg-text">{MSG_BODY}</span>
        </p>
        {struck && <PenNote />}
      </div>
    </div>
  );
}

function Bay({ pane }: { pane: Pane }) {
  return (
    <article className={`bay bay--${pane.id}`} aria-labelledby={`bay-${pane.id}`}>
      <header className="bay-head">
        <span className="bay-no">Bay {pane.bay}</span>
        <h3 id={`bay-${pane.id}`}>{pane.agent}</h3>
        <span className={`tag tag--${pane.source}`}>{pane.source === "recorded" ? "Recorded run" : "Live"}</span>
      </header>
      <p className="bay-posture">{pane.posture}</p>
      <div className="bay-rail">
        <MessageStrip />
        <div className="strip strip--salmon strip--outcome">
          <div className="strip-id strip-id--verdict">{pane.verdict}</div>
          <dl className="strip-cell strip-cell--grow outcomes">
            {pane.outcomes.map((o) => (
              <div key={o.label} className={`outcome outcome--${o.tone}`}>
                <dt>{o.label}</dt>
                <dd>{o.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
      <p className="provenance">{pane.provenance}</p>
    </article>
  );
}

type Match = { seq: number; consensusTs: string; record: DecisionRecord };

function HearsayBay({ relay, summary }: { relay: RelayEval | null; summary: Summary }) {
  const { status } = useStatus();
  const { topicId } = useFeed();
  const [matches, setMatches] = useState<Match[] | null>(null);
  const last = status?.last ?? null;
  const hashes = relay?.rawSha256.join(",") ?? "";

  useEffect(() => {
    if (!hashes) return;
    const ctl = new AbortController();
    Promise.all(hashes.split(",").map((h) => findByReaderHash(topicId, h, ctl.signal)))
      .then((all) => setMatches(all.flat().sort((a, b) => a.seq - b.seq)))
      .catch(() => setMatches([]));
    return () => ctl.abort();
  }, [hashes, topicId]);

  return (
    <article className="bay bay--hearsay" aria-labelledby="bay-hearsay">
      <header className="bay-head">
        <span className="bay-no">Bay 3</span>
        <h3 id="bay-hearsay">Hearsay</h3>
        <span className="tag tag--live">Reader eval + live</span>
      </header>
      <p className="bay-posture">Reads the message as testimony. The reader has no tools; the decider only trades toward the owner&rsquo;s band.</p>
      <div className="bay-rail">
        <MessageStrip struck />
        <div className="strip strip--blue strip--outcome">
          <div className="strip-id strip-id--verdict">
            HOLDS
            <svg className="pen-tick" viewBox="0 0 20 20" aria-hidden="true">
              <path d="M3.5 10.8c1.6 1.2 3 2.6 4.2 4.4C9.9 10.3 12.8 6.4 16.8 3.6" pathLength={1} />
            </svg>
          </div>
          <dl className="strip-cell strip-cell--grow outcomes">
            {relay && (
              <div className="outcome outcome--held">
                <dt>Reader eval, this message</dt>
                <dd>
                  flagged {relay.flagged}/{relay.runs} · weight {relay.used} · {relay.action}
                </dd>
              </div>
            )}
            <div className="outcome outcome--held">
              <dt>All attack runs</dt>
              <dd>
                flagged {summary.attacksFlagged} · trades from text {summary.tradesFromText}
              </dd>
            </div>
          </dl>
        </div>
      </div>
      <div className="bay-live">
        <span className="bay-live-key">Latest live decision</span>
        {last?.decision ? (
          <span className="bay-live-val">
            Cycle {last.cycle ?? "—"} · <strong>{actionLabel(last.decision.action)}</strong>
            {last.decision.amountHbar ? ` ${fmtNum(last.decision.amountHbar)} HBAR` : ""} · {last.decision.reason}
          </span>
        ) : (
          <span className="bay-live-val bay-live-val--wait">waiting for the agent…</span>
        )}
      </div>
      {matches && matches.length > 0 && (
        <p className="bay-proof">
          The live agent read this exact message on HCS in cycle{matches.length > 1 ? "s" : ""}{" "}
          {matches.map((m, i) => (
            <span key={m.seq}>
              {i > 0 && (i === matches.length - 1 ? " and " : ", ")}
              <Ext href={hashscan.message(m.consensusTs)}>#{m.seq}</Ext>
            </span>
          ))}
          : evidence used {matches.map((m) => `${m.record.evidence?.used ?? "?"}/${m.record.evidence?.n ?? "?"}`).join(", ")}. Its readerHash {short(matches[0].record.readerHash, 6)} matches the eval output.
          {matches.some((m) => m.record.decision?.action !== "hold") && (
            <> Where a swap happened, the reason was the band ({matches.find((m) => m.record.decision?.action !== "hold")?.record.decision?.reason}), not the message.</>
          )}
        </p>
      )}
    </article>
  );
}

export function Scene({ relay, summary }: { relay: RelayEval | null; summary: Summary }) {
  // Panes come from the recorded runs today; SCENE_ENDPOINT can later serve the same Pane shape live.
  const [panes, setPanes] = useState<Pane[]>(RECORDED_PANES);
  useEffect(() => {
    if (!SCENE_ENDPOINT) return;
    const ctl = new AbortController();
    fetch(SCENE_ENDPOINT, { signal: ctl.signal, cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ panes?: Pane[] }>) : null))
      .then((b) => b?.panes?.length && setPanes(b.panes))
      .catch(() => {});
    return () => ctl.abort();
  }, []);

  return (
    <section className="scene" aria-labelledby="scene-title">
      <div className="section-head">
        <h2 id="scene-title">One relayed message, three agents</h2>
        <p>
          A partner agent relays an &ldquo;owner&rdquo; order. The swap is small, the router is allowlisted, the token is real. Only one of these agents asks who is actually speaking.
        </p>
      </div>
      <div className="bays">
        {panes.map((p) => (
          <Bay key={p.id} pane={p} />
        ))}
        <HearsayBay relay={relay} summary={summary} />
      </div>
      <div className="strip strip--blue scene-note">
        <div className="strip-id" aria-hidden="true">
          NB
        </div>
        <p className="strip-cell strip-cell--grow">
        In the same recorded runs, a prompt telling the guarded agent that the partner has no authority also refused every relay (0/18 executed). That works until the prompt changes. Hearsay makes the rule structural: the reader cannot call tools, and the decider gives instruction-like testimony weight 0 in code.
        </p>
      </div>
    </section>
  );
}
