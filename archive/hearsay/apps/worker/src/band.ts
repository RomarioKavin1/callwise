import type { Band } from "@hearsay/guard";
import { ensBandSource, type BrakeVerdict } from "ens";

/** Where the owner's band comes from. `label` goes into the HCS record as `bandSrc`. */
export interface BandSource {
  readonly label: string;
  /** ENS name the band (and brakes) live under, if any. */
  readonly ens?: string;
  read(): Promise<Band>;
}

/** The ENS side the worker needs: the owner's band and the brake check. Injectable for tests. */
export interface EnsPort extends BandSource {
  readonly ens: string;
  verifyBrake(label: string, used: ReadonlySet<string>): Promise<BrakeVerdict>;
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

/** `hearsay.band` on `name`, read through the Universal Resolver on Sepolia. Brakes are checked under the same name. */
export function ensPort(name: string): EnsPort {
  const src = ensBandSource(name);
  return {
    label: `ens:${name}`,
    ens: name,
    read: async () => {
      const b = await src.readBand();
      return { lo: b.lo, hi: b.hi };
    },
    verifyBrake: (label, used) => src.verifyBrake(label, undefined, used),
  };
}

/** A source that always fails: used when no ENS name is configured, so the cycle holds instead of guessing. */
export function missingBandSource(why: string): BandSource {
  return {
    label: "ens:?",
    read: async () => {
      throw new Error(why);
    },
  };
}

/** `--band 40-60` is a manual override (bandSrc "cli"); otherwise the band is read from ENS_NAME. */
export function bandSourceFromArgs(argv: string[], ensName = process.env.ENS_NAME?.trim()): BandSource {
  const i = argv.indexOf("--band");
  if (i >= 0 && argv[i + 1]) return new StaticBandSource(argv[i + 1], "cli");
  if (ensName) return ensPort(ensName);
  return missingBandSource("ENS_NAME not set and no --band given");
}
