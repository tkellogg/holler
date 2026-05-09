// Capture every browser-side error/warning and ship it to /api/log so we can
// read it on disk while debugging. Imported FIRST from main.tsx so handlers
// are installed before any other module evaluates.

let installed = false;
// Re-entrancy guard so a failure inside the post path can't infinitely loop
// through console.error.
let posting = false;

type LogEntry = {
  kind: string;
  message?: string | undefined;
  stack?: string | undefined;
  filename?: string | undefined;
  lineno?: number | undefined;
  colno?: number | undefined;
  reason?: string | undefined;
  url?: string | undefined;
  userAgent?: string | undefined;
  [key: string]: unknown;
};

/** Send a structured event to the server log. Best-effort. */
export function logToServer(entry: LogEntry): void {
  post(entry);
}

function post(entry: LogEntry) {
  if (posting) return;
  posting = true;
  try {
    const payload: LogEntry = {
      ...entry,
      url: location.href,
      userAgent: navigator.userAgent,
    };
    fetch("/api/log", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {
      // ignore — best effort
    });
  } catch {
    // ignore
  } finally {
    posting = false;
  }
}

function stringify(value: unknown): string {
  if (value instanceof Error) return value.stack ?? `${value.name}: ${value.message}`;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function installErrorReporting() {
  if (installed) return;
  installed = true;

  window.addEventListener("error", (e) => {
    post({
      kind: "window.error",
      message: e.message,
      filename: e.filename,
      lineno: e.lineno,
      colno: e.colno,
      stack: e.error instanceof Error ? e.error.stack : undefined,
    });
  });

  window.addEventListener("unhandledrejection", (e) => {
    const reason = e.reason;
    post({
      kind: "unhandledrejection",
      reason: stringify(reason),
      stack: reason instanceof Error ? reason.stack : undefined,
    });
  });

  const orig = {
    error: console.error.bind(console),
    warn: console.warn.bind(console),
  };
  console.error = (...args: unknown[]) => {
    orig.error(...args);
    post({
      kind: "console.error",
      message: args.map(stringify).join(" "),
    });
  };
  console.warn = (...args: unknown[]) => {
    orig.warn(...args);
    post({
      kind: "console.warn",
      message: args.map(stringify).join(" "),
    });
  };

  // Beacon a "boot" event so we can confirm the bundle loaded at all.
  post({ kind: "boot", message: "errorReporting installed" });
}
