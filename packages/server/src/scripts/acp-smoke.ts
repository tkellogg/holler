import { spawn } from "node:child_process";
import { Readable, Writable } from "node:stream";
import { homedir } from "node:os";
import { join } from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import * as acp from "@agentclientprotocol/sdk";

const WORKSPACE = join(homedir(), "Holler", "projects", "smoke-test");
const PROMPT_TEXT =
  "Please create a file called hello.txt in the current directory containing exactly the text: Hello from Holler. Then stop.";
const CANCEL_AFTER_MS = 30_000;

class HollerSmokeClient implements acp.Client {
  async requestPermission(
    params: acp.RequestPermissionRequest,
  ): Promise<acp.RequestPermissionResponse> {
    const allow =
      params.options.find((o) => o.kind === "allow_always") ??
      params.options.find((o) => o.kind === "allow_once") ??
      params.options[0];
    console.log(
      `[client] permission requested: ${params.toolCall.title} → auto-selecting "${allow?.name ?? "(none)"}"`,
    );
    if (!allow) {
      return { outcome: { outcome: "cancelled" } };
    }
    return {
      outcome: { outcome: "selected", optionId: allow.optionId },
    };
  }

  async sessionUpdate(params: acp.SessionNotification): Promise<void> {
    const u = params.update;
    switch (u.sessionUpdate) {
      case "agent_message_chunk":
        if (u.content.type === "text") process.stdout.write(u.content.text);
        break;
      case "agent_thought_chunk":
        if (u.content.type === "text")
          process.stdout.write(`\x1b[2m${u.content.text}\x1b[0m`);
        break;
      case "tool_call":
        console.log(`\n[tool_call] ${u.title} (${u.status})`);
        break;
      case "tool_call_update":
        console.log(`[tool_call_update] ${u.toolCallId} → ${u.status ?? "?"}`);
        break;
      case "plan":
        console.log(`[plan] ${u.entries.length} entries`);
        break;
      default:
        console.log(`[update] ${u.sessionUpdate}`);
    }
  }

  async readTextFile(
    params: acp.ReadTextFileRequest,
  ): Promise<acp.ReadTextFileResponse> {
    const content = await readFile(params.path, "utf8");
    return { content };
  }

  async writeTextFile(
    params: acp.WriteTextFileRequest,
  ): Promise<acp.WriteTextFileResponse> {
    await writeFile(params.path, params.content, "utf8");
    return {};
  }
}

async function main() {
  await mkdir(WORKSPACE, { recursive: true });
  console.log(`[smoke] workspace: ${WORKSPACE}`);

  const require = createRequire(import.meta.url);
  const adapterBin = require.resolve(
    "@agentclientprotocol/claude-agent-acp/dist/index.js",
  );
  console.log(`[smoke] adapter: ${adapterBin}`);

  const agent = spawn(process.execPath, [adapterBin], {
    stdio: ["pipe", "pipe", "inherit"],
    cwd: WORKSPACE,
    env: process.env,
  });

  const stream = acp.ndJsonStream(
    Writable.toWeb(agent.stdin) as WritableStream<Uint8Array>,
    Readable.toWeb(agent.stdout) as ReadableStream<Uint8Array>,
  );
  const client = new HollerSmokeClient();
  const conn = new acp.ClientSideConnection(() => client, stream);

  let cancelTimer: NodeJS.Timeout | undefined;

  try {
    const init = await conn.initialize({
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: {
        fs: { readTextFile: true, writeTextFile: true },
      },
    });
    console.log(`[smoke] initialized, protocol v${init.protocolVersion}`);

    const session = await conn.newSession({
      cwd: WORKSPACE,
      mcpServers: [],
    });
    console.log(`[smoke] session: ${session.sessionId}`);

    cancelTimer = setTimeout(() => {
      console.log(`\n[smoke] ⏱  cancel timer firing — sending session/cancel`);
      void conn.cancel({ sessionId: session.sessionId });
    }, CANCEL_AFTER_MS);

    console.log(`[smoke] sending prompt...\n---`);
    const result = await conn.prompt({
      sessionId: session.sessionId,
      prompt: [{ type: "text", text: PROMPT_TEXT }],
    });
    console.log(`\n---\n[smoke] stopReason: ${result.stopReason}`);

    try {
      const wrote = await readFile(join(WORKSPACE, "hello.txt"), "utf8");
      console.log(`[smoke] hello.txt contents: ${JSON.stringify(wrote)}`);
    } catch {
      console.log(`[smoke] hello.txt was not created`);
    }
  } catch (err) {
    console.error(`[smoke] error:`, err);
    process.exitCode = 1;
  } finally {
    if (cancelTimer) clearTimeout(cancelTimer);
    agent.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
