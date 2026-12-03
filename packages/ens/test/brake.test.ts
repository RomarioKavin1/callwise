import { test } from "node:test";
import assert from "node:assert/strict";
import { ZeroAddress } from "ethers";
import { evaluateBrake, type BrakeFacts } from "../src/brake.ts";
import { BRAKE_MAX_TTL } from "../src/config.ts";

const NOW = 1_800_000_000;
const GUEST = "0x1111111111111111111111111111111111111111";
const LABEL = "g-abc123";
const facts = (over: Partial<BrakeFacts> = {}): BrakeFacts => ({
  owner: GUEST,
  expiry: BigInt(NOW + 120),
  tokenRoles: 0n,
  rootRoles: 0n,
  ...over,
});

test("valid brake: owner set, ttl in (0, MAX], no roles", () => {
  assert.deepEqual(evaluateBrake(LABEL, facts(), NOW), { ok: true, reason: "ok", ttl: 120 });
});

test("ttl exactly MAX is accepted; MAX+1 is rejected", () => {
  assert.equal(evaluateBrake(LABEL, facts({ expiry: BigInt(NOW + BRAKE_MAX_TTL) }), NOW).ok, true);
  const v = evaluateBrake(LABEL, facts({ expiry: BigInt(NOW + BRAKE_MAX_TTL + 1) }), NOW);
  assert.equal(v.ok, false);
  assert.equal(v.reason, "ttl-too-long");
});

test("1-day brake is rejected", () => {
  const v = evaluateBrake(LABEL, facts({ expiry: BigInt(NOW + 86_400) }), NOW);
  assert.deepEqual(v, { ok: false, reason: "ttl-too-long", ttl: 86_400 });
});

test("expired (ttl <= 0) is rejected even if an owner is reported", () => {
  assert.equal(evaluateBrake(LABEL, facts({ expiry: BigInt(NOW) }), NOW).reason, "expired");
  assert.equal(evaluateBrake(LABEL, facts({ expiry: BigInt(NOW - 5) }), NOW).reason, "expired");
});

test("zero owner (findOwner after expiry / never registered) is rejected", () => {
  assert.equal(evaluateBrake(LABEL, facts({ owner: ZeroAddress }), NOW).reason, "no-owner");
  assert.equal(evaluateBrake(LABEL, facts({ owner: "" }), NOW).reason, "no-owner");
});

test("guest holding any token role (e.g. ROLE_RENEW) is rejected", () => {
  const v = evaluateBrake(LABEL, facts({ tokenRoles: 1n << 16n }), NOW);
  assert.equal(v.ok, false);
  assert.equal(v.reason, "guest-has-token-roles");
});

test("guest holding root roles on the brake registry is rejected", () => {
  assert.equal(evaluateBrake(LABEL, facts({ rootRoles: 1n }), NOW).reason, "guest-has-root-roles");
});

test("replayed label is rejected", () => {
  const used = new Set([LABEL]);
  assert.equal(evaluateBrake(LABEL, facts(), NOW, used).reason, "replay");
  assert.equal(evaluateBrake("g-other1", facts(), NOW, used).ok, true);
});

test("malformed labels are rejected", () => {
  for (const l of ["", "brake", "g-", "G-ABC123", "g-abc.def", "x-abc123", "g-" + "a".repeat(40)]) {
    assert.equal(evaluateBrake(l, facts(), NOW).reason, "bad-label", l);
  }
});

test("fractional now is floored", () => {
  assert.equal(evaluateBrake(LABEL, facts(), NOW + 0.9).ttl, 120);
});
