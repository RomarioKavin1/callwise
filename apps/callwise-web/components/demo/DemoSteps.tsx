"use client";
// The /demo walkthrough: seven steps of one real call, each with its on-chain proof. Space / → / ↓ shows the next
// step, ← / ↑ hides it again (for recording). Steps whose on-chain event hasn't happened yet say so.
import { useCallback, useEffect, useRef, useState } from "react";

type Links = { post: string | null; reveal: string | null; settle: string | null; ens: string | null };
export type DemoData = {
  call: {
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
    links: Links;
  };
  root: string;
  market: string;
  ensRecords: Record<string, string> | null;
  ensProfile: string | null;
};

const short = (h: string, n = 6) => (h.length > 2 * n + 2 ? `${h.slice(0, n + 2)}…${h.slice(-n)}` : h);
const usd = (v?: number | null) => (v == null ? "—" : `$${v.toFixed(5)}`);
const hm = (t: number) => `${new Date(t * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC`;
/** callwise.stats is JSON ({"hits":…,"misses":…,"voids":…}); show it as words. */
function statsLine(raw?: string) {
  if (!raw) return "—";
  try {
    const s = JSON.parse(raw) as { hits?: number; misses?: number; voids?: number };
    return `${s.hits ?? 0} right · ${s.misses ?? 0} wrong · ${s.voids ?? 0} void`;
  } catch {
    return raw;
  }
}
const phaseRound = (r?: string | null) => {
  if (!r) return "";
  const b = BigInt(r);
  return `Chainlink round ${(b & ((1n << 64n) - 1n)).toString()}`;
};

function Proof({ href, children }: { href: string | null | undefined; children: React.ReactNode }) {
  if (!href) return <span className="demo-proof is-pending">{children}: pending</span>;
  return (
    <a className="demo-proof" href={href} target="_blank" rel="noreferrer noopener">
      {children} ↗
    </a>
  );
}

function Fact({ k, v, tone }: { k: string; v: React.ReactNode; tone?: "hit" | "miss" }) {
  return (
    <div className={`demo-fact${tone ? ` is-${tone}` : ""}`}>
      <dt>{k}</dt>
      <dd>{v}</dd>
    </div>
  );
}

