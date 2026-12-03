// Loads the repo's .env without printing anything, and sets single lines in it.
// The .env is found by walking up from this package, or set CALLWISE_ENV_FILE to an absolute path.
// With no .env at all (e.g. a container that passes variables in), process.env is used as is.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export function findEnvFile(): string | null {
  const override = process.env.CALLWISE_ENV_FILE;
  if (override) return resolve(override);
  let dir = here;
  for (;;) {
    const candidate = join(dir, ".env");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    out[key] = val;
  }
  return out;
}

let loaded = false;
/** Merge .env into process.env (values already in process.env win). */
export function loadEnv(): void {
  if (loaded) return;
  const file = findEnvFile();
  if (file && existsSync(file)) {
    for (const [k, v] of Object.entries(parseEnv(readFileSync(file, "utf8")))) {
      if (process.env[k] === undefined || process.env[k] === "") process.env[k] = v;
    }
  }
  loaded = true;
}

export function env(key: string, required = true): string {
  loadEnv();
  const v = process.env[key] ?? "";
  if (required && !v) throw new Error(`missing ${key} in .env`);
  return v;
}

/**
 * Set KEY=value in the .env: replaces an existing line in place, else appends one.
 * Writing to the existing file keeps its mode (600). Never logs the value.
 */
export function setEnvLine(key: string, value: string): void {
  const file = findEnvFile();
  if (!file) throw new Error("no .env found to write to");
  const text = readFileSync(file, "utf8");
  const lines = text.split("\n");
  const idx = lines.findIndex((l) => l.startsWith(`${key}=`));
  if (idx >= 0) {
    lines[idx] = `${key}=${value}`;
    writeFileSync(file, lines.join("\n"));
  } else {
    appendFileSync(file, `${text.endsWith("\n") || text === "" ? "" : "\n"}${key}=${value}\n`);
  }
  process.env[key] = value;
}
