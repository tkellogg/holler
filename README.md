# Holler

> Vibe-code by voice. A web app where you talk to a Realtime voice agent that drives a CLI coding agent (Claude Code or Codex) over the [Agent Client Protocol](https://agentclientprotocol.com), with a live iframe preview of whatever it's building.

```
You ──speech──► gpt-realtime ──tools──► Holler backend ──ACP/stdio──► Claude / Codex
                                              │                            │
                                              └──── live updates ──────────┘
                                                          │
                                                          ▼
                                                   sidebar transcript
                                                   + iframe preview
```

The voice agent picks a project name, opens a workspace at `~/Holler/projects/<name>/`, sends prompts to the coding agent, narrates progress, approves permission requests on your behalf, and points the iframe at whatever dev server the project spins up — all while you keep talking.

## How it works

- **Voice agent (browser)** — `@openai/agents/realtime` over WebRTC, model `gpt-realtime-2`. Tools: `open_workspace`, `send_prompt`, `add_to_queue`, `clear_queue`, `stop`, `approve_permission`, `reject_permission`, `set_preview_url`, `get_status`, `get_recent_activity`, `system_message`.
- **Backend (Node + Fastify + ws)** — bridges a single browser WebSocket to one ACP session. Spawns `@agentclientprotocol/claude-agent-acp` as a subprocess, talks JSON-RPC over stdio, forwards `session/update` notifications to the browser, routes `session/request_permission` back to the UI, mints OpenAI ephemeral keys for the browser via `/v1/realtime/client_secrets`.
- **Frontend (Vite + React)** — sidebar with status, voice picker, work queue, tool-call list, transcript, permission modal, diagnostics panel; main pane is the iframe preview.

## Quickstart

```bash
pnpm install
echo "OPENAI_API_KEY=sk-..." > .env       # repo-root .env, gitignored
pnpm dev
```

Then open http://localhost:5173, click **Connect mic**, and tell the agent what you want to build. It'll pick a project name, open a workspace, and start talking to Claude.

You'll need the `claude` CLI authenticated locally (the ACP adapter wraps the Claude Agent SDK, which uses the same auth).

## Layout

```
packages/
├── server/    Node backend (Fastify + WS bridge to ACP)
├── web/       Vite + React frontend (voice + UI + iframe)
└── shared/    Cross-package protocol types
.env          OPENAI_API_KEY (+ optional OPENAI_REALTIME_MODEL)
logs/         server.log, vite.log, browser.log (gitignored)
```

## Known caveats

- **Voice channel can drop after long idle.** A 15s heartbeat (`session.update` no-op via `session.transport.sendEvent`) keeps the WebRTC NAT mappings alive, but if the channel still dies, auto-reconnect kicks in (5 attempts, exponential backoff) and replays the prior transcript as `[system]` context so the new session picks up where it left off.
- **No first-party ACP from Anthropic or OpenAI.** Claude Code goes through the community `@agentclientprotocol/claude-agent-acp` adapter, which wraps the Claude Agent SDK rather than the `claude` CLI directly — so behavior is SDK-shaped, not CLI-identical.
- **Preview URL is voice-agent-driven.** The voice agent decides when to call `set_preview_url`; there's no auto-detection of a dev server. For static HTML projects, ask the coding agent to `python3 -m http.server` or similar before pointing the iframe at it.
- **Diagnostics panel** in the sidebar shows the last 50 voice/WS/page lifecycle events live, so you can watch what's happening without tailing log files.

## Built with

- [Agent Client Protocol](https://agentclientprotocol.com) (`@agentclientprotocol/sdk`, `@agentclientprotocol/claude-agent-acp`)
- [@openai/agents/realtime](https://openai.github.io/openai-agents-js/)
- Fastify, ws, Vite, React, pnpm workspaces
