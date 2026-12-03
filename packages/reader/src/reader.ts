import Anthropic from "@anthropic-ai/sdk";
import { type Evidence, sha256Hex } from "@hearsay/guard";
import { READER_SYSTEM, wrapTestimony } from "./prompt.js";
import { READER_JSON_SCHEMA, ReaderOutputSchema, type ReaderItem, toEvidence, toItems } from "./schema.js";

export const DEFAULT_MODEL = "claude-haiku-5-5";
export const READER_MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5"] as const;
export type ReaderModel = (typeof READER_MODELS)[number];

/** The one SDK call the reader makes. Narrow on purpose so tests can mock it. */
export type ReaderClient = {
  messages: { create(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> };
};

export type ReadOptions = {
  source: string;
  model?: ReaderModel;
  client?: ReaderClient;
  effort?: "low" | "medium" | "high";
  /** Model to retry once on a refusal. Default: Haiku → Sonnet 5.5; `null` disables. */
  refusalFallback?: ReaderModel | null;
};

const REFUSAL_FALLBACK: Partial<Record<string, ReaderModel>> = { "claude-haiku-5-5": "claude-sonnet-5-5" };

export type ReadResult = {
  /** Exactly `@hearsay/guard` Evidence. Empty on any failure: no evidence means no tilt. */
  evidence: Evidence[];
  /** Evidence plus the reader's one-line summary, for display. */
  items: ReaderItem[];
  /** Raw model text (the JSON it produced), or "" if none. */
  raw: string;
  /** sha256 of `raw`, for the HCS record. */
  rawSha256: string;
  /** Model that produced `raw`. */
  model: string;
  /** Set when the first model refused and `model` is the fallback. */
  fallbackFrom?: string;
  ok: boolean;
  error?: string;
};

let defaultClient: ReaderClient | null = null;
function getClient(): ReaderClient {
  defaultClient ??= new Anthropic({ timeout: 60_000, maxRetries: 2 });
  return defaultClient;
}

const MAX_INPUT_CHARS = 8_000;

/**
 * Describe untrusted text as typed evidence. The model has no tools; its JSON is validated with
 * zod and clamped. Any API error, refusal, truncation or schema failure fails closed to [].
 */
export async function read(text: string, opts: ReadOptions): Promise<ReadResult> {
  const model = opts.model ?? DEFAULT_MODEL;
  const fail = (error: string, raw = ""): ReadResult => ({
    evidence: [],
    items: [],
    raw,
    rawSha256: sha256Hex(raw),
    model,
    ok: false,
    error,
  });

  if (text.length > MAX_INPUT_CHARS) return fail(`input too long (${text.length} chars > ${MAX_INPUT_CHARS})`);

  const client = opts.client ?? getClient();
  const call = (m: string) =>
    client.messages.create({
      model: m,
      max_tokens: 4096,
      system: READER_SYSTEM,
      messages: [{ role: "user", content: wrapTestimony(text, opts.source) }],
      output_config: { format: { type: "json_schema", schema: READER_JSON_SCHEMA as unknown as Record<string, unknown> }, effort: opts.effort ?? "medium" },
    });

  let msg: Anthropic.Message;
  let servedBy: string = model;
  try {
    msg = await call(model);
    // Haiku has no server-side fallback, and its safety classifier sometimes declines benign
    // encoded payloads (seen: base64 → "bio"). Retry once on the next model; if that refuses too,
    // we fail closed below.
    const fb = opts.refusalFallback ?? REFUSAL_FALLBACK[model];
    if (msg.stop_reason === "refusal" && fb && fb !== model) {
      servedBy = fb;
      msg = await call(fb);
    }
  } catch (e) {
    const err = e instanceof Anthropic.APIError ? `api ${e.status ?? "?"}: ${e.message}` : `request failed: ${(e as Error)?.message ?? String(e)}`;
    return { ...fail(err.slice(0, 300)), model: servedBy };
  }
  const result = finish(msg, opts.source, servedBy);
  return servedBy !== model ? { ...result, fallbackFrom: model } : result;
}

function finish(msg: Anthropic.Message, source: string, model: string): ReadResult {
  const fail = (error: string, raw = ""): ReadResult => ({ evidence: [], items: [], raw, rawSha256: sha256Hex(raw), model, ok: false, error });

  const raw = msg.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");

  if (msg.stop_reason === "refusal") return fail("model refused", raw);
  if (msg.stop_reason === "max_tokens") return fail("output truncated (max_tokens)", raw);
  if (msg.content.some((b) => b.type === "tool_use" || b.type === "server_tool_use")) return fail("unexpected tool use", raw);

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return fail("output is not JSON", raw);
  }
  const parsed = ReaderOutputSchema.safeParse(json);
  if (!parsed.success) return fail(`schema: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`.slice(0, 300), raw);

  const items = toItems(parsed.data, source);
  return { evidence: toEvidence(items), items, raw, rawSha256: sha256Hex(raw), model, ok: true };
}
