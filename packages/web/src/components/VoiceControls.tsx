import { useHollerActions, useHollerState } from "../HollerContext";
import { useVoice } from "../voice/useVoice";
import { VOICES } from "../voice/voices";

export function VoiceControls() {
  const {
    voiceConnected,
    voiceMuted,
    voice,
    voiceActivity,
    voiceConnectionStatus,
    voiceReconnectAttempt,
  } = useHollerState();
  const { setVoice } = useHollerActions();
  const { start, stop, toggleMute } = useVoice();

  const isReconnecting = voiceConnectionStatus === "reconnecting";
  const isConnecting = voiceConnectionStatus === "connecting";

  const activityColor = isReconnecting
    ? "#ff9500"
    : isConnecting
      ? "#8e8e93"
      : voiceActivity === "speaking"
        ? "#34c759"
        : voiceActivity === "interrupted"
          ? "#ff9500"
          : voiceActivity === "user_speaking"
            ? "#007aff"
            : "#8e8e93";
  const activityLabel = isReconnecting
    ? `Reconnecting (attempt ${voiceReconnectAttempt}/5)…`
    : isConnecting
      ? "Connecting…"
      : voiceActivity === "speaking"
        ? `Speaking — ${voice}`
        : voiceActivity === "interrupted"
          ? "Interrupted"
          : voiceMuted
            ? "Muted"
            : voiceConnected
              ? `Listening — ${voice}`
              : "Disconnected";

  return (
    <div className="section">
      <h2>Voice</h2>
      <div className="row" style={{ marginBottom: 6 }}>
        <select
          value={voice}
          onChange={(e) => setVoice(e.target.value)}
          disabled={voiceConnected}
          style={{
            flex: 1,
            fontSize: 13,
            padding: "6px 8px",
            borderRadius: 6,
            border: "1px solid #d1d1d6",
            background: voiceConnected ? "#f2f2f7" : "#fff",
            color: voiceConnected ? "#8e8e93" : "#1c1c1e",
          }}
        >
          {VOICES.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
      </div>
      <div className="row">
        {voiceConnected ? (
          <>
            <button
              className={voiceMuted ? "danger" : "secondary"}
              onClick={toggleMute}
              style={{ flex: 1 }}
            >
              {voiceMuted ? "Unmute" : "Mute"}
            </button>
            <button className="secondary" onClick={() => void stop()}>
              Disconnect
            </button>
          </>
        ) : (
          <button onClick={() => void start()} style={{ flex: 1 }}>
            Connect mic
          </button>
        )}
      </div>
      <div
        style={{
          fontSize: 11,
          color: "#8e8e93",
          marginTop: 4,
          display: "flex",
          alignItems: "center",
          gap: 6,
        }}
      >
        {voiceConnected ? (
          <>
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: "50%",
                background: activityColor,
                display: "inline-block",
                boxShadow:
                  voiceActivity === "speaking"
                    ? `0 0 6px ${activityColor}`
                    : "none",
                transition: "background 0.15s, box-shadow 0.15s",
              }}
            />
            {activityLabel}
          </>
        ) : (
          "Pick a voice, then click Connect mic"
        )}
      </div>
    </div>
  );
}
