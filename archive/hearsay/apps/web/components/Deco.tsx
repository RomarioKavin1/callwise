// Small Y2K objects that sit beside section titles: a chrome star, a chrome ring, an iridescent blob, sparkles.
// Decorative only (aria-hidden); each instance takes its own id so gradient ids never collide.

type Kind = "star" | "ring" | "blob" | "sparkles";

function Chrome({ id }: { id: string }) {
  return (
    <linearGradient id={id} x1="0" y1="0" x2="0.3" y2="1">
      <stop offset="0" stopColor="#ffffff" />
      <stop offset=".25" stopColor="#e4e6ee" />
      <stop offset=".46" stopColor="#8a8fa4" />
      <stop offset=".53" stopColor="#3a3e50" />
      <stop offset=".62" stopColor="#c6cad8" />
      <stop offset=".85" stopColor="#f5f6fb" />
      <stop offset="1" stopColor="#a5aabb" />
    </linearGradient>
  );
}

const starPath = (() => {
  let d = "";
  const n = 8;
  for (let i = 0; i < n * 2; i++) {
    const a = (i / (n * 2)) * Math.PI * 2 - Math.PI / 2;
    const r = i % 2 === 0 ? (i % 4 === 0 ? 50 : 34) : 9;
    d += `${i ? "L" : "M"}${(50 + Math.cos(a) * r).toFixed(1)} ${(50 + Math.sin(a) * r).toFixed(1)}`;
  }
  return d + "Z";
})();

const sparkle = (x: number, y: number, s: number) => `M${x} ${y - s}Q${x} ${y} ${x + s} ${y}Q${x} ${y} ${x} ${y + s}Q${x} ${y} ${x - s} ${y}Q${x} ${y} ${x} ${y - s}Z`;

export function Deco({ kind, id, className }: { kind: Kind; id: string; className?: string }) {
  const g = `deco-${id}`;
  return (
    <svg className={`deco deco--${kind} ${className ?? ""}`} viewBox="0 0 100 100" aria-hidden="true">
      <defs>
        <Chrome id={`${g}-c`} />
        <linearGradient id={`${g}-i`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ff8ad8" />
          <stop offset=".35" stopColor="#8fe3ff" />
          <stop offset=".65" stopColor="#c8ff3d" />
          <stop offset="1" stopColor="#b79bff" />
        </linearGradient>
      </defs>
      {kind === "star" && <path d={starPath} fill={`url(#${g}-c)`} stroke="#14142b" strokeWidth="1.6" strokeLinejoin="round" />}
      {kind === "ring" && (
        <>
          <ellipse cx="50" cy="50" rx="38" ry="24" transform="rotate(-24 50 50)" fill="none" stroke="#14142b" strokeWidth="17" />
          <ellipse cx="50" cy="50" rx="38" ry="24" transform="rotate(-24 50 50)" fill="none" stroke={`url(#${g}-c)`} strokeWidth="12" />
        </>
      )}
      {kind === "blob" && (
        <>
          <path d="M52 6c20 0 40 12 42 34 3 24-14 52-40 54C28 96 6 80 6 54 6 28 30 6 52 6z" fill={`url(#${g}-i)`} opacity=".85" />
          <ellipse cx="36" cy="28" rx="14" ry="7" transform="rotate(-30 36 28)" fill="#fff" opacity=".8" />
        </>
      )}
      {kind === "sparkles" && (
        <>
          <path d={sparkle(30, 34, 22)} fill="#c8ff3d" stroke="#14142b" strokeWidth="1.5" />
          <path d={sparkle(72, 66, 14)} fill="#ff3da8" />
          <path d={sparkle(76, 22, 8)} fill="#1f3dff" />
        </>
      )}
    </svg>
  );
}
