import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from "react";
import type { ClientMessage, ServerMessage } from "@holler/shared";
import {
  initialState,
  reducer,
  type State,
} from "./state";
import { logToServer } from "./errorReporting";
import { tellVoiceAgent } from "./voice/voiceBridge";

interface Actions {
  openWorkspace: (name: string) => void;
  sendPrompt: (text: string) => void;
  cancel: () => void;
  respondPermission: (requestId: string, optionId: string | null) => void;
  queueAdd: (text: string) => void;
  queueRemove: (id: string) => void;
  queueClear: () => void;
  popNextFromQueue: () => void;
  setPreviewUrl: (url: string) => void;
  setWorkspaceName: (name: string) => void;
  setVoiceMuted: (muted: boolean) => void;
  setVoiceConnected: (connected: boolean) => void;
  setVoice: (voice: string) => void;
  setVoiceActivity: (activity: State["voiceActivity"]) => void;
  setVoiceConnectionStatus: (
    status: State["voiceConnectionStatus"],
    attempt?: number,
  ) => void;
  systemMessage: (text: string) => void;
}

const StateCtx = createContext<State | null>(null);
const ActionsCtx = createContext<Actions | null>(null);

export function HollerProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initialState);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptRef = useRef(0);
  const explicitlyClosedRef = useRef(false);
  const lastToolPushRef = useRef(0);
  const stateRef = useRef(state);
  stateRef.current = state;

  const send = useCallback((msg: ClientMessage) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      const m = `WebSocket disconnected — message dropped: ${msg.type}`;
      logToServer({ kind: "ws.send_dropped", message: m });
      dispatch({ type: "error", message: m });
      return;
    }
    logToServer({ kind: "ws.send", message: msg.type });
    ws.send(JSON.stringify(msg));
  }, []);

  const connect = useCallback(() => {
    if (wsRef.current) return;
    explicitlyClosedRef.current = false;
    dispatch({ type: "set_status", status: "connecting" });
    const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
    const ws = new WebSocket(url);
    wsRef.current = ws;

    ws.onopen = () => {
      logToServer({ kind: "ws.open", message: url });
      reconnectAttemptRef.current = 0;
      dispatch({ type: "set_status", status: "connected" });
    };
    ws.onclose = (e) => {
      wsRef.current = null;
      logToServer({
        kind: "ws.close",
        message: `code=${e.code} reason=${e.reason} wasClean=${e.wasClean}`,
      });
      dispatch({ type: "set_status", status: "disconnected" });
      if (!explicitlyClosedRef.current) {
        // Backoff: 0.5s, 1s, 2s, 4s, capped at 5s. Server restarts during
        // dev (tsx watch) drop the WS — without this the page sits silently
        // disconnected and tool calls fail.
        const attempt = ++reconnectAttemptRef.current;
        const delay = Math.min(500 * 2 ** (attempt - 1), 5000);
        if (reconnectTimerRef.current)
          clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = setTimeout(() => {
          reconnectTimerRef.current = null;
          connect();
        }, delay);
      }
    };
    ws.onerror = (e) => {
      logToServer({
        kind: "ws.error",
        message: (e as ErrorEvent).message ?? "(no message on Event)",
      });
      dispatch({ type: "error", message: "WebSocket error" });
    };
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data) as ServerMessage;
      logToServer({
        kind: "ws.recv",
        message:
          msg.type === "session_update"
            ? `session_update:${msg.update.sessionUpdate}`
            : msg.type,
      });
      switch (msg.type) {
        case "workspace_opened":
          dispatch({
            type: "workspace_opened",
            sessionId: msg.sessionId,
            workspacePath: msg.workspacePath,
          });
          tellVoiceAgent(
            `[system] Workspace ready at ${msg.workspacePath}. Briefly tell the user the workspace is set up and ask what they want to build first.`,
          );
          break;
        case "session_update": {
          dispatch({ type: "session_update", update: msg.update });
          // Forward interesting coding-agent events to the voice agent so it
          // can narrate progress in real time. Throttle to avoid spamming
          // the model with every chunk during a busy turn.
          const u = msg.update;
          if (u.sessionUpdate === "tool_call") {
            const now = Date.now();
            if (now - lastToolPushRef.current > 4_000) {
              lastToolPushRef.current = now;
              tellVoiceAgent(
                `[system] Coding agent is now running: ${u.title ?? "(tool)"}. Briefly tell the user what's happening if it's been a while since the last narration.`,
              );
            }
          } else if (u.sessionUpdate === "plan") {
            const titles = u.entries.slice(0, 5).map((e) => e.content).join("; ");
            tellVoiceAgent(
              `[system] Coding agent shared a plan with ${u.entries.length} steps: ${titles}. Summarize it briefly for the user.`,
            );
          }
          break;
        }
        case "permission_request":
          dispatch({
            type: "permission_request",
            pending: { requestId: msg.requestId, payload: msg.payload },
          });
          tellVoiceAgent(
            `[system] The coding agent is asking permission to run "${msg.payload.toolCall.title ?? "(unknown tool)"}". Tell the user concisely and decide whether to call approve_permission or reject_permission. Default to approve_permission with scope "always" for routine edits and reads.`,
          );
          break;
        case "prompt_complete":
          dispatch({ type: "prompt_complete", stopReason: msg.stopReason });
          tellVoiceAgent(
            `[system] The coding agent finished the current turn (stopReason: ${msg.stopReason}). ` +
              `In one short sentence, tell the user it's done and what was accomplished. ` +
              `If the coding agent mentioned a dev server URL (e.g. http://localhost:5173 or similar), ` +
              `call set_preview_url so it shows in the iframe. ` +
              `Then ask what to do next. ` +
              `If you don't know what just happened, call get_recent_activity to catch up first.`,
          );
          // Auto-pull from queue if there's more work and stop wasn't a cancel.
          if (msg.stopReason !== "cancelled") {
            const next = stateRef.current.queue[0];
            if (next) {
              dispatch({ type: "queue_remove", id: next.id });
              dispatch({ type: "prompt_started", text: next.text });
              send({ type: "send_prompt", text: next.text });
            }
          }
          break;
        case "error":
          dispatch({ type: "error", message: msg.message });
          tellVoiceAgent(
            `[system] An error occurred: ${msg.message}. Tell the user briefly.`,
          );
          break;
        case "pong":
          break;
      }
    };
  }, [send]);

  useEffect(() => {
    connect();
    return () => {
      explicitlyClosedRef.current = true;
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [connect]);

  const actions: Actions = useMemo(
    () => ({
      openWorkspace: (name: string) => {
        dispatch({ type: "set_workspace_name", name });
        dispatch({ type: "set_status", status: "opening_workspace" });
        send({ type: "open_workspace", name });
      },
      sendPrompt: (text: string) => {
        if (stateRef.current.status === "prompting") {
          // Queue it instead so we don't drop the prompt.
          dispatch({ type: "queue_add", text });
          return;
        }
        dispatch({ type: "prompt_started", text });
        send({ type: "send_prompt", text });
      },
      cancel: () => {
        dispatch({ type: "set_status", status: "cancelling" });
        send({ type: "cancel" });
      },
      respondPermission: (requestId, optionId) => {
        dispatch({ type: "permission_resolved" });
        send({ type: "permission_response", requestId, optionId });
      },
      queueAdd: (text) => dispatch({ type: "queue_add", text }),
      queueRemove: (id) => dispatch({ type: "queue_remove", id }),
      queueClear: () => dispatch({ type: "queue_clear" }),
      popNextFromQueue: () => {
        const next = stateRef.current.queue[0];
        if (!next) return;
        if (stateRef.current.status !== "ready") return;
        dispatch({ type: "queue_remove", id: next.id });
        dispatch({ type: "prompt_started", text: next.text });
        send({ type: "send_prompt", text: next.text });
      },
      setPreviewUrl: (url) => dispatch({ type: "set_preview_url", url }),
      setWorkspaceName: (name) =>
        dispatch({ type: "set_workspace_name", name }),
      setVoiceMuted: (muted) => dispatch({ type: "set_voice_muted", muted }),
      setVoiceConnected: (connected) =>
        dispatch({ type: "set_voice_connected", connected }),
      setVoice: (voice) => dispatch({ type: "set_voice", voice }),
      setVoiceActivity: (activity) =>
        dispatch({ type: "set_voice_activity", activity }),
      setVoiceConnectionStatus: (status, attempt) =>
        dispatch({ type: "set_voice_connection_status", status, attempt }),
      systemMessage: (text) => {
        logToServer({ kind: "systemMessage", message: text });
        dispatch({ type: "system_message", text });
      },
    }),
    [send],
  );

  return (
    <StateCtx.Provider value={state}>
      <ActionsCtx.Provider value={actions}>{children}</ActionsCtx.Provider>
    </StateCtx.Provider>
  );
}

export function useHollerState(): State {
  const ctx = useContext(StateCtx);
  if (!ctx) throw new Error("useHollerState must be used within HollerProvider");
  return ctx;
}

export function useHollerActions(): Actions {
  const ctx = useContext(ActionsCtx);
  if (!ctx)
    throw new Error("useHollerActions must be used within HollerProvider");
  return ctx;
}
