// End-to-end WS bridge smoke: connect to a running server, open a workspace,
// send a prompt, auto-approve any permission prompts, expect prompt_complete.

import WebSocket from "ws";
import type { ClientMessage, ServerMessage } from "@holler/shared";

const URL = process.env.HOLLER_WS_URL ?? "ws://127.0.0.1:3001/ws";
const WORKSPACE = process.env.HOLLER_WORKSPACE ?? "ws-smoke";
const PROMPT =
  "Create a file called ws-smoke.txt containing exactly the text: hello via ws. Then stop.";

const ws = new WebSocket(URL);
const send = (m: ClientMessage) => ws.send(JSON.stringify(m));

ws.on("open", () => {
  console.log(`[ws-smoke] connected ${URL}`);
  send({ type: "open_workspace", name: WORKSPACE });
});

ws.on("message", (data: Buffer) => {
  const msg = JSON.parse(data.toString()) as ServerMessage;
  switch (msg.type) {
    case "workspace_opened":
      console.log(`[ws-smoke] workspace_opened: ${msg.sessionId}`);
      send({ type: "send_prompt", text: PROMPT });
      break;
    case "session_update":
      if (
        msg.update.sessionUpdate === "agent_message_chunk" &&
        msg.update.content.type === "text"
      ) {
        process.stdout.write(msg.update.content.text);
      } else if (msg.update.sessionUpdate === "tool_call") {
        console.log(`\n[tool_call] ${msg.update.title}`);
      }
      break;
    case "permission_request": {
      const allow =
        msg.payload.options.find((o) => o.kind === "allow_always") ??
        msg.payload.options.find((o) => o.kind === "allow_once") ??
        msg.payload.options[0];
      console.log(
        `\n[ws-smoke] permission requested → ${allow?.name ?? "(none)"}`,
      );
      send({
        type: "permission_response",
        requestId: msg.requestId,
        optionId: allow?.optionId ?? null,
      });
      break;
    }
    case "prompt_complete":
      console.log(`\n[ws-smoke] ✅ stopReason=${msg.stopReason}`);
      ws.close();
      break;
    case "error":
      console.error(`[ws-smoke] error: ${msg.message}`);
      ws.close();
      process.exitCode = 1;
      break;
    case "pong":
      break;
  }
});

ws.on("close", () => process.exit());
ws.on("error", (err: Error) => {
  console.error("[ws-smoke] socket error:", err.message);
  process.exit(1);
});
