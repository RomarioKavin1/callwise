// The market's P&L strip: revenue, costs and net from its own hash-chained ledger on HCS,
// with outside payers and house payers counted separately so test traffic is never passed off as demand.
import { hashscan } from "@/lib/config";
import { content } from "@/lib/content";
import type { Sourced, Stats } from "@/lib/types";
import { Ext, SourceTag, hbar, usd } from "./bits";

const c = content.pnl;

export function Books({ stats, ledgerTopic }: { stats: Sourced<Stats>; ledgerTopic: string | null }) {
  const s = stats.data;
  const live = stats.source === "live";
  const neg = s.netHbar < 0;
  return (
    <section className="books" id="books" aria-labelledby="books-title">
      <div className="title-row">
        <h2 id="books-title" className="section-title">
          {c.title}
        </h2>
        <SourceTag source={stats.source} />
      </div>
      <div className="books-strip">
        <div className="books-cell">
          <span className="books-label">{c.revenue}</span>
          <strong className="books-num">{hbar(s.revenueHbar)}</strong>
        </div>
        <span className="books-op" aria-hidden="true">
          −
        </span>
        <div className="books-cell">
          <span className="books-label">{c.costs}</span>
          <strong className="books-num">{hbar(s.costHbar)}</strong>
        </div>
        <span className="books-op" aria-hidden="true">
          =
        </span>
        <div className={`books-cell books-cell--net ${neg ? "is-neg" : "is-pos"}`}>
          <span className="books-label">{c.net}</span>
          <strong className="books-num">{hbar(s.netHbar)}</strong>
          {s.netUsd !== null && <span className="books-usd">{(neg ? "−" : "") + usd(Math.abs(s.netUsd))}</span>}
        </div>
      </div>
      <div className="books-foot">
        <span className="payers" title={c.houseHint}>
          <span className="payer payer--outside">
            <strong>{s.outsidePayers}</strong> {c.outside(s.outsidePayers)} · {hbar(s.outsideRevenueHbar)}
          </span>
          <span className="payer payer--house">
            <strong>{s.housePayers}</strong> {c.house(s.housePayers)} · {hbar(s.houseRevenueHbar)}
          </span>
        </span>
        {live && ledgerTopic && (
          <span className="books-ledger">
            <Ext href={hashscan.topic(ledgerTopic)}>{c.ledger}</Ext> <span className="quiet">{c.lines(s.lines)}</span>
          </span>
        )}
      </div>
    </section>
  );
}
