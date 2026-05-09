import { useHollerState } from "../HollerContext";
import { useVoice } from "../voice/useVoice";

export function VoiceControls() {
  const { voiceConnected, voiceMuted } = useHollerState();
  const { start, stop, toggleMute } = useVoice();

  return (
    <div className="section">
      <h2>Voice</h2>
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
          <button
            onClick={() => void start()}
            style={{ flex: 1 }}
          >
            Connect mic
          </button>
        )}
      </div>
      <div style={{ fontSize: 11, color: "#8e8e93", marginTop: 4 }}>
        {voiceConnected
          ? voiceMuted
            ? "Muted"
            : "Listening — talk to the agent"
          : "Click to start a Realtime voice session"}
      </div>
    </div>
  );
}
