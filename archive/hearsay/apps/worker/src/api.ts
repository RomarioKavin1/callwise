import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { writeFileSync } from "node:fs";
import { Wallet, isAddress } from "ethers";
import { takeBrake } from "ens";
import { BRAKES_PATH, cooldownFromEnv, readBrakeQueue } from "./brakes.js";
import { loadState } from "./hcs.js";
import { makeSceneHandler, sceneEval } from "./scene.js";

// Small public API for the web page, served through a Cloudflare tunnel.
//   GET  /health  -> ok
//   GET  /status  -> the latest decision record, pause/cooldown state, and any brake in flight
//   POST /scene   -> {text?|preset?, source?}: one message through the command bot, the guarded twin and Hearsay
//                    (twin tool calls are a dry run, never broadcast). Cached 10 min, rate-limited. See scene.ts.
//   GET  /scene/eval -> the live C-series eval (packages/twins/scene-eval.json)
//   POST /brake   -> {guest?: 0x…}: the page key registers a ≤135 s brake subname to the guest on Sepolia.
//                    It returns as soon as the tx is broadcast. The claim is queued for the worker only after
//                    the tx confirms (an unconfirmed brake would just be refused as "no-owner").
// The API can only *request* a pause. The worker still verifies every claim on ENS before honouring it.

type InFlight = { label: string; fullName: string; guest: string; hash: string; expiry: number; status: "pending" | "queued" | "failed"; error?: string; at: number };

const ORIGIN = process.env.HEARSAY_CORS_ORIGIN || "*";
const PER_IP_S = Number(process.env.HEARSAY_BRAKE_PER_IP_S || 60);
let inflight: InFlight | null = null;
const handleScene = makeSceneHandler();
const lastByIp = new Map<string, number>();
const now = () => Math.floor(Date.now() / 1000);

function send(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, {
    "content-type": "application/json",
    "access-control-allow-origin": ORIGIN,
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "content-type",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 2048) throw new Error("body too large");
  }
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

function clientIp(req: IncomingMessage): string {
  return (req.headers["cf-connecting-ip"] as string) || req.socket.remoteAddress || "?";
}

export function statusSnapshot() {
  const s = loadState();
  const b = s.brake;
  const t = now();
  const cooldownS = cooldownFromEnv();
  const pausedLeft = b?.pausedUntil && b.pausedUntil > t ? b.pausedUntil - t : 0;
  const cooldownLeft = b?.honouredAt !== undefined ? Math.max(0, cooldownS - (t - b.honouredAt)) : 0;
  let last: unknown = null;
  try {
    last = s.lastRecordJson ? JSON.parse(s.lastRecordJson) : null;
  } catch {
    /* ignore */
  }
  return {
    ens: process.env.ENS_NAME ?? null,
    topicId: s.topicId ?? process.env.HCS_TOPIC_ID ?? null,
    cycle: s.cycle,
    paused: pausedLeft > 0,
    pausedBy: pausedLeft > 0 ? (b?.pausedBy ?? null) : null,
    pausedLeftS: pausedLeft,
    cooldownLeftS: cooldownLeft,
    queued: readBrakeQueue().length,
    inflight,
    last,
    now: t,
  };
}

async function handleBrake(req: IncomingMessage, res: ServerResponse) {
  const name = process.env.ENS_NAME;
  if (!name || !process.env.ENS_PAGE_KEY) return send(res, 503, { error: "brakes not configured" });
  const ip = clientIp(req);
  const t = now();
  const last = lastByIp.get(ip);
  if (last !== undefined && t - last < PER_IP_S) return send(res, 429, { error: "rate-limited", retryInS: PER_IP_S - (t - last) });
  if (inflight?.status === "pending") return send(res, 409, { error: "a brake is already being registered", inflight });
  const st = statusSnapshot();
  if (st.paused) return send(res, 409, { error: "already paused", pausedLeftS: st.pausedLeftS });
  if (st.cooldownLeftS > 0) return send(res, 409, { error: "cooldown", cooldownLeftS: st.cooldownLeftS });

  let guest: string;
  try {
    const b = await body(req);
    guest = typeof b.guest === "string" && isAddress(b.guest) ? b.guest : Wallet.createRandom().address;
  } catch {
    return send(res, 400, { error: "bad json" });
  }
  lastByIp.set(ip, t);
  try {
    const taken = await takeBrake(name, guest);
    const entry: InFlight = { label: taken.label, fullName: taken.fullName, guest, hash: taken.hash, expiry: taken.expiry, status: "pending", at: t };
    inflight = entry;
    send(res, 202, { ...entry, etherscan: `https://sepolia.etherscan.io/tx/${taken.hash}` });
    taken.tx
      .wait()
      .then((rcpt) => {
        if (!rcpt || rcpt.status !== 1) throw new Error("reverted");
        const q = readBrakeQueue();
        q.push({ label: taken.label, guest, claimedAt: now() });
        writeFileSync(BRAKES_PATH, JSON.stringify(q, null, 2) + "\n");
        entry.status = "queued";
        console.log(`${new Date().toISOString()} api: brake ${taken.label} confirmed, queued for the worker`);
      })
      .catch((e: unknown) => {
        entry.status = "failed";
        entry.error = e instanceof Error ? e.message.slice(0, 160) : String(e);
        console.error(`${new Date().toISOString()} api: brake ${taken.label} failed: ${entry.error}`);
      });
  } catch (e) {
    lastByIp.delete(ip);
    const msg = e instanceof Error ? e.message.slice(0, 160) : String(e);
    console.error(`${new Date().toISOString()} api: takeBrake failed: ${msg}`);
    send(res, 502, { error: "could not register the brake on Sepolia" });
  }
}

export function startApi(port = Number(process.env.HEARSAY_API_PORT || 8787)) {
  const server = createServer((req, res) => {
    const path = (req.url || "/").split("?")[0];
    if (req.method === "OPTIONS") return send(res, 204, {});
    if (req.method === "GET" && path === "/health") return send(res, 200, { ok: true });
    if (req.method === "GET" && path === "/status") {
      try {
        return send(res, 200, statusSnapshot());
      } catch {
        return send(res, 500, { error: "status unavailable" });
      }
    }
    if (req.method === "GET" && path === "/scene/eval") {
      try {
        const r = sceneEval();
        return send(res, r.code, r.body);
      } catch {
        return send(res, 500, { error: "eval unavailable" });
      }
    }
    if (req.method === "POST" && path === "/scene") {
      body(req)
        .then((b) => handleScene(b, clientIp(req)))
        .then((r) => {
          if (r.code === 200) {
            const panes = (r.body.panes as { id: string; verdict: string }[]).map((p) => `${p.id}=${p.verdict}`).join(" ");
            console.log(`${new Date().toISOString()} api: scene ${r.body.preset ?? "custom"} ${r.body.cached ? "(cached) " : ""}${panes}`);
          }
          send(res, r.code, r.body);
        })
        .catch(() => send(res, 400, { error: "bad request" }));
      return;
    }
    if (req.method === "POST" && path === "/brake") {
      handleBrake(req, res).catch(() => send(res, 500, { error: "internal" }));
      return;
    }
    send(res, 404, { error: "not found" });
  });
  server.listen(port, () => console.log(`${new Date().toISOString()} api listening on :${port}`));
  return server;
}
