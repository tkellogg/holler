import { defineConfig, createLogger, type Logger, type LogType } from "vite";
import react from "@vitejs/plugin-react";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const logsDir = resolve(here, "../../logs");
mkdirSync(logsDir, { recursive: true });
const logFile = resolve(logsDir, "vite.log");

const baseLogger = createLogger();
const fileLogger: Logger = {
  ...baseLogger,
  info(msg, opts) {
    baseLogger.info(msg, opts);
    appendLine("info", msg);
  },
  warn(msg, opts) {
    baseLogger.warn(msg, opts);
    appendLine("warn", msg);
  },
  warnOnce(msg, opts) {
    baseLogger.warnOnce(msg, opts);
    appendLine("warnOnce", msg);
  },
  error(msg, opts) {
    baseLogger.error(msg, opts);
    appendLine("error", msg);
  },
};

function appendLine(level: LogType | "warnOnce", msg: string) {
  try {
    appendFileSync(logFile, `[${new Date().toISOString()}] [${level}] ${msg}\n`);
  } catch {
    // best-effort
  }
}

export default defineConfig({
  plugins: [react()],
  customLogger: fileLogger,
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": "http://127.0.0.1:3001",
      "/ws": {
        target: "ws://127.0.0.1:3001",
        ws: true,
        changeOrigin: true,
      },
    },
  },
});
