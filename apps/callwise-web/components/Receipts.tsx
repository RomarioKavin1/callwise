// The settlement feed: one receipt per settled call, stamped HIT (lime), MISS (pink) or VOID (silver).
// Live rows link to HashScan (settle tx) and Etherscan (the ENS record write); demo rows have no links.
import { content } from "@/lib/content";
import type { Result, Settlement, Sourced } from "@/lib/types";
import { Ext, SourceTag } from "./bits";
import { Deco } from "./Deco";
import { Pixel, type PixelName } from "./Pixel";
import { Ago } from "./time";

const c = content.receipts;

const STAMP: Record<Result, { label: string; hint: string; icon: PixelName }> = {
  hit: { label: c.hit, hint: c.hitHint, icon: "check" },
  miss: { label: c.miss, hint: c.missHint, icon: "refund" },
  void: { label: c.void, hint: c.voidHint, icon: "scale" },
};

/**
 * What moved, per call. HIT: the seller is paid the covers (cover x buyers). MISS: each buyer gets cover + bond
 * (1.2 ℏ at the house terms). VOID: each buyer gets the full price back on v2 (ids from 1000), the cover only on v1.
 */
export function amount(s: Pick<Settlement, "result" | "buyers" | "coverHbar" | "bondHbar" | "priceHbar" | "id"> & { callId?: string }) {
  const r2 = (x: number) => +x.toFixed(2);
  if (!s.buyers) return c.noBuyers;
  if (s.result === "hit") return c.hitAmt(r2(s.coverHbar * s.buyers));
  if (s.result === "miss") return c.missAmt(r2(s.coverHbar + s.bondHbar), s.buyers);
  // v2 calls (ids from 1000): the market hands its fee back too, so the buyer gets the full price back.
  if (Number(s.callId ?? s.id) >= 1000) return c.voidFullAmt(r2(s.priceHbar * s.buyers));
  return c.voidAmt(r2(s.coverHbar * s.buyers));
}

export function Receipts({ settlements }: { settlements: Sourced<Settlement[]> }) {
  const rows = [...settlements.data].sort((a, b) => Date.parse(b.settledAt) - Date.parse(a.settledAt)).slice(0, 8);
  const live = settlements.source === "live";
  return (
    <section className="receipts" id="receipts" aria-labelledby="receipts-title">
      <div className="title-row">
        <h2 id="receipts-title" className="section-title">
          {c.title}
        </h2>
        <Deco kind="comet" />
        <SourceTag source={settlements.source} />
      </div>
      {rows.length ? (
        <ul className="slips">
          {rows.map((s) => {
            const st = STAMP[s.result] ?? STAMP.void;
            return (
              <li key={s.id} className={`slip slip--${s.result}`}>
                <span className="slip-stamp" title={st.hint}>
                  <span className="slip-icon" aria-hidden="true">
                    <Pixel name={st.icon} />
                  </span>
                 {st.label}
                </span>
                <span className="slip-what">
                  <span className="slip-market">
                    {s.market} #{s.callId}
                  </span>
                  <span className="slip-seller">{s.sellerEns ?? s.seller}</span>
                </span>
                <span className="slip-amt" title={st.hint}>
                  {amount(s)}
                </span>
                <Ago iso={s.settledAt} />
                <span className="slip-link">
                  {live ? (
                    <>
                      {s.links.settle && <Ext href={s.links.settle}>{c.view}</Ext>}
                      {s.links.ens && <Ext href={s.links.ens}>{c.ens}</Ext>}
                    </>
                  ) : (
                    <span className="quiet">{c.noTx}</span>
                  )}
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