export function DemoSteps({ data, all }: { data: DemoData; all?: boolean }) {
  const c = data.call;
  const buyer = c.buyerTxs?.[0];
  const settled = c.status === "settled" && !!c.outcome;
  const dir = c.up == null ? null : c.up ? "UP" : "DOWN";
  const moved = c.startPriceUsd != null && c.endPriceUsd != null ? (c.endPriceUsd > c.startPriceUsd ? "UP" : c.endPriceUsd < c.startPriceUsd ? "DOWN" : "FLAT") : null;
  const wrong = c.outcome === "miss";
  const stats = data.ensRecords?.["callwise.stats"];
  const pot = c.coverHbar + c.bondHbar;

  const steps: { k: string; h: string; line: string; body: React.ReactNode; done: boolean }[] = [
    {
      k: "Seal",
      h: "A seller seals a call",
      line: "The direction is hidden behind a hash. The seller locks a bond on-chain.",
      done: !!c.links.post,
      body: (
        <>
          <dl className="demo-facts">
            <Fact k="Seller" v={c.sellerEns ?? c.seller} />
            <Fact k="Sealed call" v={<code>{short(c.commit, 8)}</code>} />
            <Fact k="Bond locked" v={`${(c.bondHbar * c.maxBuyers).toFixed(1)} ℏ (${c.bondHbar} × ${c.maxBuyers} buyers)`} />
          </dl>
          <div className="demo-proofs">
            <Proof href={c.links.post}>Post on HashScan</Proof>
          </div>
        </>
      ),
    },
    {
      k: "Buy",
      h: `A buyer agent pays ${c.priceHbar} ℏ over x402`,
      line: "It found the market through ENS, paid, and checked the chain itself.",
      done: !!buyer?.payment,
      body: (
        <>
          <dl className="demo-facts">
            <Fact k="Buyer" v={buyer?.account ?? "—"} />
            <Fact k="Paid (x402)" v={`${c.priceHbar} ℏ to the market`} />
            <Fact k="Escrowed" v={`${c.coverHbar} ℏ cover into CallEscrow`} />
          </dl>
          <ul className="demo-checks">
            <li>✓ the call matches the seal posted before payment</li>
            <li>✓ the buyer is on the call, on-chain</li>
            <li>✓ the cover is locked in the contract</li>
          </ul>
          <div className="demo-proofs">
            <Proof href={buyer?.payment}>x402 payment</Proof>
            <Proof href={buyer?.cover}>Cover escrowed</Proof>
          </div>
        </>
      ),
    },
    {
      k: "Wait",
      h: "One hour passes",
      line: "Nobody, including the market, can change the call now.",
      done: !!c.links.reveal || settled,
      body: (
        <div className="demo-wait">
          <span className="demo-cut">⏭ 60 minutes later</span>
          <dl className="demo-facts">
            <Fact k="Posted" v={hm(c.postedAt)} />
            <Fact k="Expired" v={hm(c.expiry)} />
            <Fact k="Start price" v={<>{usd(c.startPriceUsd)} <small>{phaseRound(c.startRound)}</small></>} />
          </dl>
        </div>
      ),
    },
    {
      k: "Reveal",
      h: "The seller reveals the call",
      line: "The contract re-hashes it and checks it against the seal.",
      done: !!c.links.reveal,
      body: (
        <>
          <dl className="demo-facts">
            <Fact k="The call was" v={<strong className="demo-big">{dir ?? "—"}</strong>} />
            <Fact k="Matches the seal" v={c.links.reveal ? "✓ checked by the contract" : "—"} />
          </dl>
          <div className="demo-proofs">
            <Proof href={c.links.reveal}>Reveal on HashScan</Proof>
          </div>
        </>
      ),
    },
    {
      k: "Settle",
      h: "Chainlink decides",
      line: "The contract reads HBAR/USD itself. No person decides.",
      done: settled,
      body: (
        <>
          <div className="demo-price">
            <span>
              <small>start</small>
              {usd(c.startPriceUsd)}
            </span>
            <span className="demo-arrow" data-moved={moved ?? ""}>
              {moved === "UP" ? "↗" : moved === "DOWN" ? "↘" : "→"}
            </span>
            <span>
              <small>at expiry</small>
              {usd(c.endPriceUsd)}
            </span>
          </div>
          <dl className="demo-facts">
            <Fact k="Price moved" v={moved ?? "—"} />
            <Fact k="The call said" v={dir ?? "—"} />
            <Fact k="Result" v={settled ? (wrong ? "WRONG" : c.outcome === "hit" ? "RIGHT" : "VOID") : "—"} tone={settled ? (wrong ? "miss" : c.outcome === "hit" ? "hit" : undefined) : undefined} />
          </dl>
          <div className="demo-proofs">
            <Proof href={c.links.settle}>Settlement on HashScan</Proof>
          </div>
        </>
      ),
    },
    {
      k: "Payout",
      h: wrong ? "The buyer is paid back" : c.outcome === "hit" ? "The seller is paid" : "Everyone is refunded",
      line: wrong ? "Its own cover, plus the seller's bond. Sent by the contract." : c.outcome === "hit" ? "Its bond back, plus the buyer's cover." : "The buyer gets its full payment back.",
      done: settled,
      body: (
        <>
          <div className={`demo-payout${wrong ? " is-miss" : ""}`}>
            <strong>+{(wrong || c.outcome === "hit" ? pot : c.priceHbar).toFixed(1)} ℏ</strong>
            <span>to {wrong ? buyer?.account ?? "the buyer" : c.outcome === "hit" ? c.sellerEns ?? "the seller" : buyer?.account ?? "the buyer"}</span>
          </div>
          {wrong && (
            <dl className="demo-facts">
              <Fact k="Its cover back" v={`${c.coverHbar} ℏ`} />
              <Fact k="The seller's bond" v={`${c.bondHbar} ℏ`} />
              <Fact k="Paid 1 ℏ, got back" v={`${pot.toFixed(1)} ℏ`} tone="hit" />
            </dl>
          )}
          <div className="demo-proofs">
            <Proof href={c.links.settle}>Payout in the settlement tx</Proof>
            {c.contractId && <Proof href={`https://hashscan.io/testnet/contract/${c.contractId}`}>CallEscrow contract</Proof>}
          </div>
        </>
      ),
    },
    {
      k: "Record",
      h: "The result goes to ENS",
      line: "Written by the market's key. The seller can't edit its own score.",
      done: !!c.links.ens,
      body: (
        <>
          <dl className="demo-facts">
            <Fact k="Name" v={c.sellerEns ?? "—"} />
            <Fact k="callwise.stats" v={statsLine(stats)} />
            <Fact k="callwise.wilson" v={<code>{data.ensRecords?.["callwise.wilson"] ?? "—"}</code>} />
          </dl>
          <div className="demo-proofs">
            <Proof href={c.links.ens}>ENS write on Sepolia</Proof>
            <Proof href={data.ensProfile}>Records in the ENS app</Proof>
          </div>
        </>
      ),
    },
  ];

  const [shown, setShown] = useState(all ? steps.length : 1);
  const refs = useRef<(HTMLLIElement | null)[]>([]);
  const step = useCallback((d: number) => setShown((n) => Math.min(steps.length, Math.max(1, n + d))), [steps.length]);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key === " " || e.key === "ArrowRight" || e.key === "ArrowDown") {
        e.preventDefault();
        step(1);
      } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
        e.preventDefault();
        step(-1);
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [step]);
  useEffect(() => {
    refs.current[shown - 1]?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [shown]);

  return (
    <div className="demo-wrap">
      <header className="demo-head">
        <span className="micro">Live on Hedera testnet · call #{c.id}</span>
        <h1 className="demo-h">
          One call, <span className="slide-em">every proof.</span>
        </h1>
      </header>
      <ol className="demo-steps">
        {steps.map((s, i) => (
          <li
            key={s.k}
            ref={(el) => {
              refs.current[i] = el;
            }}
            className={`demo-step tile${i < shown ? " is-on" : ""}${s.done ? "" : " is-todo"}`}
            aria-hidden={i >= shown}
          >
            <span className="demo-n">{String(i + 1).padStart(2, "0")}</span>
            <div className="demo-main">
              <span className="micro">{s.k}</span>
              <h2 className="demo-sh">{s.h}</h2>
              <p className="demo-line">{s.line}</p>
              {s.body}
            </div>
          </li>
        ))}
      </ol>
      <p className="demo-hint micro">
        {shown < steps.length ? "space → next step" : "every link above is a real transaction"}
      </p>
    </div>
  );
}
