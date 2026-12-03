// "Resolved from ENS": the raw text records of each seller, read server-side from Sepolia through the
// ENSv2 Universal Resolver (cached 60 s), next to the same record recomputed from the contract on Hedera.
import { ensProfile } from "@/lib/config";
import { content } from "@/lib/content";
import { SHOWN_KEYS, type EnsRead, type EnsSeller } from "@/lib/ens";
import { Ext } from "./bits";
import { Deco } from "./Deco";
import { Pixel } from "./Pixel";
import { Ago } from "./time";

const c = content.ens;

function Badge({ s }: { s: EnsSeller["check"]["status"] }) {
  if (s === "verified")
    return (
      <span className="vbadge vbadge--ok">
        <span className="vbadge-icon" aria-hidden="true">
          <Pixel name="check" />
        </span>
        {c.verified}
      </span>
    );
  return <span className={`vbadge ${s === "mismatch" ? "vbadge--bad" : "vbadge--unknown"}`}>{s === "mismatch" ? c.mismatch : c.unknown}</span>;
}

function SellerRecords({ s }: { s: EnsSeller }) {
  const k = s.check;
  return (
    <li className="win ens-win">
      <div className="win-bar">
        <h3 className="ens-name">
          <Ext href={ensProfile(s.name)}>{s.name}</Ext>
        </h3>
        <Badge s={k.status} />
      </div>
      <dl className="ens-recs">
        {SHOWN_KEYS.map((key) => (
          <div key={key} className="ens-rec">
            <dt>{key}</dt>
            <dd className={s.records[key] ? undefined : "quiet"}>{s.records[key] || c.unset}</dd>
          </div>
        ))}
      </dl>
      {k.wilson !== null && (
        <p className="ens-chain">
          <span className="ens-chain-label">{c.chain}</span>
          <code>
            sellerStats → {k.hits}/{k.misses}/{k.voids} → wilson {k.wilson.toFixed(4)}
          </code>
        </p>
      )}
    </li>
  );
}

export function EnsPanel({ ens }: { ens: EnsRead }) {
  return (
    <section className="ens" id="ens" aria-labelledby="ens-title">
      <div className="title-row">
        <h2 id="ens-title" className="section-title">
          {c.title}
        </h2>
        <Deco kind="sparkles" id="ens" />
        <span className="ens-root">
          <Ext href={ensProfile(ens.root)}>{ens.root || "—"}</Ext>
        </span>
      </div>
      <p className="ens-sub">
        {c.sub} <span className="quiet">
          {c.readAt} <Ago iso={new Date(ens.readAt).toISOString()} />
        </span>
      </p>
      {"error" in ens ? (
        <p className="empty empty--paper">{c.error}</p>
      ) : (
        <ul className="ens-grid">
          {ens.sellers.map((s) => (
            <SellerRecords key={s.name} s={s} />
          ))}
        </ul>
      )}
    </section>
  );
}
