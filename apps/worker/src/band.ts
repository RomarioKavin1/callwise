import type { Band } from "@hearsay/guard";

/** Where the owner's band comes from. Gate 2 adds an ENS (`hearsay.band`) implementation. */
export interface BandSource {
  readonly label: string;
  read(): Promise<Band>;
}

export function parseBand(s: string): Band {
  const m = /^\s*(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*$/.exec(s);
  if (!m) throw new Error(`bad band "${s}", expected e.g. 40-60`);
  const lo = Number(m[1]);
  const hi = Number(m[2]);
  if (!(lo >= 0 && hi <= 100 && lo < hi)) throw new Error(`bad band "${s}"`);
  return { lo, hi };
}

export class StaticBandSource implements BandSource {
  constructor(private readonly text: string, readonly label: string) {}
  async read(): Promise<Band> {
    return parseBand(this.text);
  }
}

/** CLI `--band 40-60` wins, then $HEARSAY_BAND, then 40-60. */
export function bandSourceFromArgs(argv: string[]): BandSource {
  const i = argv.indexOf("--band");
  if (i >= 0 && argv[i + 1]) return new StaticBandSource(argv[i + 1], `cli:${argv[i + 1]}`);
  if (process.env.HEARSAY_BAND) return new StaticBandSource(process.env.HEARSAY_BAND, `env:${process.env.HEARSAY_BAND}`);
  return new StaticBandSource("40-60", "default:40-60");
}
