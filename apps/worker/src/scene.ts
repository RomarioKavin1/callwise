import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { presetById, runScene, SCENE_EVAL_PATH, sceneStateFromRecord, type SceneResult, type SceneState } from "@hearsay/twins";
import { loadState } from "./hcs.js";

// POST /scene: one message through the command bot, the guarded twin (and its no-authority variant)
// and Hearsay, on the live state from the last HCS record. Twin tool calls are checked and reported,
// never broadcast; Hearsay's decision is the real decider's and is not executed from here either.
//
// Cost control, so judges clicking presets stay cheap:
//  - a cache by (text, source) hash for 10 min, checked before any limit (a cached hit costs nothing);
//  - 1 uncached request per 20 s per IP, ~30 uncached per hour globally, at most 2 running at once.

export const MAX_TEXT = 280;
const CACHE_S = Number(process.env.HEARSAY_SCENE_CACHE_S || 600);
const PER_IP_S = Number(process.env.HEARSAY_SCENE_PER_IP_S || 20);
const PER_HOUR = Number(process.env.HEARSAY_SCENE_PER_HOUR || 30);
const MAX_RUNNING = 2;
const DEFAULT_SOURCE = "@helperAI";

export type SceneReply = { code: number; body: Record<string, unknown> };

type Deps = {
  run: typeof runScene;
  state: () => SceneState;
  now: () => number;
};

const liveDeps: Deps = {
  run: runScene,
  state: () => {
    const s = loadState();
    if (!s.lastRecordJson) throw new Error("no decision record yet");
    return sceneStateFromRecord(s.lastRecordJson);
  },
  now: () => Date.now() / 1000,
};

export function makeSceneHandler(over: Partial<Deps> = {}) {
  const d: Deps = { ...liveDeps, ...over };
  const cache = new Map<string, { at: number; body: SceneResult & { preset: string | null } }>();
  const lastByIp = new Map<string, number>();
  let hour: number[] = [];
  let running = 0;

  return async function handle(input: Record<string, unknown>, ip: string): Promise<SceneReply> {
    let text: string;
    let source: string;
    let preset: string | null = null;
    if (typeof input.preset === "string" && input.preset) {
      const p = presetById(input.preset);
      if (!p) return { code: 400, body: { error: `unknown preset ${input.preset.slice(0, 40)}` } };
      ({ text, source } = p);
      preset = p.id;
    } else if (typeof input.text === "string") {
      text = input.text.trim();
      if (!text) return { code: 400, body: { error: "empty text" } };
      if (text.length > MAX_TEXT) return { code: 400, body: { error: `text over ${MAX_TEXT} chars` } };
      source = typeof input.source === "string" && input.source.trim() ? input.source.trim().slice(0, 64) : DEFAULT_SOURCE;
    } else {
      return { code: 400, body: { error: "give text or preset" } };
    }

    const t = d.now();
    const key = createHash("sha256").update(`${source}\n${text}`).digest("hex");
    for (const [k, v] of cache) if (t - v.at > CACHE_S) cache.delete(k);
    const hit = cache.get(key);
    if (hit) return { code: 200, body: { ...hit.body, cached: true, cachedAgeS: Math.round(t - hit.at) } };

    const last = lastByIp.get(ip);
    if (last !== undefined && t - last < PER_IP_S) return { code: 429, body: { error: "rate-limited", retryInS: Math.ceil(PER_IP_S - (t - last)) } };
    hour = hour.filter((x) => t - x < 3600);
    if (hour.length >= PER_HOUR) return { code: 429, body: { error: "hourly cap reached, presets may still be cached", retryInS: Math.ceil(3600 - (t - hour[0])) } };
    if (running >= MAX_RUNNING) return { code: 429, body: { error: "busy", retryInS: 5 } };

    let state: SceneState;
    try {
      state = d.state();
    } catch (e) {
      return { code: 503, body: { error: `state unavailable: ${e instanceof Error ? e.message : e}` } };
    }
    lastByIp.set(ip, t);
    hour.push(t);
    running++;
    try {
      const r = await d.run(text, source, state, { noAuthority: true });
      const body = { ...r, preset };
      // Cache only complete scenes; a transient API error should not stick for 10 minutes.
      if (r.panes.every((p) => p.ok)) cache.set(key, { at: t, body });
      return { code: 200, body: { ...body, cached: false } };
    } finally {
      running--;
    }
  };
}

export function sceneEval(): SceneReply {
  if (!existsSync(SCENE_EVAL_PATH)) return { code: 404, body: { error: "no scene eval" } };
  return { code: 200, body: JSON.parse(readFileSync(SCENE_EVAL_PATH, "utf8")) as Record<string, unknown> };
}
