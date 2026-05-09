import { useState } from "react";
import { useHollerActions, useHollerState } from "../HollerContext";

export function Preview() {
  const { previewUrl } = useHollerState();
  const { setPreviewUrl } = useHollerActions();
  const [draft, setDraft] = useState(previewUrl);

  return (
    <div className="preview">
      <div className="preview-bar">
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") setPreviewUrl(draft);
          }}
          placeholder="https://localhost:3000 or any URL"
        />
        <button
          className="secondary"
          style={{
            fontSize: 12,
            padding: "4px 10px",
            borderRadius: 6,
            border: "1px solid #d1d1d6",
            background: "#fff",
            color: "#007aff",
          }}
          onClick={() => setPreviewUrl(draft)}
        >
          Load
        </button>
      </div>
      <iframe
        title="preview"
        src={previewUrl}
        // Letting it run anything via voice/coding agent — sandbox stays
        // off intentionally so localhost dev servers can do their thing.
      />
    </div>
  );
}
