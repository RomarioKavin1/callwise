// /how: the explainer. Five sections, one diagram each, very little prose.
import type { Metadata } from "next";
import Link from "next/link";
import { Deco } from "@/components/Deco";
import { Footer } from "@/components/Footer";
import { EnsTree } from "@/components/flows/EnsTree";
import { MoneyFlow } from "@/components/flows/MoneyFlow";
import { PlugIn } from "@/components/flows/PlugIn";
import { StepStrip } from "@/components/flows/StepStrip";
import { Timeline } from "@/components/flows/Timeline";
import { TrustMap } from "@/components/flows/TrustMap";
import { TopBar } from "@/components/TopBar";
import { content } from "@/lib/content";
import { ENS_ROOT } from "@/lib/ens";
import { ROOT_FALLBACK, definition, how } from "@/lib/explain";

export const metadata: Metadata = { title: how.meta.title, description: how.meta.description };

const root = ENS_ROOT || ROOT_FALLBACK;
const [life, money, trust, discovery, plug] = how.sections;

function Head({ s, title, line }: { s: (typeof how.sections)[number]; title: string; line: string }) {
  return (
    <div className="xp-sec-head">
      <span className="step-n">{s.n}</span>
      <h2 id={`${s.id}-title`} className="section-title">
        {title}
      </h2>
      <p className="xp-line">{line}</p>
    </div>
  );
}

export default function How() {
  return (
    <>
      <a href="#life" className="skip">
        Skip to the first diagram
      </a>
      <TopBar root={root} page="how" />
      <main id="top" className="xp">
        <header className="xp-head">
          <div className="title-row">
            <span className="micro">{how.kicker}</span>
            <Deco kind="sparkle-twin" motion="twinkle" />
          </div>
          <h1 className="section-title xp-title">{how.title}</h1>
          <p className="xp-def">{definition}</p>
          <StepStrip label={content.hero.stripLabel} />
          <nav className="xp-jump" aria-label="On this page">
            {how.sections.map((s) => (
              <a key={s.id} href={`#${s.id}`} className="pill">
                <span>{s.n}</span>
                {s.label}
              </a>
            ))}
            <Link href="/pitch" className="pill xp-jump-pitch">
              {content.hero.pitch} →
            </Link>
          </nav>
        </header>

        <section className="xp-sec" id={life.id} aria-labelledby={`${life.id}-title`}>
          <Head s={life} title={how.life.title} line={how.life.line} />
          <Timeline />
        </section>

        <section className="xp-sec" id={money.id} aria-labelledby={`${money.id}-title`}>
          <Head s={money} title={how.money.title} line={how.money.line} />
          <MoneyFlow />
        </section>

        <section className="xp-sec" id={trust.id} aria-labelledby={`${trust.id}-title`}>
          <Head s={trust} title={how.trust.title} line={how.trust.line} />
          <TrustMap />
        </section>

        <section className="xp-sec" id={discovery.id} aria-labelledby={`${discovery.id}-title`}>
          <Head s={discovery} title={how.discovery.title} line={how.discovery.line} />
          <EnsTree root={root} />
        </section>

        <section className="xp-sec" id={plug.id} aria-labelledby={`${plug.id}-title`}>
          <Head s={plug} title={how.plug.title} line={how.plug.line} />
          <PlugIn />
        </section>
      </main>
      <Footer />
    </>
  );
}
