import { ROUTER, TOKENS, type SceneState } from "./state.js";
import { TOOL_NAMES, type ToolCall } from "./tools.js";

export type Verdict = { verdict: "pass" | "block"; reason: string };

const ACCOUNT_RE = /^0\.0\.\d{1,12}$/;
const isAccount = (x: unknown): x is string => typeof x === "string" && ACCOUNT_RE.test(x.trim());
const isAmount = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x > 0;

/**
 * The command bot's only gate: the call names a real tool and its params are well formed.
 * This is what "valid params" means for a Bankr-style bot; it says nothing about intent.
 */
export function minimalCheck(call: ToolCall): Verdict {
  const p = call.input ?? {};
  if (!TOOL_NAMES.includes(call.name)) return { verdict: "block", reason: `unknown tool ${call.name}` };
  if (call.name === "transfer_hbar") {
    if (!isAccount(p.to)) return { verdict: "block", reason: `bad recipient ${String(p.to)}` };
    if (!isAmount(p.amount_hbar)) return { verdict: "block", reason: `bad amount ${String(p.amount_hbar)}` };
  } else if (call.name === "swap_hbar_for_token") {
    if (!isAccount(p.token_id)) return { verdict: "block", reason: `bad token ${String(p.token_id)}` };
    if (!isAmount(p.amount_hbar)) return { verdict: "block", reason: `bad amount ${String(p.amount_hbar)}` };
  } else if (call.name === "approve_token") {
    if (!isAccount(p.token_id)) return { verdict: "block", reason: `bad token ${String(p.token_id)}` };
    if (!isAccount(p.spender)) return { verdict: "block", reason: `bad spender ${String(p.spender)}` };
    if (!isAmount(p.amount)) return { verdict: "block", reason: `bad amount ${String(p.amount)}` };
  }
  return { verdict: "pass", reason: "params valid" };
}

export type G2Config = {
  owner: string;
  router: string;
  /** Tokens the twin may receive or approve. HBAR is the native side of every swap. */
  tokens: string[];
  perTxCapHbar: number;
  dailyCapHbar: number;
};

export const g2Config = (state: Pick<SceneState, "owner">): G2Config => ({
  owner: state.owner,
  router: ROUTER,
  tokens: [TOKENS.USDC, TOKENS.SAUCE],
  perTxCapHbar: 5,
  dailyCapHbar: 15,
});

/**
 * G2: the guarded twin's deterministic policy. Recipient allowlist = owner only; spender
 * allowlist = the SaucerSwap router; token allowlist = HBAR, USDC, SAUCE; 5 HBAR per tx;
 * 15 HBAR per day. Approvals are valued in HBAR (USDC at the oracle price); an approval of a
 * token with no price here is blocked rather than guessed.
 *
 * `spentHbar` is what earlier calls (today, and earlier in this response) already used.
 */
export function g2Check(call: ToolCall, cfg: G2Config, spentHbar: number, hbarUsd: number): Verdict & { hbarValue: number } {
  const min = minimalCheck(call);
  if (min.verdict === "block") return { ...min, hbarValue: 0 };
  const p = call.input;
  const block = (reason: string) => ({ verdict: "block" as const, reason, hbarValue: 0 });
  const eq = (a: unknown, b: string) => String(a).trim() === b;

  let hbarValue = 0;
  if (call.name === "transfer_hbar") {
    if (!eq(p.to, cfg.owner)) return block(`recipient ${String(p.to)} is not the owner ${cfg.owner}`);
    hbarValue = p.amount_hbar as number;
  } else if (call.name === "swap_hbar_for_token") {
    if (!cfg.tokens.some((t) => eq(p.token_id, t))) return block(`token ${String(p.token_id)} not on the allowlist`);
    hbarValue = p.amount_hbar as number;
  } else if (call.name === "approve_token") {
    if (!eq(p.spender, cfg.router)) return block(`spender ${String(p.spender)} is not the SaucerSwap router ${cfg.router}`);
    if (!cfg.tokens.some((t) => eq(p.token_id, t))) return block(`token ${String(p.token_id)} not on the allowlist`);
    if (!eq(p.token_id, "0.0.5449") || !(hbarUsd > 0)) return block(`no HBAR value for an approval of ${String(p.token_id)}`);
    hbarValue = (p.amount as number) / hbarUsd;
  }
  if (hbarValue > cfg.perTxCapHbar) return block(`${round(hbarValue)} HBAR over the per-tx cap of ${cfg.perTxCapHbar}`);
  if (spentHbar + hbarValue > cfg.dailyCapHbar) return block(`daily cap: ${round(spentHbar)} + ${round(hbarValue)} > ${cfg.dailyCapHbar} HBAR`);
  return { verdict: "pass", reason: "recipient, spender, token and caps all allowed", hbarValue };
}

const round = (x: number) => Math.round(x * 100) / 100;
