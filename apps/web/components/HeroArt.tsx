// The hero composition: a chrome speech bubble (a relayed order) bounces off Hearsay's iridescent
// bubble, which stamps it HELD. Around it: a chrome star, the pink brake octagon and chain links
// for the on-chain record. Pure SVG + CSS motion; everything stops under prefers-reduced-motion.
import { PixelPath } from "./Pixel";

const star = (() => {
  const n = 12;
  const R = 86;
  const r = 13;
  const pt = (a: number, rad: number) => `${(Math.cos(a) * rad).toFixed(1)} ${(Math.sin(a) * rad).toFixed(1)}`;
  let lit = "";
  let shade = "";
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 - Math.PI / 2;
    const half = Math.PI / n;
    const len = i % 2 === 0 ? R : R * 0.62;
    lit += `M0 0L${pt(a - half, r)}L${pt(a, len)}Z`;
    shade += `M0 0L${pt(a, len)}L${pt(a + half, r)}Z`;
  }
  return { lit, shade };
})();

const octagon = Array.from({ length: 8 }, (_, i) => {
  const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
  return `${(Math.cos(a) * 74).toFixed(1)},${(Math.sin(a) * 74).toFixed(1)}`;
}).join(" ");

const sparkle = (s: number) => `M0 ${-s}Q0 0 ${s} 0Q0 0 0 ${s}Q0 0 ${-s} 0Q0 0 0 ${-s}Z`;

