// Voices supported by gpt-realtime. Order roughly: warmest → most expressive.
// `marin` and `cedar` are the newest; `alloy`/`echo`/`shimmer` are the originals.
export const VOICES = [
  "marin",
  "cedar",
  "alloy",
  "ash",
  "ballad",
  "coral",
  "echo",
  "sage",
  "shimmer",
  "verse",
] as const;

export type VoiceName = (typeof VOICES)[number];
