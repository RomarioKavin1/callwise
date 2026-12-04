// Runs before every kit test file: a private temp HOME, and no inherited CALLWISE_* paths or credentials, so a test
// can never touch the real ~/.callwise (wallet, receipts, spend cap) or spend from a real account.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

const home = mkdtempSync(join(tmpdir(), "cw-kit-home-"));
process.env.HOME = home;
for (const k of ["CALLWISE_HOME", "CALLWISE_SELLER_FILE", "CALLWISE_MAX_SPEND", "HEDERA_ACCOUNT_ID", "HEDERA_PRIVATE_KEY"]) delete process.env[k];
afterAll(() => rmSync(home, { recursive: true, force: true }));
