// An unreachable Sepolia RPC is an error that says so, never "no records" (and never "ENS: ENS: ...").
import { describe, expect, it } from "vitest";

process.env.SEPOLIA_RPC = "http://127.0.0.1:9"; // nothing listens on the discard port: connection refused, at once
const { EnsRpcError, ensText, isMissingRecord, readEns } = await import("../src/ens.ts");
const { discover } = await import("../src/market.ts");

describe("ENS read failures", () => {
  it("a revert means a missing record; anything else is an RPC failure", () => {
    expect(isMissingRecord({ code: "CALL_EXCEPTION" })).toBe(true);
    expect(isMissingRecord({ code: "ECONNREFUSED" })).toBe(false);
    expect(isMissingRecord(new Error("fetch failed"))).toBe(false);
  });
  it("ensText throws EnsRpcError naming the host and SEPOLIA_RPC", async () => {
    const e = await ensText("callwise-a82de4.eth", "callwise.contract").catch((x) => x);
    expect(e).toBeInstanceOf(EnsRpcError);
    expect(e.message).toMatch(/^Sepolia RPC 127\.0\.0\.1:9 unreachable .*set SEPOLIA_RPC/);
    await expect(readEns()).rejects.toThrow(/Sepolia RPC 127\.0\.0\.1:9 unreachable/);
  });
  it("discover falls back to CALLWISE_API and keeps the reason, without a doubled 'ENS:' prefix", async () => {
    process.env.CALLWISE_API = "http://market.test/";
    try {
      const m = await discover();
      expect(m).toMatchObject({ api: "http://market.test", source: "env" });
      expect(m.ensError).toMatch(/^Sepolia RPC/);
      expect(m.ensError).not.toMatch(/ENS:/);
    } finally {
      delete process.env.CALLWISE_API;
    }
    await expect(discover()).rejects.toThrow(/ENS read failed \(Sepolia RPC 127\.0\.0\.1:9 unreachable/);
  });
});
