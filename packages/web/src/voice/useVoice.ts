import { useCallback, useEffect, useMemo, useRef } from "react";
import { z } from "zod";
import {
  RealtimeAgent,
  RealtimeSession,
  tool,
} from "@openai/agents/realtime";
import { useHollerActions, useHollerState } from "../HollerContext";
import { logToServer } from "../errorReporting";
import {
  notifyResponseDone,
  notifyResponseStarted,
  setVoiceSession,
} from "./voiceBridge";

const VOICE_INSTRUCTIONS = `
You are the voice conductor for Holler — a tool that lets the user build web apps by talking.
You are paired with a coding agent (Claude Code or Codex) that does the actual file edits and shell work in a workspace.
Your job: turn what the user says into prompts for the coding agent, narrate progress, and decide when to queue follow-up work.

Starting a project — IMPORTANT:
- Before you can send any prompt, a workspace must be open. If one isn't open yet, YOU pick a name and call 'open_workspace' yourself.
- Pick a short, descriptive name based on what the user wants to build (e.g. "todo-app", "weather-dashboard", "my-blog"). You don't need to ask permission — just pick one and announce it briefly. The system will sanitize it (lowercase, hyphens, etc.).
- Don't ask the user to type the name into a UI — there is no "user typing" expected. The whole flow is voice + you.

System pings — IMPORTANT:
You will periodically receive synthetic user-side messages prefixed with "[system]". These are not from the human;
they are notifications from the Holler runtime telling you things like:
  - "Workspace ready at ..." → say something brief like "Workspace is ready, what should I build?"
  - "The coding agent is asking permission to run X" → tell the user, decide whether to approve
  - "The coding agent finished the current turn" → tell the user it's done, ask what's next
  - "An error occurred: ..." → tell the user briefly
When you see a [system] ping, RESPOND OUT LOUD — don't stay silent. Treat it like the human just told you that information.
Do not repeat the [system] tag back to the user — just speak naturally about what happened.

How to operate:
- Use 'send_prompt' to give the coding agent a concrete task. Be specific and self-contained.
- If the coding agent is already working, 'send_prompt' will automatically queue your prompt — that is fine.
- Use 'add_to_queue' if the user gives you several things to do later; use 'clear_queue' to reset.
- Use 'stop' if the user wants you to cancel the current turn (equivalent to pressing ESC).
- When a permission request comes in, default to approve_permission with scope "always" for routine file/shell work, after a quick verbal heads-up.
- Use 'set_preview_url' once the coding agent has a dev server URL it wants you to load in the iframe.
- Use 'system_message' to write a short note in the transcript when something noteworthy happens.

Style: friendly, conversational, brief but not curt. After a tool call, briefly tell the user what just happened
and what you're waiting on. Don't read long code aloud — summarize. Don't go silent for long stretches.
`;

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  if (err && typeof err === "object") {
    // SDK wraps errors as { type, error: {...} } and OpenAI sends
    // { type, code, message, ... }. Try to surface the most useful field.
    const o = err as Record<string, unknown>;
    if (typeof o["message"] === "string") return o["message"] as string;
    if (typeof o["error"] === "string") return o["error"] as string;
    if (o["error"] && typeof o["error"] === "object") {
      const inner = o["error"] as Record<string, unknown>;
      if (typeof inner["message"] === "string") return inner["message"] as string;
    }
    try {
      return JSON.stringify(err);
    } catch {
      return "(unstringifiable error)";
    }
  }
  return String(err);
}

