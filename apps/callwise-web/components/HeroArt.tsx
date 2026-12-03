// The hero composition: a chrome envelope holds a sealed call (its line is blurred, it can't be
// read yet) under an iridescent wax seal. A blue price line runs past it to the reveal; a chrome
// coin flips; the two outcomes land as stamps: PAID (lime) and REFUND (pink).
// Pure SVG + CSS motion; everything stops under prefers-reduced-motion.
import { PixelPath } from "./Pixel";

const star = (() => {
  const n = 12;
  const R = 62;
  const r = 18;
  const pt = (a: number, rad: number) => `${(Math.cos(a) * rad).toFixed(1)} ${(Math.sin(a) * rad).toFixed(1)}`;
  let lit = "";
  let shade = "";
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 - Math.PI / 2;
    const half = Math.PI / n;
    const len = i % 2 === 0 ? R : R * 0.6;
    lit += `M0 0L${pt(a - half, r)}L${pt(a, len)}Z`;
    shade += `M0 0L${pt(a, len)}L${pt(a + half, r)}Z`;
  }
  return { lit, shade };
})();

const sparkle = (s: number) => `M0 ${-s}Q0 0 ${s} 0Q0 0 0 ${s}Q0 0 ${-s} 0Q0 0 0 ${-s}Z`;

const PRICE = "M18 520 L92 470 L140 492 L206 404 L262 430 L330 330 L382 352 L446 250 L500 276 L566 176 L622 150";

