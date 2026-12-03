// The settlement feed: one receipt per settled call, stamped PAID (lime) or REFUNDED (pink).
// Live rows link to HashScan; demo rows have no transaction and say so.
import { hashscan } from "@/lib/config";
import { content } from "@/lib/content";
import type { Settlement, Sourced } from "@/lib/types";
import { Ext, SourceTag, usd } from "./bits";
import { Deco } from "./Deco";
import { Pixel } from "./Pixel";
import { Ago } from "./time";

const c = content.receipts;

export function Receipts({ settlements }: { settlements: Sourced<Settlement[]> }) {
  const rows = [...settlements.data].sort((a, b) => Date.parse(b.settledAt) - Date.parse(a.settledAt)).slice(0, 8);
  return (
    <section className="receipts" id="receipts" aria-labelledby="receipts-title">
      <div className="title-row">
        <h2 id="receipts-title" className="section-title">
          {c.title}
        </h2>
        <Deco kind="ring" id="receipts" />
        <SourceTag source={settlements.source} />
      </div>
      {rows.length ? (
        <ul className="slips">
          {rows.map((s) => {
            const paid = s.outcome === "paid";
            return (
              <li key={s.id} className={`slip slip--${s.outcome}`}>
                <span className="slip-stamp" title={paid ? c.paidHint : c.refundedHint}>
                  <span className="slip-icon" aria-hidden="true">
                    <Pixel name={paid ? "check" : "refund"} />
                  </span>
                  {paid ? c.paid : c.refunded}
                </span>
                <span className="slip-what">
                  <span className="slip-market">{s.market}</span>
                  <span className="slip-seller">{s.seller}</span>
                </span>
                <span className="slip-amt">{usd(s.amountUsd)}</span>
                <Ago iso={s.settledAt} />
                <span className="slip-link">
                  {settlements.source === "live" && s.txId ? <Ext href={hashscan.tx(s.txId)}>{c.view}</Ext> : <span className="quiet">{c.noTx}</span>}
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="empty empty--paper">{c.empty}</p>
      )}
    </section>
  );
}
