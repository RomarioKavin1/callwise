import { test } from "node:test";
import assert from "node:assert/strict";
import { BandParseError, parseBand, readBand, readRecords, type TextReader } from "../src/read.ts";

test("parses valid bands", () => {
  assert.deepEqual(parseBand("40-60"), { lo: 40, hi: 60, raw: "40-60" });
  assert.deepEqual(parseBand("0-100"), { lo: 0, hi: 100, raw: "0-100" });
  assert.deepEqual(parseBand("30-50"), { lo: 30, hi: 50, raw: "30-50" });
});

test("rejects malformed bands", () => {
  for (const bad of [
    "", "40", "40-", "-60", "40 - 60", " 40-60", "40-60 ", "40–60", "040-60", "40-060",
    "4.5-60", "-10-60", "+40-60", "40-60-70", "abc", "60-40", "50-50", "0-101", "1000-2000", "40/60",
  ]) {
    assert.throws(() => parseBand(bad), BandParseError, `should reject "${bad}"`);
  }
});

test("readBand reads hearsay.band through the injected reader", async () => {
  const calls: string[] = [];
  const reader: TextReader = async (name, key) => {
    calls.push(`${name}|${key}`);
    return "40-60";
  };
  assert.deepEqual(await readBand("hearsay-abc123.eth", reader), { lo: 40, hi: 60, raw: "40-60" });
  assert.deepEqual(calls, ["hearsay-abc123.eth|hearsay.band"]);
});

test("readBand rejects an empty or tampered record", async () => {
  await assert.rejects(readBand("x.eth", async () => ""), BandParseError);
  await assert.rejects(readBand("x.eth", async () => "0-1000"), BandParseError);
});

test("readBand propagates resolver errors", async () => {
  await assert.rejects(
    readBand("x.eth", async () => {
      throw new Error("ResolverNotFound");
    }),
    /ResolverNotFound/,
  );
});

test("readRecords maps keys to values", async () => {
  const rec = await readRecords("x.eth", async (_n, k) => `v:${k}`, ["a", "b"]);
  assert.deepEqual(rec, { a: "v:a", b: "v:b" });
});
