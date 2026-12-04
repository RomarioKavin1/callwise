import "server-only";
import raw from "../../../packages/twins/scene-eval.json";
import { toSceneEval, type SceneEval } from "./scene";

// Build-time copy of the live C-series eval. The page also refreshes it from GET /scene/eval.
export function sceneEvalDigest(): SceneEval | null {
  return toSceneEval(raw as unknown as Record<string, unknown>);
}
