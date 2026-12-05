"use client";
// The /demo flow chart: a seller posts two opposite calls, one agent buys both, Chainlink settles them. Two lanes run
// side by side (call A, call B); the toggle lights one up. Every box links its real testnet transaction.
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
const usd = (v?: number | null) => (v == null ? "—" : `$${v.toFixed(7)}`);
const hm = (t: number) => new Date(t * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
const round = (r?: string | null) => (r ? (BigInt(r) & ((1n << 64n) - 1n)).toString() : "");
const dirOf = (c: FlowCall, i: number) => (c.up == null ? (i === 0 ? "UP" : "DOWN") : c.up ? "UP" : "DOWN");
const verdict = (c: FlowCall) => (c.outcome === "hit" ? "right" : c.outcome === "miss" ? "wrong" : c.outcome === "void" ? "void" : null);
const toneOf = (c: FlowCall) => (c.outcome === "hit" ? "hit" : c.outcome === "miss" ? "miss" : "none");

type IconName = "seller" | "seal" | "pay" | "reveal" | "oracle" | "hit" | "miss" | "wait" | "ens";
function Icon({ name }: { name: IconName }) {
  const p = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  const d: Record<IconName, React.ReactNode> = {
    seller: (
      <>
        <circle cx="12" cy="8" r="3.5" {...p} />
        <path d="M5 20c1.2-3.6 3.8-5.5 7-5.5s5.8 1.9 7 5.5" {...p} />
      </>
    ),
    seal: (
      <>
        <rect x="5" y="10.5" width="14" height="9.5" rx="2" {...p} />
        <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" {...p} />
      </>
    ),
    pay: (
      <>
        <ellipse cx="12" cy="7" rx="6.5" ry="2.6" {...p} />
        <path d="M5.5 7v5c0 1.4 2.9 2.6 6.5 2.6s6.5-1.2 6.5-2.6V7M5.5 12v5c0 1.4 2.9 2.6 6.5 2.6s6.5-1.2 6.5-2.6v-5" {...p} />
      </>
    ),
    reveal: (
      <>
        <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z" {...p} />
        <circle cx="12" cy="12" r="2.6" {...p} />
      </>
    ),
    oracle: <path d="M12 3 19.8 7.5v9L12 21l-7.8-4.5v-9Z M12 8.5l3 1.75v3.5L12 15.5l-3-1.75v-3.5Z" {...p} />,
    hit: <path d="m5 12.5 4.5 4.5L19 7.5" {...p} />,
    miss: <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" {...p} />,
    wait: (
      <>
        <circle cx="12" cy="12" r="8.5" {...p} />
        <path d="M12 7.5V12l3 2" {...p} />
      </>
    ),
    ens: <path d="M12 2.8 18 12l-6 9.2L6 12Z M6 12h12" {...p} />,
  };
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
      {d[name]}
    </svg>
  );
}

/** A receipt strip: label, hash, link out. Shows "pending" until the transaction exists. */
function Tx({ label, href }: { label: string; href: string | null | undefined }) {
  if (!href) return <span className="rx is-pending">{label} · pending</span>;
  const id = decodeURIComponent((href.split("/").pop() ?? "").split("?")[0]);
  return (
    <a className="rx" href={href} target="_blank" rel="noreferrer noopener" onClick={(e) => e.stopPropagation()}>
      <span className="rx-k">{label}</span>
      <code>{id.endsWith(".eth") ? id : short(id, 6)}</code>
      <span className="rx-go" aria-hidden>
        ↗
      </span>
    </a>
  );
}

function Box({ icon, k, children, tone, wide }: { icon: IconName; k: string; children: React.ReactNode; tone?: string; wide?: boolean }) {
  return (
    <div className={`box${tone ? ` box--${tone}` : ""}${wide ? " box--wide" : ""}`}>
      <span className="box-ic">
        <Icon name={icon} />
      </span>
      <div className="box-body">
        <span className="box-k">{k}</span>
        {children}
      </div>
    </div>
  );
}

