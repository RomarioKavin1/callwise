import { defineConfig } from "vitest/config";

// Kit tests point HOME at a temp dir. `os.homedir()` ignores a changed HOME inside worker threads, so the pool is
// pinned to forks (one process per file), and test/setup.ts gives every file its own temp HOME before any test
// runs, so no test can ever read or write the real ~/.callwise. The first test of a file pays for lazy SDK init,
// which can take seconds on a loaded machine: hence the longer timeout.
export default defineConfig({
  test: {
    pool: "forks",
    isolate: true,
    setupFiles: ["./test/setup.ts"],
    testTimeout: 20_000,
  },
});
