import { describe, expect, it } from "vitest";
import { encodePaymentResponseHeader } from "@x402/core/http";
import { longZero, mirrorTxId, payerFromPaymentResponse, resolveEvm } from "../src/payer.ts";

describe("payer extraction", () => {
  it("reads payer and transaction from the PAYMENT-RESPONSE header", () => {
    const h = encodePaymentResponseHeader({ success: true, payer: "0.0.11719961", transaction: "0.0.7162784@1796338042.647191399", network: "hedera:testnet" } as never);
    expect(payerFromPaymentResponse(h)).toEqual({ payer: "0.0.11719961", transaction: "0.0.7162784@1796338042.647191399", network: "hedera:testnet" });
  });
  it("accepts an already-decoded settle response", () => {
    expect(payerFromPaymentResponse({ success: true, payer: "0.0.5", transaction: "x" }).payer).toBe("0.0.5");
  });
  it("rejects failed settlements, missing or malformed payers", () => {
    expect(() => payerFromPaymentResponse(null)).toThrow();
    expect(() => payerFromPaymentResponse({ success: false, errorReason: "insufficient_funds" })).toThrow(/insufficient_funds/);
    expect(() => payerFromPaymentResponse({ success: true, payer: "0xabc", transaction: "x" })).toThrow(/bad payer/);
    expect(() => payerFromPaymentResponse({ success: true, payer: "0.0.5" })).toThrow(/no transaction/);
  });
  it("converts SDK tx ids to mirror form", () => {
    expect(mirrorTxId("0.0.1@1700000000.000000123")).toBe("0.0.1-1700000000-000000123");
  });
});

describe("EVM address resolution", () => {
  const mk = (status: number, body: unknown) => async (url: string) => ({ ok: status < 400, status, json: async () => ({ ...(body as object), _url: url }) });
  it("uses the mirror node's evm_address (ECDSA alias)", async () => {
    let asked = "";
    const f = async (url: string) => ((asked = url), { ok: true, status: 200, json: async () => ({ account: "0.0.11720120", evm_address: "0xABCDEF0000000000000000000000000000000001" }) });
    expect(await resolveEvm("0.0.11720120", "https://m/api/v1", f)).toBe("0xabcdef0000000000000000000000000000000001");
    expect(asked).toBe("https://m/api/v1/accounts/0.0.11720120");
  });
  it("falls back to the long-zero address when there is no alias", async () => {
    expect(await resolveEvm("0.0.4660", "m", mk(200, { account: "0.0.4660", evm_address: null }))).toBe("0x0000000000000000000000000000000000001234");
    expect(longZero("0.0.1")).toBe("0x0000000000000000000000000000000000000001");
  });
  it("rejects bad ids, mirror errors and a different account", async () => {
    await expect(resolveEvm("0.0.x", "m", mk(200, {}))).rejects.toThrow(/bad account/);
    await expect(resolveEvm("0.0.5", "m", mk(404, {}))).rejects.toThrow(/404/);
    await expect(resolveEvm("0.0.5", "m", mk(200, { account: "0.0.6", evm_address: "0x" + "1".repeat(40) }))).rejects.toThrow(/different/);
  });
});