/** One call's path, from its sealed post down to its ENS record. */
function Lane({ c, i, on, onPick, repUrl }: { c: FlowCall; i: number; on: boolean; onPick: () => void; repUrl: string | null }) {
  const buyer = c.buyerTxs?.[0];
  const v = verdict(c);
  const settled = c.status === "settled" && !!v;
  const moved = c.startPriceUsd != null && c.endPriceUsd != null ? (c.endPriceUsd > c.startPriceUsd ? "up" : c.endPriceUsd < c.startPriceUsd ? "down" : "flat") : null;
  const pot = (c.coverHbar + c.bondHbar).toFixed(1);
  const dir = dirOf(c, i);
  const seller = c.sellerEns ?? short(c.seller);
  const tone = toneOf(c);
  return (
    <div className={`lane lane--${tone}${on ? " is-on" : ""}`} onClick={onPick}>
      <div className="lane-tag">
        <span>Call #{c.id}</span>
        <strong className={`dir dir--${dir.toLowerCase()}`}>{dir === "UP" ? "▲ UP" : "▼ DOWN"}</strong>
      </div>

      <Box icon="seal" k="01 · Sealed on-chain">
        <p className="box-t">
          Only a hash: <code className="hash">{short(c.commit, 5)}</code>
        </p>
        <p className="box-s">Bond locked: {(c.bondHbar * c.maxBuyers).toFixed(1)} ℏ</p>
        <Tx label="post" href={c.links.post} />
      </Box>
      <i className="wire" />

      <Box icon="pay" k="02 · Bought over x402">
        <p className="box-t">
          <span className="amt">{c.priceHbar} ℏ</span> → market
        </p>
        <p className="box-s">
          {c.coverHbar} ℏ escrowed as cover · buyer {buyer?.account ?? "—"}
        </p>
        <Tx label="x402 pay" href={buyer?.payment} />
        <Tx label="cover" href={buyer?.cover} />
      </Box>
      <i className="wire wire--cut" />

      <Box icon="reveal" k="03 · Revealed after expiry">
        <p className="box-t">
          The call was <strong className={`dir dir--${dir.toLowerCase()}`}>{dir}</strong>
        </p>
        <p className="box-s">Contract re-hashes it: matches the seal ✓</p>
        <Tx label="reveal" href={c.links.reveal} />
      </Box>
      <i className="wire" />

      <Box icon="oracle" k="04 · Chainlink HBAR/USD">
        <div className="px">
          <span>
            <small>start · r{round(c.startRound) || "—"}</small>
            {usd(c.startPriceUsd)}
          </span>
          <b className={`px-arrow px-arrow--${moved ?? "none"}`}>{moved === "up" ? "↗" : moved === "down" ? "↘" : "→"}</b>
          <span>
            <small>end · r{round(c.endRound) || "—"}</small>
            {usd(c.endPriceUsd)}
          </span>
        </div>
        <p className="box-s">{moved ? `Price went ${moved.toUpperCase()}. Read by the contract, no person decides.` : "Read by the contract at settlement."}</p>
      </Box>
      <i className="wire wire--out" />

      <Box icon={v === "wrong" ? "miss" : "hit"} k={settled ? `05 · Call was ${v}` : "05 · Settle"} tone={tone}>
        {settled ? (
          <>
            <p className="payout">+{v === "void" ? c.priceHbar : pot} ℏ</p>
            <p className="box-t">{v === "wrong" ? <>Refunded to the buyer</> : v === "right" ? <>Paid to the seller</> : <>Refunded (void)</>}</p>
            <p className="box-s">
              {v === "wrong"
                ? `${c.coverHbar} cover + ${c.bondHbar} seller bond → ${buyer?.account ?? "buyer"}`
                : v === "right"
                  ? `${c.bondHbar} bond + ${c.coverHbar} cover → ${seller}. Buyer gets nothing back.`
                  : "No price update during the hour."}
            </p>
          </>
        ) : (
          <p className="box-t">Waiting for expiry</p>
        )}
        <Tx label="settle" href={c.links.settle} />
      </Box>
      <i className="wire" />

      <Box icon="ens" k="06 · Score written to ENS">
        <p className="box-s">By the market&apos;s key. The seller can&apos;t edit it.</p>
        <Tx label="ENS write" href={c.links.ens} />
        {repUrl && <Tx label="reputation" href={repUrl} />}
      </Box>
    </div>
  );
}

