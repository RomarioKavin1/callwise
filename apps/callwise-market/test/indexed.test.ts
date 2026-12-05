import { describe, expect, it } from "vitest";
import { readWhenIndexed } from "../src/agent.ts";

describe("readWhenIndexed", () => {
  it("retries UnknownCall until the node has the call", async () => {
    let n = 0;
    const v = await readWhenIndexed(async () => {
      if (++n < 3) throw new Error("execution reverted: UnknownCall()");
      return "ok";
    }, 4, 1);
    expect(v).toBe("ok");
    expect(n).toBe(3);
  });
  it("does not retry other errors, and gives up after the last try", async () => {
    let n = 0;
    await expect(readWhenIndexed(async () => { n++; throw new Error("boom"); }, 4, 1)).rejects.toThrow("boom");
    expect(n).toBe(1);
    await expect(readWhenIndexed(async () => { throw new Error("UnknownCall()"); }, 2, 1)).rejects.toThrow("UnknownCall");
  });
});
