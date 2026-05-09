import { useEffect, useRef, useState } from "react";
import { useHollerActions, useHollerState } from "../HollerContext";
import { VoiceControls } from "./VoiceControls";
import { Diagnostics } from "./Diagnostics";

export function Sidebar() {
  const state = useHollerState();
  const actions = useHollerActions();
  const [draft, setDraft] = useState("");
  const transcriptRef = useRef<HTMLDivElement>(null);

  // Auto-scroll transcript to bottom when entries change.
  useEffect(() => {
    const el = transcriptRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [state.transcript]);

  const onOpenWorkspace = () => {
    if (!state.workspaceName.trim()) return;
    actions.openWorkspace(state.workspaceName.trim());
  };

  const onSubmitPrompt = () => {
    const text = draft.trim();
    if (!text) return;
    actions.sendPrompt(text);
    setDraft("");
  };

  const canPrompt = state.status === "ready" || state.status === "prompting";
  const canCancel = state.status === "prompting";

  return (
    <aside className="sidebar">
      <div className="sidebar-header">
        <h1>Holler</h1>
        <div className="subtitle">
          <span className={`status-pill ${state.status}`}>{state.status}</span>
          {state.sessionId ? (
            <span style={{ marginLeft: 6 }}>{state.sessionId.slice(0, 8)}…</span>
          ) : null}
        </div>
      </div>

      {state.status !== "ready" &&
      state.status !== "prompting" &&
      state.status !== "cancelling" ? (
        <div className="section">
          <h2>Workspace</h2>
          <div className="row">
            <input
              type="text"
              placeholder="project-name"
              value={state.workspaceName}
              onChange={(e) => actions.setWorkspaceName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") onOpenWorkspace();
              }}
            />
            <button
              onClick={onOpenWorkspace}
              disabled={
                state.status === "opening_workspace" ||
                state.status === "connecting" ||
                state.status === "disconnected"
              }
            >
              Open
            </button>
          </div>
          <div style={{ marginTop: 4, fontSize: 11, color: "#8e8e93" }}>
            Will be created at ~/Holler/projects/{state.workspaceName || "{name}"}/
          </div>
        </div>
      ) : (
        <div className="section">
          <h2>Workspace</h2>
          <div style={{ fontSize: 12, color: "#3c3c43" }}>
            {state.workspacePath}
          </div>
        </div>
      )}

      <VoiceControls />

      <Diagnostics />

      {state.queue.length > 0 ? (
        <div className="section">
          <h2>
            Queue ({state.queue.length})
            <button
              style={{
                marginLeft: 6,
                fontSize: 10,
                padding: "1px 6px",
                border: 0,
                background: "transparent",
                color: "#8e8e93",
              }}
              onClick={actions.queueClear}
            >
              clear
            </button>
          </h2>
          <ul className="queue-list">
            {state.queue.map((q) => (
              <li key={q.id}>
                <span
                  style={{
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {q.text}
                </span>
                <button onClick={() => actions.queueRemove(q.id)}>×</button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="scroll-area" ref={transcriptRef}>
        {state.toolCalls.length > 0 ? (
          <div className="section section-inline">
            <h2>Tools (this turn)</h2>
            <ul className="tool-list">
              {state.toolCalls.map((t) => (
                <li key={t.id}>
                  <span>{t.title}</span>
                  <span className={`status ${t.status}`}>{t.status}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="transcript">
          {state.transcript.length === 0 ? (
            <div
              style={{
                fontSize: 12,
                color: "#8e8e93",
                textAlign: "center",
                padding: "20px 0",
              }}
            >
              Transcript will appear here.
            </div>
          ) : null}
          {state.transcript.map((e) => (
            <div key={e.id} className={`entry ${e.kind}`}>
              {e.text}
            </div>
          ))}
        </div>
      </div>

      <div className="composer">
        <textarea
          placeholder={canPrompt ? "Tell the coding agent..." : "Open a workspace first"}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              onSubmitPrompt();
            }
          }}
          disabled={!canPrompt}
        />
        <div className="row">
          <button
            className="danger"
            onClick={actions.cancel}
            disabled={!canCancel}
          >
            Stop
          </button>
          <button onClick={onSubmitPrompt} disabled={!canPrompt || !draft.trim()}>
            Send {state.status === "prompting" ? "(queue)" : ""}
          </button>
        </div>
      </div>
    </aside>
  );
}