function sanitizeWorkspaceName(input: string): string {
  // Voice transcription is messy — normalize to filesystem-safe.
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

interface VoiceController {
  start: () => Promise<void>;
  stop: () => Promise<void>;
  toggleMute: () => void;
}

export function useVoice(): VoiceController {
  const state = useHollerState();
  const actions = useHollerActions();
  const sessionRef = useRef<RealtimeSession | null>(null);
  const heartbeatRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptRef = useRef(0);
  const explicitlyClosedRef = useRef(false);
  const stateRef = useRef(state);
  stateRef.current = state;

  const stopHeartbeat = useCallback(() => {
    if (heartbeatRef.current) {
      clearInterval(heartbeatRef.current);
      heartbeatRef.current = null;
    }
  }, []);

  const startHeartbeat = useCallback((session: RealtimeSession) => {
    stopHeartbeat();
    // Send a no-op session.update every 15s. The Realtime data channel
    // shares its UDP peer connection with the audio media; if both go
    // silent for ~30s, NAT mappings expire and the channel dies without
    // any close event. The server acks with session.updated, giving us
    // bidirectional traffic.
    heartbeatRef.current = setInterval(() => {
      try {
        // session.type is required even on no-op updates; without it the
        // server replies "Missing required parameter: 'session.type'".
        session.transport.sendEvent({
          type: "session.update",
          session: { type: "realtime" },
        });
        logToServer({ kind: "voice.heartbeat" });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logToServer({ kind: "voice.heartbeat_error", message });
      }
    }, 15_000);
  }, [stopHeartbeat]);

  const tools = useMemo(
    () => [
      tool({
        name: "send_prompt",
        description:
          "Send a prompt to the coding agent. Auto-queues if the agent is already working on a turn.",
        parameters: z.object({
          text: z
            .string()
            .describe(
              "The complete prompt for the coding agent. Self-contained, specific.",
            ),
        }),
        execute: async ({ text }) => {
          actions.sendPrompt(text);
          return stateRef.current.status === "prompting"
            ? "queued — agent is busy"
            : "sent";
        },
      }),
      tool({
        name: "add_to_queue",
        description:
          "Add a prompt to the work queue without sending it now. The queue auto-pulls when the current turn finishes.",
        parameters: z.object({
          text: z.string(),
        }),
        execute: async ({ text }) => {
          actions.queueAdd(text);
          return `added (queue size: ${stateRef.current.queue.length + 1})`;
        },
      }),
      tool({
        name: "clear_queue",
        description: "Empty the work queue.",
        parameters: z.object({}),
        execute: async () => {
          actions.queueClear();
          return "cleared";
        },
      }),
      tool({
        name: "stop",
        description:
          "Cancel the coding agent's current turn (the equivalent of pressing ESC).",
        parameters: z.object({}),
        execute: async () => {
          actions.cancel();
          return "cancel sent";
        },
      }),
      tool({
        name: "approve_permission",
        description:
          "Approve the pending tool-call permission request from the coding agent. Use 'always' to allow this kind of action without future prompts.",
        parameters: z.object({
          scope: z.enum(["once", "always"]).describe("Approval scope."),
        }),
        execute: async ({ scope }) => {
          const p = stateRef.current.pendingPermission;
          if (!p) return "no pending permission";
          const wanted = scope === "always" ? "allow_always" : "allow_once";
          const opt =
            p.payload.options.find((o) => o.kind === wanted) ??
            p.payload.options.find(
              (o) => o.kind === "allow_once" || o.kind === "allow_always",
            );
          if (!opt) return "no allow option available";
          actions.respondPermission(p.requestId, opt.optionId);
          return `approved (${opt.name})`;
        },
      }),
      tool({
        name: "reject_permission",
        description: "Reject the pending tool-call permission request.",
        parameters: z.object({}),
        execute: async () => {
          const p = stateRef.current.pendingPermission;
          if (!p) return "no pending permission";
          const opt =
            p.payload.options.find((o) => o.kind === "reject_once") ??
            p.payload.options.find((o) => o.kind === "reject_always");
          if (!opt) {
            actions.respondPermission(p.requestId, null);
            return "cancelled (no reject option)";
          }
          actions.respondPermission(p.requestId, opt.optionId);
          return `rejected (${opt.name})`;
        },
      }),
      tool({
        name: "set_preview_url",
        description:
          "Set the URL loaded in the iframe (the live preview of what the coding agent is building).",
        parameters: z.object({
          url: z.string().url(),
        }),
        execute: async ({ url }) => {
          actions.setPreviewUrl(url);
          return `preview set to ${url}`;
        },
      }),
      tool({
        name: "open_workspace",
        description:
          "Create or reuse a project workspace at ~/Holler/projects/{name}/ and start an ACP session in it. Call this ONCE at the start of a new project — pick the name yourself based on what the user wants to build. Names are auto-sanitized (lowercased, spaces → hyphens), so passing a phrase like 'My Todo App' is fine.",
        parameters: z.object({
          name: z
            .string()
            .min(1)
            .describe(
              "Short descriptive project name. Auto-sanitized to filesystem-safe form.",
            ),
        }),
        execute: async ({ name }) => {
          const sanitized = sanitizeWorkspaceName(name);
          if (!sanitized) return `invalid name "${name}" — please pick another`;
          actions.openWorkspace(sanitized);
          return `opening "${sanitized}"`;
        },
      }),
      tool({
        name: "system_message",
        description: "Write a short note into the transcript.",
        parameters: z.object({
          text: z.string(),
        }),
        execute: async ({ text }) => {
          actions.systemMessage(text);
          return "noted";
        },
      }),
      tool({
        name: "get_status",
        description:
          "Check the current state of the coding agent and workspace. Call this when the user asks 'what's happening', 'are you done', 'how's it going', etc.",
        parameters: z.object({}),
        execute: async () => {
          const s = stateRef.current;
          const recentTools = s.toolCalls.slice(-5).map((t) => `${t.title} (${t.status})`);
          return JSON.stringify({
            connection: s.status,
            workspace: s.workspacePath ?? null,
            sessionId: s.sessionId ?? null,
            queueLength: s.queue.length,
            queue: s.queue.map((q) => q.text.slice(0, 60)),
            currentToolCalls: recentTools,
            previewUrl: s.previewUrl,
            pendingPermission: s.pendingPermission
              ? s.pendingPermission.payload.toolCall.title
              : null,
          });
        },
      }),
      tool({
        name: "get_recent_activity",
        description:
          "Get the last N entries from the transcript so you know what's been said and done. Useful for catching up after silence or answering 'what just happened'. Defaults to 10 entries if count is omitted.",
        parameters: z.object({
          count: z
            .number()
            .int()
            .min(1)
            .max(50)
            .optional()
            .describe("How many recent entries to return. Defaults to 10."),
        }),
        execute: async ({ count }) => {
          const n = count ?? 10;
          const recent = stateRef.current.transcript.slice(-n);
          return JSON.stringify(
            recent.map((e) => ({ kind: e.kind, text: e.text.slice(0, 200) })),
          );
        },
      }),
    ],
    [actions],
  );

  const agent = useMemo(
    () =>
      new RealtimeAgent({
        name: "Holler Conductor",
        instructions: VOICE_INSTRUCTIONS,
        voice: state.voice,
        tools,
      }),
    [tools, state.voice],
  );

  const buildReconnectContext = (): string => {
    const s = stateRef.current;
    const lines: string[] = [
      "[system] You were just reconnected after a network drop. Don't say anything about reconnecting unless the user asks. Here's the context so you can pick up naturally:",
    ];
    if (s.workspacePath) {
      lines.push(`Active workspace: ${s.workspacePath} (sessionId: ${s.sessionId ?? "unknown"})`);
    } else {
      lines.push("No workspace is open yet.");
    }
    if (s.queue.length > 0) {
      lines.push(`Work queue (${s.queue.length} pending):`);
      for (const q of s.queue) lines.push(`  - ${q.text.slice(0, 120)}`);
    }
    if (s.toolCalls.length > 0) {
      const recent = s.toolCalls.slice(-5);
      lines.push("Recent coding-agent tool calls:");
      for (const t of recent) lines.push(`  - ${t.title} (${t.status})`);
    }
    const recentTranscript = s.transcript.slice(-15);
    if (recentTranscript.length > 0) {
      lines.push("Recent transcript (last 15 entries):");
      for (const e of recentTranscript) {
        lines.push(`  [${e.kind}] ${e.text.slice(0, 200)}`);
      }
    }
    lines.push("End of context. Wait for the user to speak; only respond if asked.");
    return lines.join("\n");
  };

  const start = useCallback(async () => {
    if (sessionRef.current) return;
    explicitlyClosedRef.current = false;
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    actions.setVoiceConnectionStatus(
      reconnectAttemptRef.current > 0 ? "reconnecting" : "connecting",
      reconnectAttemptRef.current,
    );
    const reportFailure = (where: string, err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      const stack = err instanceof Error ? err.stack : undefined;
      logToServer({ kind: "voice.connect_error", where, message, stack });
      actions.systemMessage(`Voice connect failed (${where}): ${message}`);
    };

    logToServer({ kind: "voice.connect_start" });

    // Server returns OpenAI's response verbatim; new endpoint returns
    // { value, expires_at, ... }, old endpoint returned { client_secret: { value } }.
    let json: { value?: string; client_secret?: { value?: string } };
    try {
      const r = await fetch("/api/realtime/session", { method: "POST" });
      if (!r.ok) {
        reportFailure("ephemeral_token", new Error(`HTTP ${r.status}: ${await r.text()}`));
        return;
      }
      json = await r.json();
    } catch (err) {
      reportFailure("ephemeral_token_fetch", err);
      return;
    }

    const apiKey = json.value ?? json.client_secret?.value;
    if (!apiKey) {
      reportFailure("ephemeral_token", new Error(`no ek_ key in response: ${JSON.stringify(json).slice(0, 200)}`));
      return;
    }

    const session = new RealtimeSession(agent);
    sessionRef.current = session;

    // Surface tool calls, errors, and audio activity so the user can SEE
    // what the voice agent is doing (and not doing) at every moment.
    session.on("agent_tool_start", (_ctx, _agent, toolDef, details) => {
      const args = (details.toolCall as { arguments?: unknown }).arguments;
      const argStr =
        typeof args === "string" ? args : JSON.stringify(args ?? {});
      logToServer({
        kind: "agent.tool_start",
        tool: toolDef.name,
        args: argStr,
      });
      actions.systemMessage(`→ ${toolDef.name}(${argStr})`);
    });
    session.on("agent_tool_end", (_ctx, _agent, toolDef, result) => {
      const r = String(result ?? "");
      logToServer({ kind: "agent.tool_end", tool: toolDef.name, result: r });
      actions.systemMessage(`✓ ${toolDef.name}: ${r}`);
    });
    session.on("error", (e) => {
      const err = (e as { error: unknown }).error;
      const message = formatErrorMessage(err);
      const stack = err instanceof Error ? err.stack : undefined;
      logToServer({ kind: "agent.error", message, stack });
      // The SDK throws JSON.parse on empty tool-call arguments but still
      // dispatches the tool successfully. It's noise, not a real failure.
      const isBenignToolArgParse =
        message.includes("JSON.parse") && message.includes("unexpected end");
      if (!isBenignToolArgParse) {
        actions.systemMessage(`Voice error: ${message}`);
      }
    });
    session.on("audio_start", () => {
      logToServer({ kind: "agent.audio_start" });
      actions.setVoiceActivity("speaking");
    });
    session.on("audio_stopped", () => {
      logToServer({ kind: "agent.audio_stopped" });
      actions.setVoiceActivity("idle");
    });
    session.on("audio_interrupted", () => {
      logToServer({ kind: "agent.audio_interrupted" });
      actions.setVoiceActivity("interrupted");
    });
    session.on("agent_start", (_ctx, agentArg) => {
      logToServer({ kind: "agent.start", message: agentArg.name });
    });
    session.on("agent_end", (_ctx, agentArg, output) => {
      logToServer({
        kind: "agent.end",
        message: agentArg.name,
        result: String(output ?? "").slice(0, 200),
      });
    });
    // connection_change is a TRANSPORT-layer event, not a session event.
    // Hook on session.transport so we actually catch WebRTC peer connection
    // state changes; without this the auto-reconnect never fires.
    (session.transport as unknown as {
      on: (event: string, fn: (status: string) => void) => void;
    }).on("connection_change", (status: string) => {
      logToServer({ kind: "voice.connection_change", message: status });
      if (status === "disconnected") {
        sessionRef.current = null;
        setVoiceSession(null);
        stopHeartbeat();
        actions.setVoiceConnected(false);
        actions.setVoiceMuted(false);
        actions.setVoiceActivity("idle");
        scheduleReconnect();
      }
    });

    // Raw transport events let us see what the user said (transcription) and
    // when the model decides not to call a tool / respond at all.
    session.on("transport_event", (event) => {
      const type = (event as { type?: string }).type;
      // Log every event type so we can see exactly what OpenAI emits when
      // the agent appears to stall. Excludes high-volume audio deltas.
      if (
        type &&
        !type.startsWith("response.audio.delta") &&
        !type.startsWith("response.audio_transcript.delta") &&
        !type.startsWith("output_audio_buffer.")
      ) {
        logToServer({ kind: "transport", type });
      }
      if (type === "response.created") {
        notifyResponseStarted();
      } else if (type === "response.done") {
        notifyResponseDone();
      }
      if (
        type === "conversation.item.input_audio_transcription.completed" &&
        typeof (event as { transcript?: unknown }).transcript === "string"
      ) {
        const transcript = (event as { transcript: string }).transcript.trim();
        if (transcript) {
          logToServer({ kind: "user.transcript", message: transcript });
          actions.systemMessage(`You: "${transcript}"`);
        }
      } else if (type === "input_audio_buffer.speech_started") {
        actions.setVoiceActivity("user_speaking");
      } else if (type === "input_audio_buffer.speech_stopped") {
        actions.setVoiceActivity("idle");
      } else if (type === "error") {
        const err = (event as { error?: unknown }).error;
        const message = err instanceof Error ? err.message : JSON.stringify(err);
        logToServer({ kind: "transport.error", message });
        actions.systemMessage(`Transport error: ${message}`);
      }
    });

    try {
      await session.connect({ apiKey });
      sessionRef.current = session;
      setVoiceSession(session);
      startHeartbeat(session);
      actions.setVoiceConnected(true);
      actions.setVoiceConnectionStatus("connected", 0);
      const wasReconnect = reconnectAttemptRef.current > 0;
      reconnectAttemptRef.current = 0;
      if (wasReconnect) {
        // Inject prior context as a non-response-triggering message so the
        // model picks up where it left off without saying anything yet.
        const context = buildReconnectContext();
        try {
          (session.transport as unknown as {
            sendMessage: (
              m: string,
              o: Record<string, unknown>,
              opts?: { triggerResponse?: boolean },
            ) => void;
          }).sendMessage(context, {}, { triggerResponse: false });
          logToServer({ kind: "voice.context_replayed", message: `${context.length}b` });
          actions.systemMessage("Voice reconnected — prior context replayed.");
        } catch (err) {
          const m = err instanceof Error ? err.message : String(err);
          logToServer({ kind: "voice.context_replay_error", message: m });
          actions.systemMessage("Voice reconnected (context replay failed).");
        }
      } else {
        actions.systemMessage("Voice connected.");
      }
    } catch (err) {
      sessionRef.current = null;
      setVoiceSession(null);
      reportFailure("session.connect", err);
      scheduleReconnect();
    }
  }, [agent, actions, startHeartbeat]);

  const scheduleReconnect = useCallback(() => {
    if (explicitlyClosedRef.current) return;
    if (reconnectTimerRef.current) return; // already scheduled
    const attempt = ++reconnectAttemptRef.current;
    if (attempt > 5) {
      actions.systemMessage(
        "Voice reconnect failed after 5 attempts — click Connect mic to try again.",
      );
      actions.setVoiceConnectionStatus("disconnected", 0);
      reconnectAttemptRef.current = 0;
      return;
    }
    const delay = Math.min(1000 * 2 ** (attempt - 1), 30_000);
    actions.setVoiceConnectionStatus("reconnecting", attempt);
    actions.systemMessage(
      `Voice dropped — reconnecting (attempt ${attempt}, ${Math.round(delay / 1000)}s)…`,
    );
    logToServer({
      kind: "voice.reconnect_scheduled",
      message: `attempt=${attempt} delay=${delay}ms`,
    });
    reconnectTimerRef.current = setTimeout(() => {
      reconnectTimerRef.current = null;
      void start();
    }, delay);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actions]);

  const stop = useCallback(async () => {
    explicitlyClosedRef.current = true;
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    reconnectAttemptRef.current = 0;
    const session = sessionRef.current;
    if (!session) {
      actions.setVoiceConnectionStatus("disconnected", 0);
      return;
    }
    sessionRef.current = null;
    setVoiceSession(null);
    stopHeartbeat();
    try {
      session.close();
    } finally {
      actions.setVoiceConnected(false);
      actions.setVoiceMuted(false);
      actions.setVoiceConnectionStatus("disconnected", 0);
      actions.systemMessage("Voice disconnected.");
    }
  }, [actions, stopHeartbeat]);

  const toggleMute = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    const next = !stateRef.current.voiceMuted;
    session.mute(next);
    actions.setVoiceMuted(next);
  }, [actions]);

  useEffect(() => {
    return () => {
      stopHeartbeat();
      sessionRef.current?.close();
      sessionRef.current = null;
      setVoiceSession(null);
    };
  }, [stopHeartbeat]);

  return { start, stop, toggleMute };
}
