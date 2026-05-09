import type { RequestPermissionRequest, SessionNotification } from "@agentclientprotocol/sdk";

export type ConnectionStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "opening_workspace"
  | "ready"
  | "prompting"
  | "cancelling"
  | "error";

export interface PendingPermission {
  requestId: string;
  payload: RequestPermissionRequest;
}

export interface ToolCallEntry {
  id: string;
  title: string;
  status: string;
}

export interface QueueItem {
  id: string;
  text: string;
}

export interface TranscriptEntry {
  id: string;
  // "user" = a prompt the user/voice sent to the coding agent.
  // "agent" = streamed assistant text from the coding agent.
  // "thought" = agent thought chunk.
  // "system" = local notices ("workspace opened", "cancelled", ...).
  kind: "user" | "agent" | "thought" | "system" | "error";
  text: string;
}

export interface State {
  status: ConnectionStatus;
  workspaceName: string;
  workspacePath: string | null;
  sessionId: string | null;
  errorMessage: string | null;
  transcript: TranscriptEntry[];
  toolCalls: ToolCallEntry[];
  queue: QueueItem[];
  pendingPermission: PendingPermission | null;
  previewUrl: string;
  voiceMuted: boolean;
  voiceConnected: boolean;
  voice: string;
  voiceActivity: "idle" | "speaking" | "user_speaking" | "interrupted";
  voiceConnectionStatus: "disconnected" | "connecting" | "connected" | "reconnecting";
  voiceReconnectAttempt: number;
}

export const initialState: State = {
  status: "disconnected",
  workspaceName: "",
  workspacePath: null,
  sessionId: null,
  errorMessage: null,
  transcript: [],
  toolCalls: [],
  queue: [],
  pendingPermission: null,
  previewUrl: "about:blank",
  voiceMuted: false,
  voiceConnected: false,
  voice: "shimmer",
  voiceActivity: "idle",
  voiceConnectionStatus: "disconnected",
  voiceReconnectAttempt: 0,
};

export type Action =
  | { type: "set_status"; status: ConnectionStatus }
  | { type: "set_workspace_name"; name: string }
  | { type: "workspace_opened"; sessionId: string; workspacePath: string }
  | { type: "session_update"; update: SessionNotification["update"] }
  | { type: "permission_request"; pending: PendingPermission }
  | { type: "permission_resolved" }
  | { type: "prompt_started"; text: string }
  | { type: "prompt_complete"; stopReason: string }
  | { type: "error"; message: string }
  | { type: "queue_add"; text: string }
  | { type: "queue_remove"; id: string }
  | { type: "queue_clear" }
  | { type: "set_preview_url"; url: string }
  | { type: "set_voice_muted"; muted: boolean }
  | { type: "set_voice_connected"; connected: boolean }
  | { type: "set_voice"; voice: string }
  | { type: "set_voice_activity"; activity: State["voiceActivity"] }
  | { type: "set_voice_connection_status"; status: State["voiceConnectionStatus"]; attempt?: number | undefined }
  | { type: "system_message"; text: string };

// IDs must stay unique even after HMR reloads this module. Using a stable
// per-page-load anchor + monotonic counter avoids collisions with entries
// produced by an earlier instance of this module.
const ID_ANCHOR = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
let nextEntryId = 0;
const eid = () => `${ID_ANCHOR}-${++nextEntryId}`;

export function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "set_status":
      return { ...state, status: action.status };
    case "set_workspace_name":
      return { ...state, workspaceName: action.name };
    case "workspace_opened":
      return {
        ...state,
        status: "ready",
        sessionId: action.sessionId,
        workspacePath: action.workspacePath,
        transcript: [
          ...state.transcript,
          {
            id: eid(),
            kind: "system",
            text: `Workspace opened at ${action.workspacePath}`,
          },
        ],
      };
    case "session_update": {
      const u = action.update;
      if (u.sessionUpdate === "agent_message_chunk" && u.content.type === "text") {
        return appendChunk(state, "agent", u.content.text);
      }
      if (u.sessionUpdate === "agent_thought_chunk" && u.content.type === "text") {
        return appendChunk(state, "thought", u.content.text);
      }
      if (u.sessionUpdate === "tool_call") {
        return {
          ...state,
          toolCalls: [
            ...state.toolCalls,
            {
              id: u.toolCallId,
              title: u.title ?? "(tool)",
              status: u.status ?? "pending",
            },
          ],
        };
      }
      if (u.sessionUpdate === "tool_call_update") {
        return {
          ...state,
          toolCalls: state.toolCalls.map((t) =>
            t.id === u.toolCallId
              ? { ...t, status: u.status ?? t.status }
              : t,
          ),
        };
      }
      return state;
    }
    case "permission_request":
      return { ...state, pendingPermission: action.pending };
    case "permission_resolved":
      return { ...state, pendingPermission: null };
    case "prompt_started":
      return {
        ...state,
        status: "prompting",
        toolCalls: [],
        transcript: [
          ...state.transcript,
          { id: eid(), kind: "user", text: action.text },
        ],
      };
    case "prompt_complete":
      return {
        ...state,
        status: "ready",
        transcript: [
          ...state.transcript,
          {
            id: eid(),
            kind: "system",
            text: `Done (${action.stopReason})`,
          },
        ],
      };
    case "error":
      return {
        ...state,
        // Don't pin status to "error" forever — a transient failure shouldn't
        // make the input fields disappear. Leave whatever status was set.
        errorMessage: action.message,
        transcript: [
          ...state.transcript,
          { id: eid(), kind: "error", text: action.message },
        ],
      };
    case "queue_add":
      return {
        ...state,
        queue: [...state.queue, { id: eid(), text: action.text }],
      };
    case "queue_remove":
      return { ...state, queue: state.queue.filter((q) => q.id !== action.id) };
    case "queue_clear":
      return { ...state, queue: [] };
    case "set_preview_url":
      return { ...state, previewUrl: action.url };
    case "set_voice_muted":
      return { ...state, voiceMuted: action.muted };
    case "set_voice_connected":
      return { ...state, voiceConnected: action.connected };
    case "set_voice":
      return { ...state, voice: action.voice };
    case "set_voice_activity":
      return { ...state, voiceActivity: action.activity };
    case "set_voice_connection_status":
      return {
        ...state,
        voiceConnectionStatus: action.status,
        voiceReconnectAttempt: action.attempt ?? state.voiceReconnectAttempt,
      };
    case "system_message":
      return {
        ...state,
        transcript: [
          ...state.transcript,
          { id: eid(), kind: "system", text: action.text },
        ],
      };
  }
}

function appendChunk(
  state: State,
  kind: "agent" | "thought",
  text: string,
): State {
  const last = state.transcript[state.transcript.length - 1];
  if (last && last.kind === kind) {
    return {
      ...state,
      transcript: [
        ...state.transcript.slice(0, -1),
        { ...last, text: last.text + text },
      ],
    };
  }
  return {
    ...state,
    transcript: [...state.transcript, { id: eid(), kind, text }],
  };
}
