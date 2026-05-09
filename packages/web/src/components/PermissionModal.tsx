import { useHollerActions, useHollerState } from "../HollerContext";

export function PermissionModal() {
  const { pendingPermission } = useHollerState();
  const { respondPermission } = useHollerActions();

  if (!pendingPermission) return null;
  const { requestId, payload } = pendingPermission;
  const tc = payload.toolCall;

  return (
    <div className="modal-overlay">
      <div className="modal">
        <h3>Permission requested</h3>
        <div style={{ fontSize: 13, color: "#3c3c43" }}>
          The agent wants to run: <strong>{tc.title ?? tc.kind ?? "(tool)"}</strong>
        </div>
        {tc.rawInput ? (
          <pre>{JSON.stringify(tc.rawInput, null, 2)}</pre>
        ) : null}
        <div className="options">
          {payload.options.map((opt) => {
            const cls =
              opt.kind === "allow_always" || opt.kind === "allow_once"
                ? "allow"
                : opt.kind === "reject_once" || opt.kind === "reject_always"
                  ? "reject"
                  : "";
            return (
              <button
                key={opt.optionId}
                className={cls}
                onClick={() => respondPermission(requestId, opt.optionId)}
              >
                {opt.name}
              </button>
            );
          })}
          <button onClick={() => respondPermission(requestId, null)}>
            Cancel turn
          </button>
        </div>
      </div>
    </div>
  );
}
