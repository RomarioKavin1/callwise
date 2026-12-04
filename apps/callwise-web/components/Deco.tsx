// Y2K chrome objects from Daria Vasileva's free "Y2K Elements Chrome" pack (credited in the footer).
// Decorative only: empty alt, aria-hidden. Each element is a WebP cut from the pack in public/y2k.

export type DecoKind =
  | "atom" | "beacon" | "bolt" | "checker" | "comet" | "compass" | "crescent" | "flare" | "flower" | "flower-tilt"
  | "globe" | "heart" | "hexring" | "moon" | "orbit" | "pill" | "ring" | "saturn" | "shooting-star" | "smiley"
  | "sparkle-duo" | "sparkle-trio" | "sparkle-twin" | "star-ring" | "starburst" | "stars" | "swirl" | "target"
  | "xblob" | "xx";

export function Deco({ kind, className, motion = "float" }: { kind: DecoKind; className?: string; motion?: "float" | "spin" | "twinkle" | "none" }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- small static decorative WebPs; next/image adds nothing here
    <img src={`/y2k/${kind}.webp`} alt="" aria-hidden="true" loading="lazy" decoding="async" draggable={false} className={`deco deco--${motion} ${className ?? ""}`} />
  );
}
