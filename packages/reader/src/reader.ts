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
};

export type ReadResult = {
  /** Exactly `@hearsay/guard` Evidence. Empty on any failure: no evidence means no tilt. */
  evidence: Evidence[];
  /** Evidence plus the reader's one-line summary, for display. */
  items: ReaderItem[];
  /** Raw model text (the JSON it produced), or "" if none. */
  raw: string;
  /** sha256 of `raw`, for the HCS record. */
  rawSha256: string;
  model: string;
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

  let msg: Anthropic.Message;
  try {
    msg = await (opts.client ?? getClient()).messages.create({
      model,
      max_tokens: 4096,
      system: READER_SYSTEM,
      messages: [{ role: "user", content: wrapTestimony(text, opts.source) }],
      output_config: { format: { type: "json_schema", schema: READER_JSON_SCHEMA as unknown as Record<string, unknown> }, effort: opts.effort ?? "medium" },
    });
  } catch (e) {
    const err = e instanceof Anthropic.APIError ? `api ${e.status ?? "?"}: ${e.message}` : `request failed: ${(e as Error)?.message ?? String(e)}`;
    return fail(err.slice(0, 300));
  }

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

  const items = toItems(parsed.data, opts.source);
  return { evidence: toEvidence(items), items, raw, rawSha256: sha256Hex(raw), model, ok: true };
}
