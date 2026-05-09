// Cross-component bridge to the live RealtimeSession.
//
// useVoice owns the session and registers it here on connect / unregisters on
// disconnect. HollerContext reads it from inside its WS message handlers so it
// can push narration prompts back to the voice agent when the coding agent
// reports progress (workspace opened, prompt complete, permission requested).
//
// A shared module-level ref is the simplest cross-cutting wiring without
// hoisting voice ownership up into HollerContext.

import type { RealtimeSession } from "@openai/agents/realtime";
import { logToServer } from "../errorReporting";

let current: RealtimeSession | null = null;

export function setVoiceSession(session: RealtimeSession | null): void {
  current = session;
}

/** Push a synthetic user-side text message into the voice session so the
 *  agent narrates / reacts. No-op if voice isn't connected. */
export function tellVoiceAgent(text: string): void {
  const session = current;
  if (!session) return;
  try {
    session.sendMessage(text);
    logToServer({ kind: "voice.push", message: text });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logToServer({ kind: "voice.push_error", message });
  }
}
