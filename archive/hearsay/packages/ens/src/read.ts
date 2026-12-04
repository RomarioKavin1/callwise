// Reads Hearsay's ENS records through the Universal Resolver (the only way text is readable on ENSv2).
import { Interface, dnsEncode, namehash } from "ethers";
import { BAND_KEY, contracts } from "./config.ts";

export interface Band {
  lo: number;
  hi: number;
  raw: string;
}

export class BandParseError extends Error {}

/**
 * Parse "lo-hi": whole-number percentages, 0 <= lo < hi <= 100, no spaces, no signs,
 * no leading zeros except "0". Anything else is rejected, never guessed.
 */
export function parseBand(raw: string): Band {
  if (typeof raw !== "string") throw new BandParseError("band is not a string");
  const m = /^(0|[1-9]\d{0,2})-(0|[1-9]\d{0,2})$/.exec(raw);
  if (!m) throw new BandParseError(`band "${raw}" is not of the form lo-hi`);
  const lo = Number(m[1]);
  const hi = Number(m[2]);
  if (hi > 100) throw new BandParseError(`band "${raw}" exceeds 100`);
  if (lo >= hi) throw new BandParseError(`band "${raw}" needs lo < hi`);
  return { lo, hi, raw };
}

/** Reads one text record for a name. Injectable so the parsing logic can be tested offline. */
export type TextReader = (name: string, key: string) => Promise<string>;

const resolverIface = new Interface([
  "function text(bytes32 node, string key) view returns (string)",
  "function addr(bytes32 node, uint256 coinType) view returns (bytes)",
]);

export const urText: TextReader = async (name, key) => {
  const { ur } = contracts();
  const data = resolverIface.encodeFunctionData("text", [namehash(name), key]);
  const [result] = (await ur.resolve(dnsEncode(name, 255), data)) as [string, string];
  return resolverIface.decodeFunctionResult("text", result)[0] as string;
};

/** ETH address record (coinType 60) via the UR; returns "" if unset. */
export async function urAddr(name: string, coinType = 60n): Promise<string> {
  const { ur } = contracts();
  const data = resolverIface.encodeFunctionData("addr", [namehash(name), coinType]);
  const [result] = (await ur.resolve(dnsEncode(name, 255), data)) as [string, string];
  return resolverIface.decodeFunctionResult("addr", result)[0] as string;
}

/** The resolver the UR found for a name. */
export async function urResolverOf(name: string): Promise<string> {
  const { ur } = contracts();
  const [resolver] = (await ur.findResolver(dnsEncode(name, 255))) as [string];
  return resolver;
}

export async function readBand(name: string, read: TextReader = urText): Promise<Band> {
  return parseBand(await read(name, BAND_KEY));
}

export const RECORD_KEYS = [BAND_KEY, "description", "agent-context", "url", "hearsay.hedera.account", "hearsay.hcs.topic"] as const;

export async function readRecords(
  name: string,
  read: TextReader = urText,
  keys: readonly string[] = RECORD_KEYS,
): Promise<Record<string, string>> {
  const values = await Promise.all(keys.map((k) => read(name, k)));
  return Object.fromEntries(keys.map((k, i) => [k, values[i]]));
}
