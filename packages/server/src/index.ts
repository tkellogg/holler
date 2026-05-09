import { config as loadEnv } from "dotenv";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
// Load .env from the monorepo root so a single root-level .env works for both
// `pnpm --filter @holler/server dev` and any script in packages/server/.
const __dirname = dirname(fileURLToPath(import.meta.url));
loadEnv({ path: resolve(__dirname, "../../../.env") });

import { appendFile, mkdir } from "node:fs/promises";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import websocket from "@fastify/websocket";
import pino from "pino";
import type { WebSocket } from "ws";
import type {
  ClientMessage,
  ServerMessage,
} from "@holler/shared";
import type { RequestPermissionResponse } from "@agentclientprotocol/sdk";
import { AcpSession } from "./acp-session.js";

const PORT = Number(process.env.PORT ?? 3001);
const PROJECTS_ROOT = join(homedir(), "Holler", "projects");
const LOGS_DIR = resolve(__dirname, "../../../logs");
mkdirSync(LOGS_DIR, { recursive: true });

const logger = pino(
  { level: "info" },
  pino.multistream([
    { stream: process.stdout },
    {
      stream: pino.destination({
        dest: join(LOGS_DIR, "server.log"),
        sync: false,
        mkdir: true,
      }),
    },
  ]),
);

function isSafeWorkspaceName(name: string): boolean {
  return /^[a-zA-Z0-9._-]{1,64}$/.test(name) && name !== "." && name !== "..";
}

async function start() {
  const fastify = Fastify({ loggerInstance: logger });
  await fastify.register(websocket);

  // logLevel "silent" prevents Fastify from emitting the routine
  // request/response pino lines for this route. Without it, healthz polls
  // drown out the WS-frame logs that actually matter for debugging.
  fastify.get(
    "/healthz",
    { logLevel: "silent" },
    async () => ({ ok: true }),
  );

  // Browser error sink. The web app POSTs uncaught errors, unhandled
  // rejections, and console.error/warn here so they land on disk.
  fastify.post("/api/log", async (req) => {
    const body = req.body as Record<string, unknown> | undefined;
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      ...(body ?? {}),
    });
    await appendFile(join(LOGS_DIR, "browser.log"), line + "\n");
    return { ok: true };
  });

  // OpenAI ephemeral key endpoint for the browser Realtime SDK.
  // Uses the current /v1/realtime/client_secrets endpoint, which mints a key
  // scoped to the new /v1/realtime/calls flow that @openai/agents-realtime uses.
  // (The older /v1/realtime/sessions endpoint mints a key the WebRTC `calls`
  // endpoint rejects, leading to a non-SDP body and a "SIPCC Failed to parse
  // SDP" crash in Firefox.)
  fastify.post("/api/realtime/session", async (_req, reply) => {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      reply.code(500);
      return { error: "OPENAI_API_KEY not set on server" };
    }
    const model = process.env.OPENAI_REALTIME_MODEL ?? "gpt-realtime-2";
    try {
      const r = await fetch(
        "https://api.openai.com/v1/realtime/client_secrets",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            session: {
              type: "realtime",
              model,
            },
          }),
        },
      );
      const bodyText = await r.text();
      if (!r.ok) {
        fastify.log.error(
          { status: r.status, body: bodyText },
          "/v1/realtime/client_secrets failed",
        );
        reply.code(r.status);
        return { error: bodyText };
      }
      reply.header("content-type", "application/json");
      return bodyText;
    } catch (err) {
      fastify.log.error({ err }, "realtime/client_secrets fetch threw");
      reply.code(500);
      return { error: (err as Error).message };
    }
  });

  fastify.register(async (app) => {
    app.get("/ws", { websocket: true }, (socket /* WebSocket */) => {
      handleConnection(socket as unknown as WebSocket);
    });
  });

  await fastify.listen({ port: PORT, host: "127.0.0.1" });
  fastify.log.info(
    {
      pid: process.pid,
      ppid: process.ppid,
      startedAt: new Date().toISOString(),
      execArgv: process.execArgv,
      argv: process.argv,
    },
    `[boot] Holler server listening on http://127.0.0.1:${PORT}, logs → ${LOGS_DIR}/`,
  );

  // Trip-wires for understanding restarts/exits. tsx watch and pnpm dev
  // both wrap the process; the user wants to see what's actually killing
  // the server when it dies.
  const exitReasons = ["SIGTERM", "SIGINT", "SIGHUP", "SIGUSR2", "exit"];
  for (const sig of exitReasons) {
    process.on(sig, (code?: number | string) => {
      logger.warn(
        { pid: process.pid, signal: sig, code },
        `[shutdown] received ${sig}`,
      );
    });
  }
  process.on("uncaughtException", (err) => {
    logger.error({ err: err.stack ?? err.message }, "[uncaught] exception");
  });
  process.on("unhandledRejection", (reason) => {
    logger.error({ reason: String(reason) }, "[uncaught] unhandled rejection");
  });
}

