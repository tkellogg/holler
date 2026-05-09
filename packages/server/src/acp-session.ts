import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import type { RequestPermissionResponse } from "@agentclientprotocol/sdk";

const require = createRequire(import.meta.url);
const ADAPTER_BIN = require.resolve(
  "@agentclientprotocol/claude-agent-acp/dist/index.js",
);

export interface AcpSessionCallbacks {
  onSessionUpdate: (update: acp.SessionNotification["update"]) => void;
  // Caller resolves the returned promise when the user (browser) chooses an option.
  onPermissionRequest: (
    payload: acp.RequestPermissionRequest,
    requestId: string,
  ) => Promise<RequestPermissionResponse>;
  onLog?: (msg: string) => void;
}

export class AcpSession {
  private agent: ChildProcess | null = null;
  private conn: acp.ClientSideConnection | null = null;
  private sessionId: string | null = null;

  constructor(
    private readonly workspacePath: string,
    private readonly callbacks: AcpSessionCallbacks,
  ) {}

  async open(): Promise<{ sessionId: string; availableCommands: string[] }> {
    if (this.conn) throw new Error("session already open");

    this.agent = spawn(process.execPath, [ADAPTER_BIN], {
      stdio: ["pipe", "pipe", "inherit"],
      cwd: this.workspacePath,
      env: process.env,
    });
    this.agent.on("exit", (code, signal) => {
      this.callbacks.onLog?.(
        `[acp] adapter exited (code=${code} signal=${signal})`,
      );
    });

    if (!this.agent.stdin || !this.agent.stdout) {
      throw new Error("adapter stdio not available");
    }

    const stream = acp.ndJsonStream(
      Writable.toWeb(this.agent.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(this.agent.stdout) as ReadableStream<Uint8Array>,
    );

    const callbacks = this.callbacks;
    const workspacePath = this.workspacePath;
    const client: acp.Client = {
      async requestPermission(p) {
        const requestId = randomUUID();
        return callbacks.onPermissionRequest(p, requestId);
      },
      async sessionUpdate(p) {
        callbacks.onSessionUpdate(p.update);
      },
      async readTextFile(p) {
        return { content: await readFile(p.path, "utf8") };
      },
      async writeTextFile(p) {
        // Path safety: agent should only write inside the workspace.
        if (!p.path.startsWith(workspacePath)) {
          throw new Error(`refused write outside workspace: ${p.path}`);
        }
        await writeFile(p.path, p.content, "utf8");
        return {};
      },
    };

    this.conn = new acp.ClientSideConnection(() => client, stream);

    const init = await this.conn.initialize({
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: {
        fs: { readTextFile: true, writeTextFile: true },
      },
    });
    this.callbacks.onLog?.(
      `[acp] initialized, protocol v${init.protocolVersion}`,
    );

    const session = await this.conn.newSession({
      cwd: this.workspacePath,
      mcpServers: [],
    });
    this.sessionId = session.sessionId;
    this.callbacks.onLog?.(`[acp] session: ${session.sessionId}`);

    // availableCommands surfaces via session/update; we return [] until the
    // adapter sends an available_commands_update notification.
    return { sessionId: session.sessionId, availableCommands: [] };
  }

  async sendPrompt(text: string): Promise<string> {
    if (!this.conn || !this.sessionId) throw new Error("session not open");
    const result = await this.conn.prompt({
      sessionId: this.sessionId,
      prompt: [{ type: "text", text }],
    });
    return result.stopReason;
  }

  async cancel(): Promise<void> {
    if (!this.conn || !this.sessionId) return;
    await this.conn.cancel({ sessionId: this.sessionId });
  }

  async close(): Promise<void> {
    this.conn = null;
    this.sessionId = null;
    if (this.agent) {
      this.agent.kill();
      this.agent = null;
    }
  }
}
