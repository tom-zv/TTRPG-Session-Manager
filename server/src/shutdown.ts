import { endAllTurns } from "./api/ai/chats/turns.js";

/** Longer than an agent's program gets to end by itself. */
const LAST_WORDS_MS = 4000;

/**
 * Ends the server when it is told to, as `tsx watch` does on every change: the AI answers under way are
 * stored as far as they got, and no agent's program is left behind.
 */
export function endCleanlyOnSignals(): void {
  let isEnding = false;
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      if (isEnding) process.exit(1);
      isEnding = true;
      setTimeout(() => process.exit(1), LAST_WORDS_MS).unref();
      endAllTurns()
        .catch(() => { console.error("AI answers could not be stored before the end"); })
        .finally(() => process.exit(0));
    });
  }
}
