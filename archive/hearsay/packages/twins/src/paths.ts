import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Where the live C-series eval is saved (and served from by GET /scene/eval). */
export const SCENE_EVAL_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "scene-eval.json");
