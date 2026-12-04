import { describe, expect, it } from "vitest";
import { isWrongNonce } from "../src/escrow.ts";

describe("WRONG_NONCE detection", () => {
  it("matches hashio's rejection and ethers' nonce errors, not other failures", () => {
    const hashio = { message: "server response 400 Bad Request", info: { responseBody: '{"error":{"message":"Transaction rejected: WRONG_NONCE"}}' } };
    expect(isWrongNonce(hashio)).toBe(true);
    expect(isWrongNonce(new Error("nonce too low"))).toBe(true);
    expect(isWrongNonce(new Error("execution reverted: Full()"))).toBe(false);
    expect(isWrongNonce(undefined)).toBe(false);
  });
});
