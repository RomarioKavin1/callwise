import { describe, expect, it } from "vitest";
import { createdByHouse } from "../src/payer.ts";
import { pnl, buildLine } from "../src/ledger.ts";
import { houseSet } from "../src/config.ts";

const fake = (txId: string | null) => async () => ({ ok: true, status: 200, json: async () => ({ transactions: txId ? [{ transaction_id: txId }] : [] }) });

describe("house lineage", () => {
  it("an account created by a house account is house", async () => {
    const house = new Set(["0.0.11720119"]);
    expect(await createdByHouse("0.0.11720348", house, "m", fake("0.0.11720119-1796341000-000000001"))).toBe(true);
    expect(await createdByHouse("0.0.999", house, "m", fake("0.0.555-1796341000-000000001"))).toBe(false);
    expect(await createdByHouse("0.0.999", house, "m", fake(null))).toBe(false);
  });
  it("starts the lookup at the account's creation time (the mirror's asc first page can be empty)", async () => {
    const urls: string[] = [];
    const f = async (url: string) => {
      urls.push(url);
      if (url.includes("/accounts/")) return { ok: true, status: 200, json: async () => ({ created_timestamp: "1796382737.270632795" }) };
      const bounded = url.includes("timestamp=gte:1796382737.270632795");
      return { ok: true, status: 200, json: async () => ({ transactions: bounded ? [{ transaction_id: "0.0.11720119-1796382731-973498008" }] : [] }) };
    };
    expect(await createdByHouse("0.0.11727591", new Set(["0.0.11720119"]), "m", f)).toBe(true);
    expect(urls[1]).toContain("timestamp=gte:");
  });
  it("CALLWISE_HOUSE_ACCOUNTS extends the house set", () => {
    const s = houseSet({ CW_MARKET_ID: "0.0.1", CALLWISE_HOUSE_ACCOUNTS: "0.0.7, 0xAbC" } as NodeJS.ProcessEnv);
    expect(s.has("0.0.7") && s.has("0xabc") && s.has("0.0.1")).toBe(true);
  });
  it("pnl re-classifies a stored outside line when the payer is now known to be house", () => {
    const { line } = buildLine({ kind: "revenue", what: "x402 buy call #3", amountTinybar: 100000000n, counterparty: "0.0.11720348", tx: null }, 0, null, new Set());
    expect(line.outside).toBe(true);
    expect(pnl([line]).outsidePayers).toBe(1);
    const p = pnl([line], new Set(["0.0.11720348"]));
    expect(p.outsidePayers).toBe(0);
    expect(p.housePayers).toBe(1);
  });
});
