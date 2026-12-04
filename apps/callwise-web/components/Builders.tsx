"use client";
// "Start here": one install line, then four short tracks (buy, sell, wire up an agent, verify), each a few numbered
// steps with one plain sentence and one command. Copy buttons, no walls of text.
import { useState } from "react";
import { content } from "@/lib/content";
import { Deco } from "./Deco";

const c = content.builders;
type Tab = (typeof c.tabs)[number];

function Copy({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="copy"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1400);
        });
      }}
      aria-label="Copy command"
    >
      {done ? "copied" : "copy"}
    </button>
  );
}

export function Cmd({ text }: { text: string }) {
  return (
    <div className="cmd">
      <pre tabIndex={0}>
        <code>
          {text.split("\n").map((l, i) => (
            <span key={i}>
              <span className="code-c" aria-hidden="true">
                ${" "}
              </span>
              {l}
              {"\n"}
            </span>
          ))}
        </code>
      </pre>
      <Copy text={text} />
    </div>
  );
}

export function Builders() {
  const [id, setId] = useState<Tab["id"]>("buy");
  const tab = c.tabs.find((t) => t.id === id) ?? c.tabs[0];
  return (
    <section className="builders start" id="builders" aria-labelledby="builders-title">
      <div className="start-head">
        <div className="title-row">
          <h2 id="builders-title" className="section-title">
            {c.title}
          </h2>
          <Deco kind="atom" />
        </div>
        <p className="builders-sub">{c.sub}</p>
      </div>

      <div className="start-install">
        <span className="micro">00 · get the kit</span>
        <Cmd text={c.install} />
      </div>

      <div className="tabs" role="tablist" aria-label="What do you want to do?">
        {c.tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={t.id === id}
            aria-controls={`panel-${t.id}`}
            className={`pill tab${t.id === id ? " tab--on" : ""}`}
            onClick={() => setId(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="tab-panel" role="tabpanel" id={`panel-${tab.id}`} aria-labelledby={`tab-${tab.id}`}>
        <ol className="steps">
          {tab.steps.map((s, i) => (
            <li key={s.t} className="step tile">
              <span className="step-n">{String(i + 1).padStart(2, "0")}</span>
              <h3>{s.t}</h3>
              <p>{s.d}</p>
              {"cmd" in s && s.cmd && <Cmd text={s.cmd} />}
            </li>
          ))}
        </ol>
        {"json" in tab && tab.json && (
          <figure className="win win--code win--mcp start-json">
            <div className="win-bar">
              <h3>mcp.json</h3>
              <Copy text={tab.json} />
            </div>
            <pre className="code" tabIndex={0}>
              <code>{tab.json}</code>
            </pre>
            <figcaption className="code-note">{tab.tools}</figcaption>
          </figure>
        )}
      </div>

      <p className="builders-more">
        <a href={c.readmeHref} target="_blank" rel="noreferrer noopener">
          {c.readme} ↗
        </a>
      </p>
    </section>
  );
}
