// WebSocket message protocol between Holler browser and server.
// All messages are JSON. The `type` field discriminates the variant.
//
// "Update" types from ACP are passed through opaquely — we don't re-type
// them here; the browser depends on @agentclientprotocol/sdk types directly.

import type {
  RequestPermissionRequest,
  SessionNotification,
} from "@agentclientprotocol/sdk";

// ───────────────── client → server ─────────────────

export type ClientMessage =
  | { type: "open_workspace"; name: string }
  | { type: "send_prompt"; text: string }
  | { type: "cancel" }
  | {
      type: "permission_response";
      requestId: string;
      // optionId is the agent-supplied option chosen, or null to cancel.
      optionId: string | null;
    }
  | { type: "ping" };

// ───────────────── server → client ─────────────────

export type ServerMessage =
  | {
      type: "workspace_opened";
      sessionId: string;
      workspacePath: string;
      availableCommands?: string[];
    }
  | {
      type: "session_update";
      update: SessionNotification["update"];
    }
  | {
      type: "permission_request";
      requestId: string;
      // The ACP request payload, forwarded as-is so the UI has full context.
      payload: RequestPermissionRequest;
    }
  | {
      type: "prompt_complete";
      stopReason: string;
    }
  | { type: "error"; message: string }
  | { type: "pong" };
