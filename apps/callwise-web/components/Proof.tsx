// "Proof it's enforced": real reverted transactions, not simulations. Three contract rejections on
// Hedera (from packages/callwise-contracts/SMOKE.md) and two ENS per-key refusals on Sepolia (packages/callwise-ens/GATE.md).
import { content } from "@/lib/content";
import { Ext } from "./bits";
import { Deco } from "./Deco";
import { Pixel } from "./Pixel";

const c = content.proof;

type Row = { error: string; what: string; href: string };

function Tile({ r, stamp, link }: { r: Row; stamp: string; link: string }) {
  return (
    <li className="nope">
      <span className="nope-stamp">{stamp}</span>
      <code className="nope-err">{r.error}</code>
      <span className="nope-what">{r.what}</span>
      <Ext href={r.href} className="nope-link">
        {link}
      </Ext>
    </li>
  );
}

export function Proof() {
  return (
    <section className="proof" id="proof" aria-labelledby="proof-title">
      <div className="title-row">
        <h2 id="proof-title" className="section-title">
          {c.title}
        </h2>
        <Deco kind="star" id="proof" />
      </div>
      <div className="proof-grid">
        <div className="proof-group">
          <h3 className="proof-h">
            <span className="proof-h-icon" aria-hidden="true">
              <Pixel name="lock" />
            </span>
            {c.contract}
            <Ext href={c.contractHref} className="proof-h-link">
              {c.contractLink}
            </Ext>
          </h3>
          <ul className="nopes">
            {c.reverts.map((r) => (
              <Tile key={r.error} r={r} stamp={c.reverted} link="HashScan" />
            ))}
          </ul>
        </div>
        <div className="proof-group">
          <h3 className="proof-h">
            <span className="proof-h-icon" aria-hidden="true">
              <Pixel name="badge" />
            </span>
            {c.ens}
          </h3>
          <ul className="nopes">
            {c.gate.map((r) => (
              <Tile key={r.error} r={r} stamp={c.refused} link="Etherscan" />
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
