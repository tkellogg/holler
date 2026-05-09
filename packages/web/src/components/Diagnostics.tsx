import { useEffect, useState } from "react";
import { getRecentLogs, subscribeRecentLogs } from "../errorReporting";

// Kinds that are useful to surface in the UI (filters out the firehose of
// transport audio-delta-style noise so the panel stays readable).
const VISIBLE_KINDS = new Set<string>([
  "boot",
  "ws.open",
  "ws.close",
  "ws.error",
  "ws.send",
  "ws.recv",
  "ws.send_dropped",
  "voice.connect_start",
  "voice.connect_error",
  "voice.connection_change",
  "voice.heartbeat",
  "voice.heartbeat_error",
  "voice.context_replayed",
  "voice.context_replay_error",
  "voice.reconnect_scheduled",
  "voice.push",
  "voice.push_error",
  "agent.tool_start",
  "agent.tool_end",
  "agent.audio_start",
  "agent.audio_stopped",
  "agent.audio_interrupted",
  "agent.error",
  "agent.start",
  "agent.end",
  "transport.error",
  "tool.exception",
  "page.visibility",
  "page.pagehide",
  "page.beforeunload",
  "net.online",
  "net.offline",
  "user.transcript",
]);

export function Diagnostics() {
  const [open, setOpen] = useState(false);
  const [, setTick] = useState(0);

  useEffect(() => {
    const unsub = subscribeRecentLogs(() => setTick((t) => t + 1));
    return unsub;
  }, []);

  const all = getRecentLogs();
  const filtered = all.filter((e) => VISIBLE_KINDS.has(e.kind)).slice(-50);
  const fmt = (ts: number) => {
    const d = new Date(ts);
    return `${d.getHours().toString().padStart(2, "0")}:${d
      .getMinutes()
      .toString()
      .padStart(2, "0")}:${d.getSeconds().toString().padStart(2, "0")}.${d
      .getMilliseconds()
      .toString()
      .padStart(3, "0")
      .slice(0, 2)}`;
  };

  return (
    <div className="section">
      <h2>
        Diagnostics ({filtered.length})
        <button
          style={{
            marginLeft: 6,
            fontSize: 10,
            padding: "1px 6px",
            border: 0,
            background: "transparent",
            color: "#007aff",
            cursor: "pointer",
          }}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "hide" : "show"}
        </button>
      </h2>
      {open ? (
        <div
          style={{
            maxHeight: 240,
            overflowY: "auto",
            background: "#0f1115",
            color: "#d4d4d4",
            fontFamily: "ui-monospace, Menlo, monospace",
            fontSize: 10,
            lineHeight: 1.4,
            padding: 6,
            borderRadius: 6,
          }}
        >
          {filtered.length === 0 ? (
            <div style={{ color: "#888" }}>(no events yet)</div>
          ) : (
            filtered.slice().reverse().map((e, i) => {
              const color =
                e.kind.startsWith("voice.") || e.kind === "transport.error"
                  ? e.kind.endsWith("error") ||
                    e.kind === "transport.error" ||
                    e.kind === "voice.heartbeat_error" ||
                    e.kind === "voice.push_error"
                    ? "#ff7a7a"
                    : e.kind === "voice.heartbeat"
                      ? "#7aa7ff"
                      : "#9bf08e"
                  : e.kind.startsWith("agent.tool")
                    ? "#f0c97a"
                    : e.kind.startsWith("ws.")
                      ? "#bfa6f0"
                      : e.kind.startsWith("page.") || e.kind.startsWith("net.")
                        ? "#f0a07a"
                        : "#d4d4d4";
              const rest =
                typeof e["message"] === "string"
                  ? (e["message"] as string)
                  : "";
              return (
                <div
                  key={`${e.ts}-${i}`}
                  style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
                  title={JSON.stringify(e)}
                >
                  <span style={{ color: "#666" }}>{fmt(e.ts)} </span>
                  <span style={{ color }}>{e.kind}</span>
                  {rest ? <span style={{ color: "#999" }}> {rest}</span> : null}
                </div>
              );
            })
          )}
        </div>
      ) : null}
    </div>
  );
}
