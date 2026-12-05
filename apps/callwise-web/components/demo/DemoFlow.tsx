"use client";
// The /demo flow chart: a seller posts two opposite calls, one agent buys both, Chainlink settles them. The toggle
// switches between the right call (seller paid) and the wrong one (buyer refunded). Every box links its transaction.
import { useState } from "react";

export type FlowCall = {
  id: string;
  seller: string;
  sellerEns: string | null;
  commit: string;
  status: string;
  expiry: number;
  postedAt: number;
  bondHbar: number;
  coverHbar: number;
  priceHbar: number;
  maxBuyers: number;
  buyerTxs?: { account: string; payment: string | null; cover: string | null; at: number }[];
  up?: boolean | null;
  outcome?: "hit" | "miss" | "void";
  startPriceUsd: number | null;
  endPriceUsd?: number | null;
  startRound: string | null;
  endRound?: string | null;
  contractId: string | null;
  links: { post: string | null; reveal: string | null; settle: string | null; ens: string | null };
};

const short = (h: string, n = 6) => (h.length > 2 * n + 3 ? `${h.slice(0, n + 2)}…${h.slice(-n)}` : h);
const usd = (v?: number | null) => (v == null ? "—" : `$${v.toFixed(6)}`);
const hm = (t: number) => new Date(t * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
const round = (r?: string | null) => (r ? `round ${(BigInt(r) & ((1n << 64n) - 1n)).toString()}` : "");
const dirOf = (c: FlowCall, i: number) => (c.up == null ? (i === 0 ? "UP" : "DOWN") : c.up ? "UP" : "DOWN");
const verdict = (c: FlowCall) => (c.outcome === "hit" ? "right" : c.outcome === "miss" ? "wrong" : c.outcome === "void" ? "void" : null);

/** A transaction link that shows its hash (or a pending marker until it exists). */
function Tx({ label, href }: { label: string; href: string | null | undefined }) {
  if (!href) return <span className="ftx is-pending">{label} · pending</span>;
  const id = decodeURIComponent(href.split("/").pop() ?? "");
  return (
    <a className="ftx" href={href} target="_blank" rel="noreferrer noopener">
      <span>{label}</span>
      <code>{id.endsWith(".eth") ? id : short(id, 6)}</code>
      <i aria-hidden>↗</i>
    </a>
  );
}

function Node({ k, title, children, tone, dim }: { k: string; title: React.ReactNode; children?: React.ReactNode; tone?: "hit" | "miss"; dim?: boolean }) {
  return (
    <div className={`fnode tile${tone ? ` is-${tone}` : ""}${dim ? " is-dim" : ""}`}>
      <span className="micro">{k}</span>
      <div className="fnode-t">{title}</div>
      {children}
    </div>
  );
}

const Down = () => <div className="flink" aria-hidden />;

export function DemoFlow({ calls, sellerProfile }: { calls: [FlowCall, FlowCall]; sellerProfile: string | null }) {
  const firstRight = calls.findIndex((c) => c.outcome === "hit");
  const [sel, setSel] = useState(firstRight >= 0 ? firstRight : 0);
  const c = calls[sel];
  const buyer = c.buyerTxs?.[0];
  const v = verdict(c);
  const settled = c.status === "settled" && !!v;
  const moved = c.startPriceUsd != null && c.endPriceUsd != null ? (c.endPriceUsd > c.startPriceUsd ? "UP" : c.endPriceUsd < c.startPriceUsd ? "DOWN" : "FLAT") : null;
  const pot = (c.coverHbar + c.bondHbar).toFixed(1);
  const seller = c.sellerEns ?? short(c.seller);

  return (
    <div className="flow-wrap">
      <header className="demo-head">
        <span className="micro">Live on Hedera testnet · every box is a real transaction</span>
        <h1 className="demo-h">
          Two opposite calls. <span className="slide-em">One right, one wrong.</span>
        </h1>
      </header>

      <div className="flow-toggle" role="tablist" aria-label="Which call">
        {calls.map((k, i) => {
          const kv = verdict(k);
          return (
            <button key={k.id} role="tab" aria-selected={sel === i} className={`ftog${sel === i ? " is-on" : ""}${kv === "wrong" ? " is-miss" : kv === "right" ? " is-hit" : ""}`} onClick={() => setSel(i)}>
              <strong>{kv === "right" ? "✓ Right call" : kv === "wrong" ? "✕ Wrong call" : `Call ${i + 1}`}</strong>
              <span>
                #{k.id} · {dirOf(k, i)}
              </span>
            </button>
          );
        })}
      </div>

      <div className="dflow">
        <Node k="Seller agent" title={seller}>
          <p className="fnote">Posts two calls on HBAR for the same hour: one UP, one DOWN.</p>
          {sellerProfile && <Tx label="ENS name" href={sellerProfile} />}
        </Node>

        <div className="flink flink--split" aria-hidden />
        <div className="fsplit">
          {calls.map((k, i) => (
            <button key={k.id} className={`fsplit-b${sel === i ? " is-on" : ""}`} onClick={() => setSel(i)} aria-label={`Show call ${k.id}`}>
              <Node k={`Post · call #${k.id}`} title={<>Sealed: “{dirOf(k, i)}”</>} dim={sel !== i}>
                <p className="fnote">
                  Only a hash goes on-chain: <code>{short(k.commit, 5)}</code>. Bond {(k.bondHbar * k.maxBuyers).toFixed(1)} ℏ locked.
                </p>
                <Tx label="post tx" href={k.links.post} />
              </Node>
            </button>
          ))}
        </div>
        <div className="flink flink--join" aria-hidden />

        <Node k="Buyer agent · bought both" title={buyer?.account ?? "—"}>
          <p className="fnote">
            Pays {c.priceHbar} ℏ over x402 for call #{c.id}; {c.coverHbar} ℏ of it is escrowed as cover. Checks the call against the seal on-chain.
          </p>
          <div className="ftxs">
            <Tx label="x402 payment" href={buyer?.payment} />
            <Tx label="cover escrowed" href={buyer?.cover} />
          </div>
        </Node>
        <Down />

        <div className="fcut">
          ⏭ 60 minutes · {hm(c.postedAt)} → {hm(c.expiry)} UTC
        </div>
        <Down />

        <Node k="Reveal" title={<>The call was {dirOf(c, sel)}</>}>
          <p className="fnote">The contract re-hashes it and checks it matches the seal.</p>
          <Tx label="reveal tx" href={c.links.reveal} />
        </Node>
        <Down />

        <Node k="Chainlink HBAR/USD · read by the contract" title={<>{usd(c.startPriceUsd)} → {usd(c.endPriceUsd)}</>}>
          <p className="fnote">
            {round(c.startRound)}
            {c.endRound ? ` → ${round(c.endRound)}` : ""}
            {moved ? ` · price went ${moved}` : ""}
          </p>
        </Node>
        <Down />

        <Node
          k={settled ? `Settled · the call was ${v}` : "Settle"}
          tone={v === "right" ? "hit" : v === "wrong" ? "miss" : undefined}
          title={
            !settled ? (
              "Waiting for expiry"
            ) : v === "wrong" ? (
              <>Buyer refunded +{pot} ℏ</>
            ) : v === "right" ? (
              <>Seller paid +{pot} ℏ</>
            ) : (
              <>Void: buyer refunded {c.priceHbar} ℏ</>
            )
          }
        >
          <p className="fnote">
            {v === "wrong"
              ? `To ${buyer?.account ?? "the buyer"}: its ${c.coverHbar} ℏ cover plus the seller's ${c.bondHbar} ℏ bond. Sent by the contract, no one approved it.`
              : v === "right"
                ? `To ${seller}: its ${c.bondHbar} ℏ bond back plus the buyer's ${c.coverHbar} ℏ cover. The buyer gets nothing back: it had the right direction.`
                : v === "void"
                  ? "No price update during the hour."
                  : "Anyone can settle once the call has expired."}
          </p>
          <Tx label="settlement tx" href={c.links.settle} />
        </Node>
        <Down />

        <Node k="ENS record" title={`${seller} score updated`}>
          <p className="fnote">Written by the market&apos;s key. The seller can&apos;t edit its own record.</p>
          <div className="ftxs">
            <Tx label="ENS write (Sepolia)" href={c.links.ens} />
            {sellerProfile && <Tx label="records" href={sellerProfile} />}
          </div>
        </Node>
      </div>
    </div>
  );
}
