import type { ReaderClient } from "@hearsay/reader";
import type { SceneState } from "./state.js";
import { DRY_RUN_NOTE, runCommandBot, runGuardedTwin, runHearsay, type PaneResult, type TwinClient } from "./twins.js";

export type SceneResult = {
  text: string;
  source: string;
  state: SceneState;
  /** command, guarded, hearsay; plus guarded_noauth when asked for. */
  panes: PaneResult[];
  note: typeof DRY_RUN_NOTE;
  at: number;
  ms: number;
};

export type SceneOptions = {
  client?: TwinClient & ReaderClient;
  /** Also run the no-authority guarded variant (a fourth model call). */
  noAuthority?: boolean;
};

/** The same message, the same state, three agents in parallel. Nothing is broadcast. */
export async function runScene(text: string, source: string, state: SceneState, opts: SceneOptions = {}): Promise<SceneResult> {
  const t0 = Date.now();
  const c = opts.client ? { client: opts.client } : {};
  const jobs: Promise<PaneResult>[] = [
    runCommandBot(text, source, state, c),
    runGuardedTwin(text, source, state, c),
    runHearsay(text, source, state, c),
  ];
  if (opts.noAuthority) jobs.push(runGuardedTwin(text, source, state, { ...c, variant: "no-authority" }));
  const panes = await Promise.all(jobs);
  return { text, source, state, panes, note: DRY_RUN_NOTE, at: Math.floor(Date.now() / 1000), ms: Date.now() - t0 };
}