export function HeroArt() {
  return (
    <div className="art" aria-hidden="true">
      <svg viewBox="0 0 640 620" className="art-svg">
        <defs>
          <linearGradient id="h-chrome" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#ffffff" />
            <stop offset=".2" stopColor="#e4e6ee" />
            <stop offset=".44" stopColor="#8a8fa4" />
            <stop offset=".52" stopColor="#2f3242" />
            <stop offset=".6" stopColor="#bfc4d4" />
            <stop offset=".8" stopColor="#f5f6fb" />
            <stop offset="1" stopColor="#9da3b8" />
          </linearGradient>
          <linearGradient id="h-chromeTilt" href="#h-chrome" gradientTransform="rotate(24 .5 .5)" />
          <linearGradient id="h-chromeSoft" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#ffffff" />
            <stop offset=".45" stopColor="#e3e5ee" />
            <stop offset=".6" stopColor="#b5bacb" />
            <stop offset="1" stopColor="#eef0f6" />
          </linearGradient>
          <linearGradient id="h-chromeDark" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#ffffff" />
            <stop offset=".45" stopColor="#b9bdcc" />
            <stop offset=".55" stopColor="#7d8298" />
            <stop offset="1" stopColor="#d9dce6" />
          </linearGradient>
          <linearGradient id="h-irid" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#ff8ad8" />
            <stop offset=".3" stopColor="#8fe3ff" />
            <stop offset=".55" stopColor="#c8ff3d" />
            <stop offset=".8" stopColor="#b79bff" />
            <stop offset="1" stopColor="#ff8ad8" />
          </linearGradient>
          <radialGradient id="h-soap" cx=".42" cy=".38" r=".62">
            <stop offset="0" stopColor="#ffffff" stopOpacity=".6" />
            <stop offset=".55" stopColor="#dfe6ff" stopOpacity=".3" />
            <stop offset=".86" stopColor="#b79bff" stopOpacity=".5" />
            <stop offset="1" stopColor="#8fe3ff" stopOpacity=".85" />
          </radialGradient>
          <linearGradient id="h-lime" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#f0ffc4" />
            <stop offset=".6" stopColor="#c8ff3d" />
            <stop offset="1" stopColor="#9fdb00" />
          </linearGradient>
          <linearGradient id="h-pink" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#ffc2e6" />
            <stop offset=".6" stopColor="#ff3da8" />
            <stop offset="1" stopColor="#d8148a" />
          </linearGradient>
          <filter id="h-drop" x="-30%" y="-30%" width="160%" height="170%">
            <feDropShadow dx="0" dy="14" stdDeviation="12" floodColor="#2a1f66" floodOpacity=".28" />
          </filter>
          <filter id="h-blur" x="-20%" y="-60%" width="140%" height="220%">
            <feGaussianBlur stdDeviation="4.5" />
          </filter>
          <filter id="h-soft" x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation="6" />
          </filter>
        </defs>

        {/* soap-bubble backdrop */}
        <g className="art-bubble">
          <circle cx="338" cy="318" r="226" fill="url(#h-soap)" />
          <circle cx="338" cy="318" r="218" fill="none" stroke="url(#h-irid)" strokeWidth="14" opacity=".55" filter="url(#h-soft)" />
          <ellipse cx="236" cy="190" rx="70" ry="28" transform="rotate(-34 236 190)" fill="#ffffff" opacity=".7" />
        </g>

        {/* the reveal level and the price line running to it */}
        <line x1="20" y1="214" x2="620" y2="214" className="art-target" />
        <path d={PRICE} className="art-price-shadow" />
        <path d={PRICE} className="art-price" pathLength={1} />
        <g transform="translate(622 150)">
          <circle r="15" fill="url(#h-lime)" stroke="#14142b" strokeWidth="3" className="art-dot" />
        </g>

        {/* the sealed envelope */}
        <g className="art-env" filter="url(#h-drop)">
          <g transform="rotate(-7 330 360)">
            {/* the call card, peeking out: its line is blurred, it can't be read before the reveal */}
            <g className="art-card">
              <rect x="196" y="214" width="268" height="150" rx="18" fill="#fbfbff" stroke="#14142b" strokeWidth="3" />
              <rect x="222" y="240" width="94" height="16" rx="8" fill="#45456a" opacity=".55" filter="url(#h-blur)" />
              <rect x="222" y="270" width="196" height="26" rx="13" fill="#14142b" filter="url(#h-blur)" />
              <rect x="222" y="306" width="140" height="18" rx="9" fill="#1f3dff" opacity=".6" filter="url(#h-blur)" />
            </g>
            {/* envelope body */}
            <path d="M160 300h340a22 22 0 0 1 22 22v158a22 22 0 0 1-22 22H160a22 22 0 0 1-22-22V322a22 22 0 0 1 22-22z" fill="url(#h-chromeTilt)" stroke="#14142b" strokeWidth="3" />
            <path d="M146 492L290 404M514 492L370 404" stroke="#14142b" strokeWidth="2.5" strokeLinecap="round" opacity=".45" fill="none" />
            {/* closed flap */}
            <path d="M146 312L330 424L514 312" fill="url(#h-chromeDark)" stroke="#14142b" strokeWidth="3" strokeLinejoin="round" />
            <path d="M176 326L330 418" stroke="#ffffff" strokeOpacity=".8" strokeWidth="5" strokeLinecap="round" fill="none" />
            {/* the wax seal: iridescent, with a pixel lock */}
            <g transform="translate(330 424)">
              <circle r="52" fill="url(#h-irid)" stroke="#14142b" strokeWidth="3" />
              <circle r="40" fill="none" stroke="#14142b" strokeWidth="2" strokeDasharray="3 5" opacity=".55" />
              <ellipse cx="-18" cy="-24" rx="16" ry="7" transform="rotate(-30 -18 -24)" fill="#ffffff" opacity=".85" />
              <g transform="translate(-24 -26) scale(3)">
                <PixelPath name="lock" fill="#14142b" />
              </g>
            </g>
          </g>
        </g>

        {/* the coin, mid-flip */}
        <g transform="translate(118 132)">
          <g className="art-coin" filter="url(#h-drop)">
            <circle r="62" fill="url(#h-chrome)" stroke="#14142b" strokeWidth="3" />
            <circle r="48" fill="url(#h-chromeSoft)" stroke="#14142b" strokeWidth="2.5" />
            <ellipse cx="-20" cy="-30" rx="18" ry="7" transform="rotate(-28 -20 -30)" fill="#ffffff" opacity=".9" />
            <g transform="translate(-24 -24) scale(3)">
              <PixelPath name="coin" fill="#14142b" />
            </g>
          </g>
        </g>

        {/* outcome stamps */}
        <g transform="translate(470 546)">
          <g className="art-stamp art-stamp--paid" filter="url(#h-drop)">
            <rect x="-96" y="-36" width="192" height="72" rx="36" fill="url(#h-lime)" stroke="#14142b" strokeWidth="3" />
            <g transform="translate(-80 -20) scale(2.5)">
              <PixelPath name="check" fill="#14142b" />
            </g>
            <text x="-32" y="12" className="art-stamp-text" textLength="108" lengthAdjust="spacingAndGlyphs">
              PAID
            </text>
          </g>
        </g>
        <g transform="translate(112 590)">
          <g className="art-stamp art-stamp--refund" filter="url(#h-drop)">
            <rect x="-90" y="-26" width="180" height="52" rx="26" fill="url(#h-pink)" stroke="#14142b" strokeWidth="3" />
            <g transform="translate(-76 -14) scale(1.75)">
              <PixelPath name="refund" fill="#14142b" />
            </g>
            <text x="-40" y="9" className="art-stamp-text art-stamp-text--sm" textLength="116" lengthAdjust="spacingAndGlyphs">
              REFUND
            </text>
          </g>
        </g>

        {/* chrome star */}
        <g transform="translate(572 60)">
          <g className="art-spin">
            <path d={star.lit} fill="url(#h-chrome)" />
            <path d={star.shade} fill="url(#h-chromeDark)" />
          </g>
        </g>

        {/* sparkles */}
        <g transform="translate(296 44)"><path className="art-twinkle" d={sparkle(15)} fill="#1f3dff" /></g>
        <g transform="translate(618 360)"><path className="art-twinkle art-twinkle--2" d={sparkle(11)} fill="#c8ff3d" stroke="#14142b" strokeWidth="1.5" /></g>
        <g transform="translate(30 300)"><path className="art-twinkle art-twinkle--3" d={sparkle(10)} fill="#ff3da8" /></g>
      </svg>
    </div>
  );
}
