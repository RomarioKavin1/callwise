// /pitch: twelve slides, a headline and a visual each. Live numbers come from the market API the same way the
// home page reads them (labelled demo data if the API is down).
import type { Metadata } from "next";
import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import { Ext, SourceTag } from "@/components/bits";
import { Cmd } from "@/components/Builders";
import { Deco } from "@/components/Deco";
import { FlowLink, StepStrip } from "@/components/flows/StepStrip";
import { Pixel } from "@/components/Pixel";
import { Deck } from "@/components/pitch/Deck";
import { Earn } from "@/components/pitch/Earn";
import { EnsTree } from "@/components/flows/EnsTree";
import { TopBar } from "@/components/TopBar";
import { getBoard } from "@/lib/api";
import { GITHUB, ensProfile } from "@/lib/config";
import { content } from "@/lib/content";
import { ENS_ROOT } from "@/lib/ens";
import { ROOT_FALLBACK, definition, pitch as p } from "@/lib/explain";
import type { Stats } from "@/lib/types";

export const metadata: Metadata = { title: p.meta.title, description: p.meta.description };
export const revalidate = 60;

/** Fields the live /stats also returns, beyond the typed ones. */
type LiveStats = Stats & { callsSettled?: number; sellers?: number; byWhat?: Record<string, { count?: number }> };

const root = ENS_ROOT || ROOT_FALLBACK;
const total = p.slides.length;
const pad = (n: number) => String(n).padStart(2, "0");

function Slide({ n, h, first, className, children }: { n: number; h: ReactNode; first?: boolean; className?: string; children?: ReactNode }) {
  const H = first ? "h1" : "h2";
  return (
    <section className={`slide ${className ?? ""}`} aria-label={`Slide ${n} of ${total}: ${p.slides[n - 1]}`}>
      <div className="slide-in">
        <span className="micro slide-k">
          {pad(n)} · {p.slides[n - 1]}
        </span>
        <H className="slide-h">{h}</H>
        {children}
      </div>
    </section>
  );
}

// A seller's public feed: the wins are on show, the losses are gone.
const FEED = [1, 0, 1, 0, 0, 1, 0, 1, 0, 0];

