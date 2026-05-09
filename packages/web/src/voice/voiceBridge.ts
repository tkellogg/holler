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
// Pending pushes that arrived while the model was mid-response. The
// Realtime API rejects new sendMessage() with "conversation already has an
// active response in progress" if we don't gate them.
const queue: string[] = [];
let responseInFlight = false;

export function setVoiceSession(session: RealtimeSession | null): void {
  current = session;
  if (!session) {
    queue.length = 0;
    responseInFlight = false;
  }
}

/** Called by useVoice when transport_event indicates the model started or
 *  ended a response, so we know when it's safe to push a new one. */
export function notifyResponseStarted(): void {
  responseInFlight = true;
}
export function notifyResponseDone(): void {
  responseInFlight = false;
  drain();
}

/** Push a synthetic user-side text message into the voice session so the
 *  agent narrates / reacts. Queues if a response is in flight. */
export function tellVoiceAgent(text: string): void {
  if (!current) return;
  queue.push(text);
  drain();
}

function drain(): void {
  const session = current;
  if (!session) return;
  if (responseInFlight) return;
  const next = queue.shift();
  if (next === undefined) return;
  try {
    session.sendMessage(next);
    responseInFlight = true; // default sendMessage triggers a response
    logToServer({
      kind: "voice.push",
      message: next.slice(0, 120),
      remaining: queue.length,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logToServer({ kind: "voice.push_error", message });
    // If the channel is dead don't busy-loop the queue — useVoice's
    // disconnect handler will clear `current` shortly.
  }
}
