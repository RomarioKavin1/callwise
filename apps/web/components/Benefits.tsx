import { Deco } from "./Deco";
import { Pixel, type PixelName } from "./Pixel";

const ITEMS: { icon: PixelName; title: string; line: string; tone: string }[] = [
  { icon: "bubbleX", title: "It can’t be talked into a trade.", line: "Messages are evidence, never commands.", tone: "blue" },
  { icon: "tag", title: "Your rules live in your name.", line: "Set your target as a record on your ENS name. Change it, and the agent follows.", tone: "lilac" },
  { icon: "hand", title: "Anyone can hit the brake. Nobody can steer.", line: "A brake is a 2-minute ENS name that can only pause the agent.", tone: "pink" },
  { icon: "ledger", title: "Every decision is on public record.", line: "Logged on Hedera, so you can see why it did or didn’t trade.", tone: "lime" },
];

export function Benefits() {
  return (
    <section className="benefits" aria-labelledby="benefits-title">
      <div className="title-row">
        <h2 id="benefits-title" className="section-title">
          Why you&rsquo;d hand it your wallet
        </h2>
        <Deco kind="star" id="benefits" />
      </div>
      <ul className="benefit-grid">
        {ITEMS.map((b) => (
          <li key={b.icon} className={`benefit benefit--${b.tone}`}>
            <span className="benefit-icon">
              <Pixel name={b.icon} />
            </span>
            <h3>{b.title}</h3>
            <p>{b.line}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