export default async function Pitch() {
  const board = await getBoard();
  const s = board.stats.data as LiveStats;
  const settled = s.callsSettled ?? board.settlements.data.length;
  const buys = s.byWhat?.["revenue:x402"]?.count;
  const sellers = s.sellers ?? board.sellers.data.length;
  const stats: { v: number | string; k: string; tone?: string }[] = [
    { v: settled, k: p.live.stats.settled },
    ...(buys !== undefined ? [{ v: buys, k: p.live.stats.buys }] : []),
    { v: s.lines, k: p.live.stats.lines },
    { v: sellers, k: p.live.stats.sellers },
    { v: s.outsidePayers, k: p.live.stats.outside, tone: "zero" },
  ];

  return (
    <>
      <TopBar root={root} page="pitch" source={board.stats.source} over />
      <Deck labels={p.slides}>
        <Slide n={1} first className="slide--title" h={<>{p.title.h} <span className="slide-em">{p.title.em}</span></>}>
          <p className="slide-def">{definition}</p>
          <span className="micro slide-hint">{p.hint} ↓</span>
          <Deco kind="orbit" motion="float" className="slide-deco" />
        </Slide>

        <Slide n={2} h={p.problem.h}>
          <div className="duo">
            <figure className="tile duo-tile">
              <figcaption className="micro">{p.problem.a.h}</figcaption>
              <ul className="feed" aria-label="A seller's feed of ten calls: four wins shown, six losses hidden">
                {FEED.map((win, i) => (
                  <li key={i} className={win ? "is-win" : "is-gone"}>
                    {win ? "hit" : "miss"}
                  </li>
                ))}
              </ul>
              <p className="duo-cap">{p.problem.a.cap}</p>
            </figure>
            <figure className="tile duo-tile">
              <figcaption className="micro">{p.problem.b.h}</figcaption>
              <ol className="fx fx--money fx--row" aria-label="A final payment from buyer to seller">
                <li className="fx-node fx-node--party">
                  <strong className="fx-word">Buyer</strong>
                </li>
                <FlowLink amt="1 ℏ" via="x402" />
                <li className="fx-node fx-node--party">
                  <strong className="fx-word">Seller</strong>
                </li>
              </ol>
              <p className="duo-cap duo-cap--miss">
                <span className="chip chip--miss">no way back</span>
                {p.problem.b.cap}
              </p>
            </figure>
          </div>
        </Slide>

        <Slide n={3} h={p.insight.h}>
          <div className="fork">
            <div className="fx-node fork-src">
              <span className="fx-icon">
                <Pixel name="coin" />
              </span>
              <strong className="fx-word">{p.insight.paid}</strong>
              <span className="fx-hint">held until Chainlink settles</span>
            </div>
            <svg className="fork-lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <path d="M0 50 C55 50 45 24 100 24" />
              <path d="M0 50 C55 50 45 76 100 76" />
              <path className="fork-run" d="M0 50 C55 50 45 24 100 24" />
              <path className="fork-run" d="M0 50 C55 50 45 76 100 76" />
            </svg>
            <ul className="fork-outs">
              <li className="fx-node">
                <span className="chip chip--hit">{p.insight.right.k}</span>
                <strong className="fx-word">{p.insight.right.v}</strong>
              </li>
              <li className="fx-node">
                <span className="chip chip--miss">{p.insight.wrong.k}</span>
                <strong className="fx-word">{p.insight.wrong.v}</strong>
              </li>
            </ul>
          </div>
          <p className="slide-cap">{p.insight.cap}</p>
        </Slide>

        <Slide n={4} h={p.howH}>
          <StepStrip label={content.hero.stripLabel} />
          <p className="slide-cap">
            <Link href="/how" className="ext">
              {content.how.more} →
            </Link>
          </p>
        </Slide>

        <Slide n={5} h={p.fresh.h}>
          <table className="versus">
            <thead>
              <tr>
                <th scope="col">
                  <span className="sr-only">What</span>
                </th>
                <th scope="col">{p.fresh.cols[1]}</th>
                <th scope="col" className="versus-us">
                  {p.fresh.cols[2]}
                </th>
              </tr>
            </thead>
            <tbody>
              {p.fresh.rows.map((r) => (
                <tr key={r.k}>
                  <th scope="row">{r.k}</th>
                  <td data-col={p.fresh.cols[1]}>{r.them}</td>
                  <td data-col={p.fresh.cols[2]} className="versus-us">
                    <span className="versus-tick" aria-hidden="true">
                      <Pixel name="check" />
                    </span>
                    {r.us}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="slide-cap">{p.fresh.foot}</p>
        </Slide>

        <Slide n={6} h={p.ways.h}>
          <ol className="fx fx--ways" aria-label={p.ways.h}>
            {[p.ways.buy, p.ways.sell, p.ways.name].map((w, i) => (
              <Fragment key={w.k}>
              {i === 2 && <FlowLink />}
              <li className="fx-node">
                <span className="fx-top">
                  <span className="fx-n">{pad(i + 1)}</span>
                  <span className="chip chip--void">{w.tag}</span>
                </span>
                <strong className="fx-word">{w.k}</strong>
                <span className="fx-hint">{w.v}</span>
              </li>
              </Fragment>
            ))}
          </ol>
        </Slide>

        <Slide n={7} h={p.earn.h}>
          <Earn />
        </Slide>

        <Slide n={8} h={p.ens.h}>
          <div className="ens-slide">
            <EnsTree root={root} />
          <ul className="rails rails--ens">
            {p.ens.items.map((r) => (
              <li key={r.k} className="tile rail">
                <span className="fx-icon">
                  <Pixel name={r.icon} />
                </span>
                <strong className="fx-word">{r.k}</strong>
                <p>{r.v}</p>
              </li>
            ))}
          </ul>
          </div>
        </Slide>

        <Slide n={9} h={p.hedera.h}>
          <ul className="rails rails--hedera">
            {p.hedera.items.map((r) => (
              <li key={r.k} className="tile rail">
                <span className="fx-icon">
                  <Pixel name={r.icon} />
                </span>
                <strong className="fx-word">{r.k}</strong>
                <p>{r.v}</p>
              </li>
            ))}
          </ul>
        </Slide>

        <Slide n={10} h={p.live.h}>
          {board.stats.source === "demo" && (
            <div className="title-row slide-src">
              <SourceTag source="demo" />
            </div>
          )}
          <dl className="books-strip live-strip">
            {stats.map((x) => (
              <div key={x.k} className={`books-cell${x.tone ? ` live-${x.tone}` : ""}`}>
                <dd className="books-num">{x.v}</dd>
                <dt className="books-label">{x.k}</dt>
              </div>
            ))}
          </dl>
          <ul className="deck-links">
            {p.live.links.map((l) => (
              <li key={l.t}>
                <Ext href={l.href}>{l.t}</Ext>
              </li>
            ))}
          </ul>
        </Slide>

        <Slide n={11} h={p.agent.h}>
          <div className="agent agent--two">
            {(["buy", "sell"] as const).map((side) => (
              <ol key={side} className="plug-cmds agent-cmds">
                <li className="micro agent-side">{side === "buy" ? p.agent.buyLabel : p.agent.sellLabel}</li>
                {p.agent[side].map((x) => (
                  <li key={x.c}>
                    <span className="micro">{x.n}</span>
                    <Cmd text={x.c} />
                  </li>
                ))}
              </ol>
            ))}
          </div>
          <div className="agent-mcp">
            <span className="micro">{p.agent.mcpLabel}</span>
            <Cmd text={p.agent.mcp} />
          </div>
        </Slide>

        <Slide n={12} className="slide--ask" h={p.ask.h}>
          <a href={ensProfile(root)} target="_blank" rel="noreferrer noopener" className="ask-name">
            {root}
          </a>
          <div className="ask-ctas">
            <Link href="/#builders" className="btn btn--pill btn--text btn--solid">
              {p.ask.start} →
            </Link>
            <Link href="/how" className="btn btn--pill btn--text">
              {p.ask.how}
            </Link>
            <a href={GITHUB} target="_blank" rel="noreferrer noopener" className="btn btn--pill btn--text">
              {p.ask.github} ↗
            </a>
          </div>
          <Deco kind="globe" motion="spin" className="slide-deco" />
        </Slide>
      </Deck>
    </>
  );
}