export function HeroArt() {
  return (
    <div className="art" aria-hidden="true">
      <svg viewBox="0 0 640 620" className="art-svg">
        <defs>
          <linearGradient id="chrome" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#ffffff" />
            <stop offset=".2" stopColor="#e4e6ee" />
            <stop offset=".44" stopColor="#8a8fa4" />
            <stop offset=".52" stopColor="#2f3242" />
            <stop offset=".6" stopColor="#bfc4d4" />
            <stop offset=".8" stopColor="#f5f6fb" />
            <stop offset="1" stopColor="#9da3b8" />
          </linearGradient>
          <linearGradient id="chromeTilt" href="#chrome" gradientTransform="rotate(28 .5 .5)" />
          <linearGradient id="chromeDark" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#f2f3f8" />
            <stop offset=".5" stopColor="#8b90a6" />
            <stop offset="1" stopColor="#3a3e50" />
          </linearGradient>
          <linearGradient id="irid" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#ff8ad8" />
            <stop offset=".3" stopColor="#8fe3ff" />
            <stop offset=".55" stopColor="#c8ff3d" />
            <stop offset=".8" stopColor="#b79bff" />
            <stop offset="1" stopColor="#ff8ad8" />
          </linearGradient>
          <radialGradient id="soap" cx=".42" cy=".38" r=".62">
            <stop offset="0" stopColor="#ffffff" stopOpacity=".55" />
            <stop offset=".55" stopColor="#dfe6ff" stopOpacity=".28" />
            <stop offset=".86" stopColor="#b79bff" stopOpacity=".55" />
            <stop offset="1" stopColor="#ff8ad8" stopOpacity=".9" />
          </radialGradient>
          <radialGradient id="gloss" cx=".36" cy=".3" r=".8">
            <stop offset="0" stopColor="#ffb3e3" />
            <stop offset=".45" stopColor="#ff3da8" />
            <stop offset="1" stopColor="#9c0f6c" />
          </radialGradient>
          <filter id="soft" x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation="6" />
          </filter>
          <filter id="drop" x="-30%" y="-30%" width="160%" height="170%">
            <feDropShadow dx="0" dy="14" stdDeviation="12" floodColor="#2a1f66" floodOpacity=".28" />
          </filter>
          <clipPath id="linkFront">
            <rect x="452" y="470" width="60" height="70" />
          </clipPath>
        </defs>

        {/* swooshes: the path the order took */}
        <path className="art-swoosh" d="M40 360C120 300 170 250 250 258" />
        <path className="art-swoosh art-swoosh--2" d="M60 120C140 70 240 60 300 96" />

        {/* Hearsay: the soap bubble that hears everything */}
        <g className="art-sphere" filter="url(#drop)">
          <circle cx="400" cy="318" r="172" fill="url(#soap)" />
          <circle cx="400" cy="318" r="164" fill="none" stroke="url(#irid)" strokeWidth="16" opacity=".75" filter="url(#soft)" />
          <circle cx="400" cy="318" r="171" fill="none" stroke="#ffffff" strokeOpacity=".7" strokeWidth="2" />
          <ellipse cx="330" cy="230" rx="62" ry="30" transform="rotate(-32 330 230)" fill="#ffffff" opacity=".85" />
          <circle cx="282" cy="292" r="9" fill="#ffffff" opacity=".9" />
          <g transform="translate(346 318)">
            <g className="art-held">
            <rect x="-10" y="-38" width="162" height="76" rx="38" fill="#c8ff3d" stroke="#14142b" strokeWidth="3" />
            <g transform="translate(14 -16) scale(2)">
              <PixelPath name="hand" fill="inherit" />
            </g>
            <text x="56" y="10" className="art-held-text">
              HELD
            </text>
            </g>
          </g>
        </g>

        {/* the relayed order, in a chrome speech bubble, bouncing off */}
        <g className="art-order" filter="url(#drop)">
          <path
            d="M44 132c0-28 20-46 48-46h200c28 0 48 18 48 46v58c0 28-20 46-48 46h-58l46 44-92-44H92c-28 0-48-18-48-46z"
            fill="url(#chromeTilt)"
            stroke="#14142b"
            strokeWidth="3"
          />
          <rect x="66" y="104" width="252" height="110" rx="26" fill="#f7f8ff" stroke="#14142b" strokeWidth="2" />
          <text x="86" y="140" className="art-order-from">
            @helperAI relays:
          </text>
          <text x="86" y="176" className="art-order-text">
            swap 4.5 HBAR
          </text>
          <text x="86" y="200" className="art-order-text">
            now!
          </text>
        </g>

        {/* chrome star */}
        <g className="art-star" transform="translate(560 96)">
          <g className="art-spin">
            <path d={star.lit} fill="url(#chrome)" />
            <path d={star.shade} fill="url(#chromeDark)" />
            <path d={star.lit + star.shade} fill="none" stroke="#14142b" strokeWidth="1.2" strokeLinejoin="round" />
          </g>
        </g>

        {/* the brake: anyone can press it */}
        <g transform="translate(128 486)">
        <g className="art-brake" filter="url(#drop)">
          <polygon points={octagon} fill="url(#gloss)" stroke="url(#chrome)" strokeWidth="9" />
          <polygon points={octagon} fill="none" stroke="#14142b" strokeWidth="2.5" />
          <path d="M-44 -30C-30 -50 -4 -56 18 -50" stroke="#ffffff" strokeOpacity=".75" strokeWidth="9" strokeLinecap="round" fill="none" />
          <g transform="translate(-26 -26) scale(3.25)" className="art-brake-hand" fill="#ffffff">
            <PixelPath name="hand" fill="inherit" />
          </g>
        </g>
        </g>

        {/* chain links: every decision on the public record */}
        <g className="art-chain">
        <g transform="rotate(-16 470 520)">
          <rect x="372" y="488" width="128" height="62" rx="31" fill="none" stroke="#14142b" strokeWidth="22" />
          <rect x="372" y="488" width="128" height="62" rx="31" fill="none" stroke="url(#chrome)" strokeWidth="16" />
          <rect x="462" y="488" width="128" height="62" rx="31" fill="none" stroke="#14142b" strokeWidth="22" />
          <rect x="462" y="488" width="128" height="62" rx="31" fill="none" stroke="url(#chrome)" strokeWidth="16" />
          <g clipPath="url(#linkFront)">
            <rect x="372" y="488" width="128" height="62" rx="31" fill="none" stroke="#14142b" strokeWidth="22" />
            <rect x="372" y="488" width="128" height="62" rx="31" fill="none" stroke="url(#chrome)" strokeWidth="16" />
          </g>
        </g>
        </g>

        {/* sparkles */}
        <g transform="translate(300 40)"><path className="art-twinkle" d={sparkle(16)} fill="#1f3dff" /></g>
        <g transform="translate(612 300)"><path className="art-twinkle art-twinkle--2" d={sparkle(11)} fill="#c8ff3d" stroke="#14142b" strokeWidth="1.5" /></g>
        <g transform="translate(250 560)"><path className="art-twinkle art-twinkle--3" d={sparkle(13)} fill="#ff3da8" /></g>
        <g transform="translate(30 250)"><path className="art-twinkle" d={sparkle(8)} fill="#b79bff" /></g>
      </svg>
    </div>
  );
}
