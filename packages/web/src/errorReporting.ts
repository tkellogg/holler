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

// In-memory ring buffer so the UI can surface recent diagnostic events
// without the user having to read a file off disk.
type RingEntry = LogEntry & { ts: number };
const RING_SIZE = 200;
const ring: RingEntry[] = [];
const ringSubscribers = new Set<() => void>();

function pushToRing(entry: LogEntry): void {
  ring.push({ ...entry, ts: Date.now() });
  if (ring.length > RING_SIZE) ring.splice(0, ring.length - RING_SIZE);
  for (const fn of ringSubscribers) fn();
}

export function getRecentLogs(): readonly RingEntry[] {
  return ring;
}

export function subscribeRecentLogs(fn: () => void): () => void {
  ringSubscribers.add(fn);
  return () => {
    ringSubscribers.delete(fn);
  };
}

/** Send a structured event to the server log. Best-effort. */
export function logToServer(entry: LogEntry): void {
  pushToRing(entry);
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

  // Page lifecycle hooks. These are the events most likely to disrupt a
  // WebRTC session that we'd otherwise have no record of.
  document.addEventListener("visibilitychange", () => {
    pushToRing({ kind: "page.visibility", message: document.visibilityState });
    post({ kind: "page.visibility", message: document.visibilityState });
  });
  window.addEventListener("pagehide", (e: PageTransitionEvent) => {
    pushToRing({
      kind: "page.pagehide",
      message: `persisted=${e.persisted}`,
    });
    post({ kind: "page.pagehide", message: `persisted=${e.persisted}` });
  });
  window.addEventListener("beforeunload", () => {
    pushToRing({ kind: "page.beforeunload" });
    post({ kind: "page.beforeunload" });
  });
  window.addEventListener("online", () => {
    pushToRing({ kind: "net.online" });
    post({ kind: "net.online" });
  });
  window.addEventListener("offline", () => {
    pushToRing({ kind: "net.offline" });
    post({ kind: "net.offline" });
  });

  // Beacon a "boot" event so we can confirm the bundle loaded at all.
  pushToRing({ kind: "boot", message: "errorReporting installed" });
  post({ kind: "boot", message: "errorReporting installed" });
}
