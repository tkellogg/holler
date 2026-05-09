import { useHollerActions, useHollerState } from "../HollerContext";
import { useVoice } from "../voice/useVoice";
import { VOICES } from "../voice/voices";

export function VoiceControls() {
  const { voiceConnected, voiceMuted, voice } = useHollerState();
  const { setVoice } = useHollerActions();
  const { start, stop, toggleMute } = useVoice();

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
      <div style={{ fontSize: 11, color: "#8e8e93", marginTop: 4 }}>
        {voiceConnected
          ? voiceMuted
            ? "Muted"
            : `Listening — ${voice}`
          : "Pick a voice, then click Connect mic"}
      </div>
    </div>
  );
}
