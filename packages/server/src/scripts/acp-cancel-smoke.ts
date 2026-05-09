import { spawn } from "node:child_process";
import { Readable, Writable } from "node:stream";
import { homedir } from "node:os";
import { join } from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import * as acp from "@agentclientprotocol/sdk";

const WORKSPACE = join(homedir(), "Holler", "projects", "smoke-test");
const PROMPT_TEXT =
  "List every file under the current directory recursively. For each file, summarize what it does in 2-3 sentences. Be thorough — keep going until you have inspected every file.";
const CANCEL_AFTER_MS = 4_000;

class Client implements acp.Client {
  async requestPermission(
    params: acp.RequestPermissionRequest,
  ): Promise<acp.RequestPermissionResponse> {
    const allow =
      params.options.find((o) => o.kind === "allow_always") ??
      params.options.find((o) => o.kind === "allow_once") ??
      params.options[0];
    if (!allow) return { outcome: { outcome: "cancelled" } };
    return { outcome: { outcome: "selected", optionId: allow.optionId } };
  }
  async sessionUpdate(p: acp.SessionNotification): Promise<void> {
    const u = p.update;
    if (u.sessionUpdate === "agent_message_chunk" && u.content.type === "text") {
      process.stdout.write(u.content.text);
    } else if (u.sessionUpdate === "tool_call") {
      console.log(`\n[tool_call] ${u.title} (${u.status})`);
    } else if (u.sessionUpdate === "tool_call_update") {
      console.log(`[tool_call_update] ${u.toolCallId} → ${u.status ?? "?"}`);
    }
  }
  async readTextFile(
    p: acp.ReadTextFileRequest,
  ): Promise<acp.ReadTextFileResponse> {
    return { content: await readFile(p.path, "utf8") };
  }
  async writeTextFile(
    p: acp.WriteTextFileRequest,
  ): Promise<acp.WriteTextFileResponse> {
    await writeFile(p.path, p.content, "utf8");
    return {};
  }
}

async function main() {
  await mkdir(WORKSPACE, { recursive: true });

  const require = createRequire(import.meta.url);
  const adapterBin = require.resolve(
    "@agentclientprotocol/claude-agent-acp/dist/index.js",
  );
  const agent = spawn(process.execPath, [adapterBin], {
    stdio: ["pipe", "pipe", "inherit"],
    cwd: WORKSPACE,
    env: process.env,
  });

  const stream = acp.ndJsonStream(
    Writable.toWeb(agent.stdin) as WritableStream<Uint8Array>,
    Readable.toWeb(agent.stdout) as ReadableStream<Uint8Array>,
  );
  const conn = new acp.ClientSideConnection(() => new Client(), stream);

  try {
    await conn.initialize({
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true } },
    });
    const session = await conn.newSession({ cwd: WORKSPACE, mcpServers: [] });
    console.log(`[cancel-smoke] session: ${session.sessionId}`);

    setTimeout(() => {
      console.log(
        `\n[cancel-smoke] ⏱  ${CANCEL_AFTER_MS}ms elapsed — sending session/cancel`,
      );
      void conn.cancel({ sessionId: session.sessionId });
    }, CANCEL_AFTER_MS);

    const startedAt = Date.now();
    console.log(`[cancel-smoke] sending long-running prompt...\n---`);
    const result = await conn.prompt({
      sessionId: session.sessionId,
      prompt: [{ type: "text", text: PROMPT_TEXT }],
    });
    const elapsed = Date.now() - startedAt;
    console.log(
      `\n---\n[cancel-smoke] stopReason: ${result.stopReason} (after ${elapsed}ms)`,
    );

    if (result.stopReason === "cancelled") {
      console.log(`[cancel-smoke] ✅ cancellation verified`);
    } else {
      console.log(
        `[cancel-smoke] ⚠️  expected stopReason=cancelled, got ${result.stopReason}`,
      );
      process.exitCode = 1;
    }
  } finally {
    agent.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
