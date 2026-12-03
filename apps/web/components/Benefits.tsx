import { Deco } from "./Deco";
import { Pixel, type PixelName } from "./Pixel";

const ITEMS: { icon: PixelName; title: string; tone: string }[] = [
  { icon: "bubbleX", title: "It can’t be talked into a trade.", tone: "blue" },
  { icon: "tag", title: "Your rules live on your ENS name.", tone: "lilac" },
  { icon: "hand", title: "Anyone can hit the brake. Nobody can steer.", tone: "pink" },
  { icon: "ledger", title: "Every decision is on public record.", tone: "lime" },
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
          </li>
        ))}
      </ul>
    </section>
  );
}
