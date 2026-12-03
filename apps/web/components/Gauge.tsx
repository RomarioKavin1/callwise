/** One 0–100 graticule, ten divisions. The band draws solid, the target dashed, the share as a needle. */
export function Gauge({ band, share, target }: { band: [number, number] | null; share: number | null; target: number | null }) {
  const W = 400;
  const x = (p: number) => (Math.max(0, Math.min(100, p)) / 100) * W;
  const label = `HBAR share ${share ?? "unknown"}%${band ? `, band ${band[0]} to ${band[1]}%` : ", band unavailable"}${target !== null ? `, target ${target}%` : ""}`;
  return (
    <svg className="gauge" viewBox={`-8 0 ${W + 16} 46`} role="img" aria-label={label}>
      <line x1={0} x2={W} y1={22} y2={22} className="gauge-axis" />
      {Array.from({ length: 11 }, (_, i) => (
        <g key={i}>
          <line x1={x(i * 10)} x2={x(i * 10)} y1={i % 5 === 0 ? 12 : 16} y2={28} className="gauge-tick" />
          {i % 5 === 0 && (
            <text x={x(i * 10)} y={42} className="gauge-num" textAnchor="middle">
              {i * 10}
            </text>
          )}
        </g>
      ))}
      {band && <rect x={x(band[0])} y={17} width={x(band[1]) - x(band[0])} height={10} className="gauge-band" />}
      {target !== null && <line x1={x(target)} x2={x(target)} y1={6} y2={32} className="gauge-target" />}
      {share !== null && (
        <g className="gauge-needle" transform={`translate(${x(share)} 0)`}>
          <line x1={0} x2={0} y1={4} y2={32} />
          <path d="M-5 2h10l-5 6z" />
        </g>
      )}
    </svg>
  );
}
