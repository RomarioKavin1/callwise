"use client";
import { hashscan } from "@/lib/config";
import { actionLabel } from "@/lib/record";
import { fmtClock, useCountdown, useStatus } from "@/lib/status";
import { Ext, fmtDur, fmtNum, fmtTime } from "./bits";
import { useFeed } from "./FeedProvider";
import { Gauge } from "./Gauge";

const MAX_DEV = 2;
const MAX_AGE_S = 26 * 3600;

export function LivePanel() {
  const { status, error, receivedAt } = useStatus();
  const { items, topicId } = useFeed();
  const pausedLeft = useCountdown(status?.pausedLeftS ?? 0, receivedAt);
  const cooldownLeft = useCountdown(status?.cooldownLeftS ?? 0, receivedAt);
  const last = status?.last ?? null;
  const swaps = (items ?? []).filter((i) => i.record?.swapTx).slice(0, 4);
  const o = last?.oracle;
  const devOk = o?.devPct !== null && o?.devPct !== undefined ? o.devPct <= MAX_DEV : null;
  const ageOk = o?.ageS !== null && o?.ageS !== undefined ? o.ageS <= MAX_AGE_S : null;
  const paused = !!status?.paused && pausedLeft > 0;

  return (
    <section className="live" aria-labelledby="live-title">
      <div className="section-head">
        <h2 id="live-title">The agent, live</h2>
        <p>
          Read from the worker every 5 seconds. Each cycle the agent reads its band from ENS, prices the wallet, decides, and writes the record to HCS.
        </p>
      </div>

      {!status && (
        <div className="strip strip--blue strip--notice" role="status">
          <div className="strip-id">API</div>
          <div className="strip-cell strip-cell--grow">{error ? `The agent's API is unreachable right now (${error}). The HCS log below still reads straight from the mirror node.` : "Connecting to the agent…"}</div>
        </div>
      )}

      {status && (
        <div className="board">
          <div className={`state-row ${paused ? "state-row--paused" : ""}`}>
            <div className="state-cell">
              <span className="k">Cycle</span>
              <span className="v v--big">{status.cycle ?? "—"}</span>
            </div>
            <div className="state-cell">
              <span className="k">State</span>
              <span className="v">
                {paused ? (
                  <>
                    <strong className="pen-ink">Paused</strong> {fmtClock(pausedLeft)} left
                  </>
                ) : (
                  "Running"
                )}
              </span>
              {paused && status.pausedBy && <span className="sub">by brake {status.pausedBy}</span>}
            </div>
            <div className="state-cell">
              <span className="k">Brake cooldown</span>
              <span className="v">{cooldownLeft > 0 ? fmtClock(cooldownLeft) : "none"}</span>
            </div>
            <div className="state-cell">
              <span className="k">Brakes queued</span>
              <span className="v">{status.queued}</span>
            </div>
          </div>

          <div className="strip strip--buff strip--record">
            <div className="strip-id">
              <span className="strip-id-k">CYC</span>
              {last?.cycle ?? "—"}
            </div>
            <div className="strip-cell rec-band">
              <span className="strip-key">Band (owner, on ENS)</span>
              <span className="strip-val">{last?.band ? `${last.band[0]}–${last.band[1]}%` : "unavailable: holds"}</span>
              <span className="strip-sub">{last?.bandSrc ?? "—"}</span>
            </div>
            <div className="strip-cell strip-cell--grow rec-share">
              <span className="strip-key">HBAR share of wallet</span>
              <span className="strip-val">{fmtNum(last?.holdings?.sharePct, 2)}%</span>
              <Gauge band={last?.band ?? null} share={last?.holdings?.sharePct ?? null} target={last?.decision?.targetPct ?? null} />
              <span className="strip-sub">
                {fmtNum(last?.holdings?.hbar, 2)} HBAR · {fmtNum(last?.holdings?.usdc, 2)} USDC
              </span>
            </div>
            <div className="strip-cell rec-oracle">
              <span className="strip-key">Chainlink vs spot</span>
              <span className="strip-val">
                ${fmtNum(o?.chainlink, 5)} <span className="vs">vs</span> ${fmtNum(o?.spot, 5)}
              </span>
              <span className={`strip-sub ${devOk === false ? "is-bad" : ""}`}>
                gap {fmtNum(o?.devPct, 2)}% (holds above {MAX_DEV}%)
              </span>
              <span className={`strip-sub ${ageOk === false ? "is-bad" : ""}`}>oracle age {fmtDur(o?.ageS)} (holds past 26 h)</span>
            </div>
            <div className="strip-cell rec-decision">
              <span className="strip-key">Decision</span>
              <span className="strip-val strip-val--action">
                {actionLabel(last?.decision?.action)}
                {last?.decision?.amountHbar ? ` ${fmtNum(last.decision.amountHbar)} HBAR` : ""}
              </span>
              <span className="strip-sub">{last?.decision?.reason || "—"}</span>
              <span className="strip-sub">at {fmtTime(last?.ts)}</span>
            </div>
          </div>

          <div className="links-row">
            <Ext href={hashscan.topic(topicId)}>HCS topic {topicId} on HashScan</Ext>
            {swaps.length > 0 ? (
              <span className="swaps">
                <span className="k">Recent swaps</span>
                {swaps.map((s) => (
                  <Ext key={s.seq} href={hashscan.tx(s.record!.swapTx!)}>
                    cycle {s.record?.cycle} · {fmtNum(s.record?.decision?.amountHbar)} HBAR
                  </Ext>
                ))}
              </span>
            ) : (
              <span className="sub">No swaps in the last 25 records.</span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
