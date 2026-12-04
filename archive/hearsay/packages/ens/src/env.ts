// Loads the repo's .env without printing anything, and edits single lines in it.
// The .env is found by walking up from this package (works from git worktrees too),
// or set HEARSAY_ENV_FILE to an absolute path.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export function findEnvFile(): string {
  const override = process.env.HEARSAY_ENV_FILE;
  if (override) return resolve(override);
  let dir = here;
  for (;;) {
    const candidate = join(dir, ".env");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) throw new Error("no .env found above packages/ens (set HEARSAY_ENV_FILE)");
    dir = parent;
  }
}

export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

let loaded = false;
/** Merge .env into process.env (existing process.env values win). */
export function loadEnv(): Record<string, string> {
  if (!loaded) {
    let file: string | null = null;
    try {
      file = findEnvFile();
    } catch (e) {
      // No .env file (e.g. in the container, where docker passes the variables in): use process.env as is.
      if (!process.env.ENS_NAME && !process.env.SEPOLIA_RPC) throw e;
    }
    const vars = file ? parseEnv(readFileSync(file, "utf8")) : {};
    for (const [k, v] of Object.entries(vars)) {
      if (process.env[k] === undefined || process.env[k] === "") process.env[k] = v;
    }
    loaded = true;
  }
  return process.env as Record<string, string>;
}

export function env(key: string, required = true): string {
  loadEnv();
  const v = process.env[key] ?? "";
  if (required && !v) throw new Error(`missing ${key} in .env`);
  return v;
}

/** Replace (or append) exactly one KEY=value line in the .env. Never logs the value. */
export function setEnvLine(key: string, value: string): void {
  const file = findEnvFile();
  const lines = readFileSync(file, "utf8").split("\n");
  const idx = lines.findIndex((l) => l.startsWith(`${key}=`));
  if (idx >= 0) lines[idx] = `${key}=${value}`;
  else {
    if (lines.length && lines[lines.length - 1] === "") lines.splice(lines.length - 1, 0, `${key}=${value}`);
    else lines.push(`${key}=${value}`);
  }
  writeFileSync(file, lines.join("\n"));
  process.env[key] = value;
}
