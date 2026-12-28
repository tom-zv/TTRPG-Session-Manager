import type { Server as HttpServer } from "node:http";
import { setTimeout as pause } from "node:timers/promises";
import { killRuntimes } from "./ai/providers.js";
import { endAllTurns } from "./api/ai/chats/turns.js";
import { isStructureChanging } from "./api/notes/vaultQueue.js";
import { endPools } from "./db.js";
import { hasRequestsUnderWay } from "./middleware/acceptedRequests.js";
import { markServerEnding } from "./serverEnding.js";
import { stopBackup } from "./services/dataBackup/automaticBackup.js";
import encounterRequestQueue from "./services/encounters/encounterRequestQueue.js";
import { closeSockets } from "./socket/index.js";

/** Longer than an agent's program gets to end by itself, and shorter than the 5 s after which `tsx watch` kills. */
const DEADLINE_MS = 4000;
/** One stop can arrive several times: `npm start` passes on the signal that the service manager sent to all of them. */
const SAME_STOP_MS = 1000;
/** A page that does not read any more misses only its goodbye. */
const GOODBYE_MS = 500;
const LOOK_EVERY_MS = 20;

/**
 * Ends the server when it is told to, as `tsx watch` does on every change: it takes no new work, finishes
 * what it has taken and leaves no program behind. What is not done at the deadline, or at another signal, is
 * cut off, and the exit code is 1.
 */
export function endCleanlyOnSignals(httpServer: HttpServer): void {
  let since: number | null = null;
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      if (since !== null) {
        if (performance.now() - since >= SAME_STOP_MS) giveUp();
        return;
      }
      since = performance.now();
      setTimeout(() => {
        console.error("The server did not end in time. What was still under way was cut off.");
        giveUp();
      }, DEADLINE_MS);
      void end(httpServer).then(isClean => process.exit(isClean ? 0 : 1));
    });
  }
}

function giveUp(): never {
  killRuntimes();
  process.exit(1);
}

/** Answers whether all of it was done. Never rejects. */
async function end(httpServer: HttpServer): Promise<boolean> {
  let isClean = true;
  const step = async (name: string, run: () => Promise<unknown>): Promise<void> => {
    try {
      await run();
    } catch (error) {
      isClean = false;
      // Only the kind is logged: an AI failure can quote what was asked.
      console.error(`The server's end: ${name} failed (${error instanceof Error ? error.name : "unknown error"})`);
    }
  };
  markServerEnding();
  await Promise.all([
    step("finishing the requests", workDone),
    step("ending the AI answers", endAllTurns),
    step("breaking off the backup", stopBackup),
  ]);
  // Only now: the pages have heard what became of it all. One without a WebSocket fetches it with new requests,
  // so the server listens until here and refuses what is no fetch of that kind.
  await step("closing the live connections", () => Promise.race([closeSockets(), pause(GOODBYE_MS)]));
  httpServer.close();
  await step("closing the database connections", endPools);
  return isClean;
}

/** Settles once no request, live action or change of the vault's structure is under way. */
async function workDone(): Promise<void> {
  while (hasRequestsUnderWay() || !encounterRequestQueue.isIdle() || isStructureChanging()) await pause(LOOK_EVERY_MS);
}