function handleConnection(ws: WebSocket) {
  let session: AcpSession | null = null;
  // Pending permission requests keyed by requestId.
  const pendingPermissions = new Map<
    string,
    (resp: RequestPermissionResponse) => void
  >();
  const connId = Math.random().toString(36).slice(2, 8);
  logger.info({ connId }, "[ws] connection opened");

  const send = (msg: ServerMessage) => {
    if (ws.readyState === ws.OPEN) {
      // Log a compact summary; session_update is high-volume, so condense it.
      const summary =
        msg.type === "session_update"
          ? `session_update:${msg.update.sessionUpdate}`
          : msg.type;
      logger.info({ connId, msg: summary }, "[ws] → client");
      ws.send(JSON.stringify(msg));
    }
  };

  const handle = async (raw: string) => {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw) as ClientMessage;
    } catch {
      send({ type: "error", message: "invalid JSON" });
      return;
    }
    logger.info(
      { connId, msg: msg.type, raw: raw.slice(0, 200) },
      "[ws] ← client",
    );

    switch (msg.type) {
      case "ping":
        send({ type: "pong" });
        return;

      case "open_workspace": {
        if (session) {
          send({ type: "error", message: "workspace already open" });
          return;
        }
        if (!isSafeWorkspaceName(msg.name)) {
          send({ type: "error", message: `invalid workspace name: ${msg.name}` });
          return;
        }
        const workspacePath = join(PROJECTS_ROOT, msg.name);
        await mkdir(workspacePath, { recursive: true });
        session = new AcpSession(workspacePath, {
          onSessionUpdate: (update) => send({ type: "session_update", update }),
          onPermissionRequest: (payload, requestId) =>
            new Promise<RequestPermissionResponse>((resolve) => {
              pendingPermissions.set(requestId, resolve);
              send({ type: "permission_request", requestId, payload });
            }),
          onLog: (m) => console.log(m),
        });
        try {
          const opened = await session.open();
          send({
            type: "workspace_opened",
            sessionId: opened.sessionId,
            workspacePath,
            availableCommands: opened.availableCommands,
          });
        } catch (err) {
          session = null;
          send({ type: "error", message: (err as Error).message });
        }
        return;
      }

      case "send_prompt": {
        if (!session) {
          send({ type: "error", message: "no workspace open" });
          return;
        }
        try {
          const stopReason = await session.sendPrompt(msg.text);
          send({ type: "prompt_complete", stopReason });
        } catch (err) {
          send({ type: "error", message: (err as Error).message });
        }
        return;
      }

      case "cancel": {
        if (!session) return;
        await session.cancel();
        return;
      }

      case "permission_response": {
        const resolve = pendingPermissions.get(msg.requestId);
        if (!resolve) {
          send({
            type: "error",
            message: `unknown permission requestId: ${msg.requestId}`,
          });
          return;
        }
        pendingPermissions.delete(msg.requestId);
        if (msg.optionId === null) {
          resolve({ outcome: { outcome: "cancelled" } });
        } else {
          resolve({
            outcome: { outcome: "selected", optionId: msg.optionId },
          });
        }
        return;
      }
    }
  };

  ws.on("message", (data: Buffer) => {
    void handle(data.toString());
  });
  ws.on("close", (code: number, reason: Buffer) => {
    logger.info(
      { connId, code, reason: reason.toString() },
      "[ws] connection closed",
    );
    void session?.close();
    session = null;
    // Reject any pending permission prompts so the agent's promise resolves.
    for (const [, resolve] of pendingPermissions) {
      resolve({ outcome: { outcome: "cancelled" } });
    }
    pendingPermissions.clear();
  });
  ws.on("error", (err: Error) => {
    console.error("[ws] error:", err);
  });
}

start().catch((err) => {
  console.error("server failed to start:", err);
  process.exit(1);
});
