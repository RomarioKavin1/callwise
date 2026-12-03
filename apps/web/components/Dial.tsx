/** HBAR share on a half dial: the owner's band from ENS as a lime arc, the share as a chrome needle. */
export function Dial({ band, share, target }: { band: [number, number] | null; share: number | null; target: number | null }) {
  const cx = 160;
  const cy = 160;
  const R = 130;
  const ang = (p: number) => Math.PI - (Math.max(0, Math.min(100, p)) / 100) * Math.PI;
  const at = (p: number, r: number) => [cx + Math.cos(ang(p)) * r, cy - Math.sin(ang(p)) * r] as const;
  const arc = (a: number, b: number, r: number) => {
    const [x1, y1] = at(a, r);
    const [x2, y2] = at(b, r);
    return `M${x1.toFixed(1)} ${y1.toFixed(1)}A${r} ${r} 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`;
  };
  const label = `HBAR is ${share ?? "unknown"}% of the wallet${band ? `; your ENS target is ${band[0]} to ${band[1]}%` : "; target unavailable"}`;
  return (
    <svg className="dial" viewBox="0 0 320 180" role="img" aria-label={label}>
      <defs>
        <linearGradient id="dialChrome" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset=".45" stopColor="#9095a8" />
          <stop offset=".55" stopColor="#2f3242" />
          <stop offset="1" stopColor="#d9dce6" />
        </linearGradient>
      </defs>
      <path d={arc(0, 100, R)} className="dial-track" />
      {band && <path d={arc(band[0], band[1], R)} className="dial-band" />}
      {Array.from({ length: 11 }, (_, i) => {
        const [x1, y1] = at(i * 10, R - 26);
        const [x2, y2] = at(i * 10, R - (i % 5 === 0 ? 40 : 33));
        return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} className="dial-tick" />;
      })}
      {[0, 50, 100].map((p) => {
        const [x, y] = at(p, R - 54);
        return (
          <text key={p} x={x} y={y + 4} textAnchor="middle" className="dial-num">
            {p}
          </text>
        );
      })}
      {target !== null && (() => {
        const [x1, y1] = at(target, R - 16);
        const [x2, y2] = at(target, R + 16);
        return <line x1={x1} y1={y1} x2={x2} y2={y2} className="dial-target" />;
      })()}
      {share !== null && (
        <g className="dial-needle" style={{ transform: `rotate(${(Math.max(0, Math.min(100, share)) / 100) * 180 - 90}deg)` }}>
          <path d={`M${cx - 7} ${cy}L${cx} ${cy - R + 6}L${cx + 7} ${cy}Z`} fill="url(#dialChrome)" stroke="#14142b" strokeWidth="2" />
        </g>
      )}
      <circle cx={cx} cy={cy} r="14" fill="url(#dialChrome)" stroke="#14142b" strokeWidth="2.5" />
    </svg>
  );
}
