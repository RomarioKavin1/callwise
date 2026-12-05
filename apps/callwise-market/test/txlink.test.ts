import { describe, expect, it } from "vitest";
import { hederaTxLink } from "../src/api.ts";

describe("hederaTxLink", () => {
  it("turns a Hedera tx id into a HashScan link", () => {
    expect(hederaTxLink("0.0.7162784@1796489094.689065987")).toBe("https://hashscan.io/testnet/transaction/0.0.7162784-1796489094-689065987");
    expect(hederaTxLink("0.0.7-1-2")).toBe("https://hashscan.io/testnet/transaction/0.0.7-1-2");
    expect(hederaTxLink(undefined)).toBeNull();
    expect(hederaTxLink("garbage")).toBeNull();
  });
});