/** callwise.stats (JSON) and callwise.wilson from the seller's ENS records, as one line. */
function repLine(rep: Rep): string | null {
  if (!rep?.stats) return null;
  try {
    const s = JSON.parse(rep.stats) as { hits?: number; misses?: number; voids?: number };
    const w = rep.wilson ? ` · score ${Number(rep.wilson).toFixed(2)}` : "";
    return `${s.hits ?? 0} right · ${s.misses ?? 0} wrong · ${s.voids ?? 0} void${w}`;
  } catch {
    return null;
  }
}
type Rep = { stats: string | null; wilson: string | null } | null;

export function DemoFlow({ calls, repUrl, rep }: { calls: [FlowCall, FlowCall]; repUrl: string | null; rep: Rep }) {
  const firstRight = calls.findIndex((c) => c.outcome === "hit");
  const [sel, setSel] = useState(firstRight >= 0 ? firstRight : 0);
  const seller = calls[0].sellerEns ?? short(calls[0].seller);
  const buyer = calls[0].buyerTxs?.[0]?.account ?? "—";

  return (
    <div className="flow-wrap">
      <header className="demo-head">
        <span className="micro">Live on Hedera testnet · every box links a real transaction</span>
        <h1 className="demo-h">
          Two opposite calls. <span className="slide-em">One right, one wrong.</span>
        </h1>
      </header>

      <div className="flow-toggle" role="tablist" aria-label="Which call">
        {calls.map((k, i) => {
          const kv = verdict(k);
          return (
            <button key={k.id} role="tab" aria-selected={sel === i} className={`ftog ftog--${toneOf(k)}${sel === i ? " is-on" : ""}`} onClick={() => setSel(i)}>
              <span className="ftog-ic">
                <Icon name={kv === "wrong" ? "miss" : "hit"} />
              </span>
              <span>
                <strong>{kv === "right" ? "Right call" : kv === "wrong" ? "Wrong call" : `Call ${i + 1}`}</strong>
                <small>
                  #{k.id} · {dirOf(k, i)} · {kv === "right" ? "seller paid" : kv === "wrong" ? "buyer refunded" : "pending"}
                </small>
              </span>
            </button>
          );
        })}
      </div>

      <div className="chart">
        <div className="actors">
          <Box icon="seller" k="Seller agent" wide>
            <p className="box-t">{seller}</p>
            <p className="box-s">Posts both: one UP, one DOWN, same hour</p>
            {repLine(rep) && (
              <p className="rep">
                <span>Reputation on ENS</span> {repLine(rep)}
              </p>
            )}
            {repUrl && <Tx label="check reputation" href={repUrl} />}
          </Box>
          <Box icon="pay" k="Buyer agent" wide>
            <p className="box-t">{buyer}</p>
            <p className="box-s">Buys both calls over x402</p>
          </Box>
        </div>
        <div className="fork" aria-hidden>
          <i />
        </div>
        <div className="lanes" data-sel={sel}>
          {calls.map((c, i) => (
            <Lane key={c.id} c={c} i={i} on={sel === i} onPick={() => setSel(i)} repUrl={repUrl} />
          ))}
        </div>
        <p className="cut-note">
          <Icon name="wait" /> 60 minutes between steps 02 and 03 · {hm(calls[0].postedAt)} → {hm(calls[0].expiry)} UTC
        </p>
      </div>
    </div>
  );
}
